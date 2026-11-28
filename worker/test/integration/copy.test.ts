/** S8b: a real engine writes listing drafts against a mock Anthropic and the real local database. Nothing leaves this machine. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startMockAnthropic, type MockAnthropic } from "../mock-anthropic/server.js";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import type { Runner } from "../../src/runner.js";
import { admin, bumpNow, callAs, cleanup, connectAi, connOf, createNode, jobOf, LogSink, publicTablesContain, rotateAs, sleep, startWorker, waitFor, type Conn, type NodeRole } from "./helpers.js";

let cj: MockCj; let ai: MockAnthropic; let node: NodeRole; let runner: Runner | null = null; const sink = new LogSink();
const aiOver = () => ({ ARCATIC_ANTHROPIC_BASE_URL: ai.url, ALLOW_TEST_ANTHROPIC_BASE_URL: "1", ANTHROPIC_TIMEOUT_MS: "6000", ANTHROPIC_COPY_TIMEOUT_MS: "4000" });
const start = async () => { runner = await startWorker(node, cj.url, sink, aiOver()); };
const stop = async () => { await runner?.stop(); runner = null; };

beforeAll(async () => { await cleanup(); cj = await startMockCj(0); ai = await startMockAnthropic(0); node = await createNode("copy", 1); await start(); });
afterAll(async () => { await stop(); await ai?.close(); await cj?.close(); await cleanup(); await admin.end({ timeout: 5 }); });
beforeEach(async () => { ai.reset(); if (!runner) await start(); });

/** A connected Claude key plus pipeline products with loaded details (catalog rows written as hydration would). */
async function shop(marker: string, pids: string[]): Promise<Conn> {
  const c = await connectAi("ok" + marker);
  await waitFor("key checked", async () => (await connOf(c.connectionId))!.status === "active");
  // products belong to a supplier connection (never to the AI one); it needs no key for these tests
  const supplier = (await callAs(c.userId, "connection_create", [c.workspaceId, "cj", "Mock CJ", 1], ["uuid", "text", "text", "smallint"]))!.connection_create as string;
  for (const pid of pids) {
    await admin`insert into public.catalog_products (workspace_id, connection_id, provider, supplier_product_id, title, raw_hash, hydrated_at, availability, category_path, weight_g, supplier_name, description_text)
                values (${c.workspaceId}, ${supplier}, 'cj', ${pid}, 'Folding Desk Lamp', ${"a".repeat(64)}, now(), 'active', 'Home > Lamps', 320, 'SECRETSUPPLIER', 'SUPPLIERTEXT free shipping')`;
    await admin`insert into public.catalog_variants (workspace_id, provider, supplier_product_id, supplier_variant_id, sku, variant_key, sell_price, weight_g, length_mm, width_mm, height_mm)
                values (${c.workspaceId}, 'cj', ${pid}, ${"V-" + pid}, 'SECRETSKU', 'Black', 3.2, 300, 125, 80, 40)`;
    await admin`insert into public.pipeline_items (workspace_id, provider, supplier_product_id) values (${c.workspaceId}, 'cj', ${pid})`;
  }
  ai.reset();
  return c;
}
const ask = async (c: Conn, pid: string) => (await callAs(c.userId, "ai_copy_request", [c.workspaceId, "cj", pid], ["uuid", "text", "text"]))!.ai_copy_request as string;
const requestOf = async (id: string) => (await admin<Record<string, unknown>[]>`select * from public.ai_requests where id = ${id}`)[0]!;
const settled = (id: string, ...statuses: string[]) => waitFor(`request ${statuses.join("|")}`, async () => { const r = await requestOf(id); return statuses.includes(r.status as string) ? r : null; }, 40_000);
const draftOf = async (c: Conn, pid: string) => (await admin<Record<string, unknown>[]>`select * from public.ai_drafts where workspace_id = ${c.workspaceId} and supplier_product_id = ${pid}`)[0];
const sends = () => ai.calls().filter((x) => x.method === "POST").length;
// each test swaps the connection's key for one carrying the behaviour it needs
const become = async (c: Conn, marker: string) => {
  c.key = c.key.replace(/api03-[a-z0-9]+-/, `api03-${marker}-`);
  await rotateAs(c, c.key);
  await waitFor("new key checked", async () => (await connOf(c.connectionId))!.status === "active" && (await jobOf(c.connectionId))?.status === "succeeded");
  ai.reset();
};
const nowhereStored = async (c: Conn) => {
  const secret = c.key.slice(c.key.indexOf("ITKEY"));
  expect(await publicTablesContain(new RegExp(secret))).toBe(0);
  expect(sink.text()).not.toContain(secret);
};

