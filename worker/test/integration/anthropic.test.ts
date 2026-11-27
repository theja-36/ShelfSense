/** S8a: an Anthropic key is checked by a real engine against a mock Anthropic. Nothing leaves this machine. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startMockAnthropic, type MockAnthropic } from "../mock-anthropic/server.js";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import type { Runner } from "../../src/runner.js";
import { admin, bumpNow, cleanup, connect, connectAi, connOf, createNode, disconnectAs, emptyWorkspace, jobIs, jobOf, LogSink, publicTablesContain, recheckAs, rotateAs, secretKinds, sleep, startWorker, vaultContains, waitFor, type Conn, type NodeRole } from "./helpers.js";

let cj: MockCj; let ai: MockAnthropic; let node: NodeRole; let runner: Runner; const sink = new LogSink();
const status = async (c: Conn) => (await connOf(c.connectionId))!.status as string;
const until = (c: Conn, want: string) => waitFor(want, async () => (await status(c)) === want, 30_000);
const slots = async () => Number((await admin<{ n: number }[]>`select assigned_accounts n from public.worker_nodes where label = ${node.label}`)[0]!.n);
const aiOver = () => ({ ARCATIC_ANTHROPIC_BASE_URL: ai.url, ALLOW_TEST_ANTHROPIC_BASE_URL: "1", ANTHROPIC_TIMEOUT_MS: "6000" });
const nowhereStored = async (c: Conn) => {
  const secret = c.key.slice(c.key.indexOf("ITKEY"));                                  // the random part
  expect(await publicTablesContain(new RegExp(secret))).toBe(0);
  expect(sink.text()).not.toContain(secret);
};

beforeAll(async () => {
  await cleanup(); cj = await startMockCj(0); ai = await startMockAnthropic(0);
  node = await createNode("ai", 1);                                                     // room for ONE CJ account
  runner = await startWorker(node, cj.url, sink, aiOver());
});
afterAll(async () => { await runner?.stop(); await ai?.close(); await cj?.close(); await cleanup(); await admin.end({ timeout: 5 }); });
beforeEach(() => { ai.reset(); cj.reset(); });

describe("an Anthropic key with a running engine", () => {
  it("is checked with one free call, takes no CJ slot, and lives only in the vault", async () => {
    const shop = await connect("mockok", { cjUser: "CJUserAi1" });                      // fills the only slot
    await until(shop, "active");
    expect(await slots()).toBe(1);
    cj.reset();
    const c = await connectAi("ok", shop);
    await until(c, "active");
    await jobIs(c.connectionId, "succeeded");
    expect(ai.calls().map((x) => `${x.method} ${x.path}`)).toEqual(["GET /v1/models"]);
    expect(cj.stats().calls).toHaveLength(0);                                           // the key went nowhere near CJ
    expect(await slots()).toBe(1);
    expect(await secretKinds(c.connectionId)).toEqual(["api_key"]);
    expect(await vaultContains(c.key)).toBe(1);
    expect((await connOf(c.connectionId))!.key_hint).toBe("••••" + c.key.slice(-4));
    const reads = await admin`select visibility from public.integration_events where connection_id = ${c.connectionId} and kind = 'secret_read'`;
    expect(reads.map((r) => r.visibility)).toEqual(["admin"]);
    await nowhereStored(c);
    await disconnectAs(c); await disconnectAs(shop);
    expect(await slots()).toBe(0);
    expect(await vaultContains(c.key)).toBe(0);
  });

  it("a rejected key is shown as rejected, and Anthropic's echo of it is stored nowhere", async () => {
    const c = await connectAi("mockrevoked");
    await until(c, "invalid_credentials");
    await jobIs(c.connectionId, "failed");
    expect((await connOf(c.connectionId))!.status_message).toBe("Anthropic rejected this key.");
    expect(ai.calls()).toHaveLength(1);
    await nowhereStored(c);
    // replacing it with a good one recovers
    c.key = c.key.replace("mockrevoked", "mockokay");
    await rotateAs(c, c.key);
    await until(c, "active");
    await nowhereStored(c);
  });

  it("an outage is retried and recovers by itself", async () => {
    const c = await connectAi("mockflaky");
    for (let i = 0; i < 2; i++) {
      await waitFor("retry queued", async () => { const j = await jobOf(c.connectionId); return j?.status === "queued" && Number(j.attempts) === i + 1; });
      expect(await status(c)).toBe("verifying");
      await bumpNow(c.connectionId);
    }
    await until(c, "active");
    expect(ai.calls()).toHaveLength(3);
  });

  it("a lasting outage ends as 'could not be reached' with the key kept, and check again works", async () => {
    const c = await connectAi("mock529");
    await waitFor("gave up", async () => { await bumpNow(c.connectionId); return (await jobOf(c.connectionId))?.status === "failed"; }, 60_000);
    expect(await connOf(c.connectionId)).toMatchObject({ status: "error", status_code: "anthropic_unavailable", status_message: "Anthropic could not be reached." });
    expect(ai.calls()).toHaveLength(5);
    expect(await vaultContains(c.key)).toBe(1);
    await admin`update public.sync_jobs set created_at = now() - interval '1 minute' where connection_id = ${c.connectionId}`;
    await recheckAs(c);
    expect(await status(c)).toBe("verifying");
    await waitFor("tried again", async () => ai.calls().length > 5);
    await disconnectAs(c);
  });

  it("a rate limit is waited out without using up attempts", async () => {
    const c = await connectAi("mock429");
    await waitFor("deferred", async () => Number((await jobOf(c.connectionId))?.deferrals) >= 1);
    await waitFor("active", async () => { await bumpNow(c.connectionId); return (await status(c)) === "active"; }, 30_000, 300);
    expect(Number((await jobOf(c.connectionId))!.attempts)).toBe(0);
  });

  it("disconnect during a check: wiped at once, the late engine changes nothing", async () => {
    const c = await connectAi("mockhang");
    await waitFor("calling", async () => ai.calls().length === 1);
    await disconnectAs(c);
    expect(await vaultContains(c.key)).toBe(0);
    await jobIs(c.connectionId, "cancelled");
    await sleep(500);
    expect(await status(c)).toBe("disconnected");
  });

  it("an engine with no Anthropic destination sends nothing and says so", async () => {
    await runner.stop();
    runner = await startWorker(node, cj.url, sink);                                     // test mode, no mock configured
    try {
      const c = await connectAi("ok", await emptyWorkspace());
      await until(c, "error");
      expect(await connOf(c.connectionId)).toMatchObject({ status_code: "not_configured" });
      expect(ai.calls()).toHaveLength(0);
      expect(cj.stats().calls).toHaveLength(0);
      await nowhereStored(c);
    } finally {
      await runner.stop();
      runner = await startWorker(node, cj.url, sink, aiOver());
    }
  });
});