describe("writing with a running engine", () => {
  it("sends the facts once, saves a draft with its cost, and keeps the key only in the vault", async () => {
    const c = await shop("a", ["IT-A1"]);
    const id = await ask(c, "IT-A1");
    const r = await settled(id, "done", "failed", "unknown");
    expect(r).toMatchObject({ status: "done", outcome: "ok", input_tokens: 900, output_tokens: 600, model: "claude-sonnet-5-5" });
    expect(Number(r.charged_micro)).toBe(900 * 2 + 600 * 10);
    expect(sends()).toBe(1);
    const sent = JSON.stringify(ai.calls().find((x) => x.method === "POST")!.body);
    expect(sent).toContain("Folding Desk Lamp");
    expect(sent).toContain("weight_grams");
    expect(sent).not.toMatch(/SECRETSUPPLIER|SECRETSKU|SUPPLIERTEXT|IT-A1|example\.com|it-/);
    const d = (await draftOf(c, "IT-A1"))!;
    expect(d).toMatchObject({ in_exports: false, flags: [] });
    expect((d.content as { title: string }).title).toBe("Folding Desk Lamp");
    await callAs(c.userId, "ai_draft_use", [c.workspaceId, "cj", "IT-A1", id, true], ["uuid", "text", "text", "uuid", "boolean"]);
    expect((await draftOf(c, "IT-A1"))!.in_exports).toBe(true);
    await waitFor("job closed", async () => (await jobOf(c.connectionId, "ai_copy"))?.status === "succeeded");
    await nowhereStored(c);
  });

  it("a draft with claims is saved with warnings and cannot be used", async () => {
    const c = await shop("b", ["IT-B1"]);
    await become(c, "mockclaims");
    const id = await ask(c, "IT-B1");
    await settled(id, "done");
    expect(((await draftOf(c, "IT-B1"))!.flags as unknown[]).length).toBeGreaterThan(3);
    await expect(callAs(c.userId, "ai_draft_use", [c.workspaceId, "cj", "IT-B1", id, true], ["uuid", "text", "text", "uuid", "boolean"])).rejects.toThrow("draft_flagged");
  });

  it("waits out a rate limit and pays once", async () => {
    const c = await shop("c", ["IT-C1"]);
    await become(c, "mockwait");
    const id = await ask(c, "IT-C1");
    await waitFor("deferred", async () => Number((await jobOf(c.connectionId, "ai_copy"))?.deferrals) >= 1);
    expect((await requestOf(id)).status).toBe("reserved");
    await waitFor("done", async () => { await bumpNow(c.connectionId); return (await requestOf(id)).status === "done"; }, 30_000, 300);
    expect(Number((await requestOf(id)).charged_micro)).toBe(7800);
    expect(sends()).toBe(2);
  });

  it("a connection dropped after sending is not retried and is counted in full", async () => {
    const c = await shop("d", ["IT-D1"]);
    await become(c, "mockcut");
    const id = await ask(c, "IT-D1");
    const r = await settled(id, "unknown", "done", "failed");
    expect(r).toMatchObject({ status: "unknown", outcome: "no_answer" });
    expect(Number(r.charged_micro)).toBe(150_000);
    await sleep(1500);
    expect(sends()).toBe(1);
    expect((await connOf(c.connectionId))!.status).toBe("active");
    await nowhereStored(c);
  });

  it("an engine stopped while waiting: the next one does not send again", async () => {
    const c = await shop("e", ["IT-E1"]);
    await become(c, "mockhangwrite");
    const id = await ask(c, "IT-E1");
    await waitFor("sent", async () => sends() === 1);
    await stop();
    expect((await requestOf(id)).status).toBe("sent");
    await start();
    const r = await settled(id, "unknown", "done", "failed");
    expect(r).toMatchObject({ status: "unknown", outcome: "interrupted" });
    expect(Number(r.charged_micro)).toBe(150_000);
    expect(sends()).toBe(1);
  });

  it("a key replaced while Claude is writing: no draft is kept, the money is still counted", async () => {
    const c = await shop("f", ["IT-F1"]);
    await become(c, "mockslowwrite");
    const id = await ask(c, "IT-F1");
    await waitFor("sent", async () => sends() === 1);
    c.key = c.key.replace("mockslowwrite", "okreplaced");
    await rotateAs(c, c.key);
    const r = await settled(id, "unknown", "failed", "done");
    expect(r.status).not.toBe("done");
    expect(Number(r.charged_micro)).toBeGreaterThan(0);
    expect(await draftOf(c, "IT-F1")).toBeUndefined();
    await waitFor("new key checked", async () => (await connOf(c.connectionId))!.status === "active");
    expect(sends()).toBe(1);
  });

  it("a key rejected at writing time: shown on the connection, the other waiting product withdrawn free", async () => {
    const c = await shop("g", ["IT-G1", "IT-G2"]);
    await become(c, "mockrejectwrite");
    await stop();
    const first = await ask(c, "IT-G1");
    const second = await ask(c, "IT-G2");
    await start();
    expect(await settled(first, "failed")).toMatchObject({ outcome: "invalid_credentials" });
    expect(await settled(second, "cancelled")).toMatchObject({ outcome: "not_sent" });
    expect(Number((await requestOf(first)).charged_micro) + Number((await requestOf(second)).charged_micro)).toBe(0);
    expect(sends()).toBe(1);
    await waitFor("shown", async () => (await connOf(c.connectionId))!.status === "invalid_credentials");
    expect((await connOf(c.connectionId))!.status_message).toBe("Anthropic rejected this key.");
    await nowhereStored(c);
  });

  it("asks sent at the same moment cannot together pass the monthly limit", async () => {
    const pids = Array.from({ length: 8 }, (_, i) => `IT-H${i}`);
    const c = await shop("h", pids);
    await stop();                                                       // nothing settles while we count
    await callAs(c.userId, "ai_set_monthly_limit", [c.workspaceId, 45], ["uuid", "int"]);   // room for three holds of $0.15
    const results = await Promise.allSettled(pids.map((p) => ask(c, p)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    for (const r of results) if (r.status === "rejected") expect(String(r.reason)).toContain("ai_month_limit");
    const [held] = await admin<{ n: string }[]>`select sum(reserved_micro)::text n from public.ai_requests where workspace_id = ${c.workspaceId}`;
    expect(Number(held!.n)).toBe(450_000);
  });
});
