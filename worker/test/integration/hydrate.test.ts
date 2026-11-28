/**
 * Hydrate (product/query -> product detail + variants + inventory) against the mock CJ, a real worker role and the local Postgres (S5a).
 * Every run goes through the SAME SQL functions the browser uses; the worker claims, reserves budget and commits exactly as in production.
 * No real CJ account or key exists anywhere in this file.
 */
import { spawnSync } from "node:child_process";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import type { Runner } from "../../src/runner.js";
import {
  activeConn, admin, callAs, cancelAs, catalogCount, cleanup, connOf, createNode, detailCalls, disconnectAs, enqueueAs, hydrateAs, inventoryCount, inventoryOf, itemsOf, jobById, jobStatusIs,
  LogSink, ledgerBalanced, productOf, publicTablesContain, retryAs, sleep, startWorker, usageOf, variantCount, variantsOf, waitFor, type Conn, type NodeRole,
} from "./helpers.js";

let mock: MockCj; let node: NodeRole; let runner: Runner; const sink = new LogSink();
const keys: string[] = [];

beforeAll(async () => {
  await cleanup();
  mock = await startMockCj(0);
  node = await createNode("hyd");
  runner = await startWorker(node, mock.url, sink);
});
afterAll(async () => { await runner?.stop(); await mock?.close(); await cleanup(); await admin.end({ timeout: 5 }); });
beforeEach(() => mock.reset());

/** A validated account whose catalog already holds MOCK-0001..MOCK-0020 (one discovery page, 50 points). */
async function seeded(marker: string): Promise<Conn> {
  const c = await activeConn(marker); keys.push(c.key);
  await jobStatusIs(await enqueueAs(c, { keyWord: "", maxPages: 1, pageSize: 20 }), "succeeded");
  expect(await catalogCount(c.workspaceId)).toBe(20);
  return c;
}
const pid = (n: number) => "MOCK-" + String(n).padStart(4, "0");
const nVariants = (n: number) => 2 + (n % 3);                                              // mirrors the mock

describe("hydrate (real Postgres, real worker role, mock CJ)", () => {
  it("happy path: detail, variants and stock are saved, text is plain, and every number adds up", async () => {
    const c = await seeded("mockstock");
    const jobId = await hydrateAs(c, [pid(7), pid(14), pid(3)]);
    const job = await jobStatusIs(jobId, "succeeded");
    expect(job).toMatchObject({ kind: "hydrate", attempts: 0, points_used: 30, pages_planned: 3 });
    expect(detailCalls(mock)).toBe(3);
    const items = await itemsOf(jobId);
    expect(items.map((i) => [i.item_key, i.status, i.points_used, i.new_count])).toEqual([["pid:MOCK-0003", "succeeded", 10, 1], ["pid:MOCK-0007", "succeeded", 10, 1], ["pid:MOCK-0014", "succeeded", 10, 1]]);
    expect(items.map((i) => i.seen_count)).toEqual([nVariants(3), nVariants(7), nVariants(14)]);
    const p = await productOf(c.workspaceId, pid(7));
    expect(p).toMatchObject({ detail_level: "full", weight_g: "120.00", package_weight_g: "180.00" });
    expect(p!.description_text).toBe("Mock product 0007 & more alert(1)");                 // HTML reduced to plain text
    expect((p!.image_urls as string[]).length).toBe(3); expect(p!.detail_hash).toMatch(/^[0-9a-f]{64}$/); expect(p!.hydrated_job).toBe(jobId);
    const vs = await variantsOf(c.workspaceId, pid(7));
    expect(vs).toHaveLength(nVariants(7));
    expect(vs[0]).toMatchObject({ supplier_variant_id: "V-0007-1", sku: "CJ-SKU-0007-1", variant_key: "Blue-S", length_mm: "120.00" });
    expect(vs[2]!.variant_key).toBe("Green L");                                              // the tab in "Green\tL" is gone
    const inv = await inventoryOf(c.workspaceId, pid(7));
    expect(inv).toHaveLength(nVariants(7) * 2);
    expect(inv[0]).toMatchObject({ country_code: "CN" }); expect(inv[1]).toMatchObject({ country_code: "US", total_inventory: 107, supplier_inventory: 60, factory_inventory: 47 });
    expect(await variantCount(c.workspaceId)).toBe(nVariants(3) + nVariants(7) + nVariants(14));
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 80, reserved: 0 });          // 50 discovery + 30 hydrate
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
    expect((await connOf(c.connectionId))!.status).toBe("active");
    const ev = await admin<{ kind: string }[]>`select kind from public.integration_events where job_id = ${jobId}`;
    expect(ev.map((e) => e.kind).sort()).toEqual(["job_succeeded", "sync_started"]);
    // products that were NOT hydrated stay summary-only
    expect((await productOf(c.workspaceId, pid(5)))!.detail_level).toBe("summary");
  });

  it("re-hydrating is idempotent: no duplicates, everything 'unchanged', but the points are (correctly) spent again", async () => {
    const c = await seeded("mockstock");
    await jobStatusIs(await hydrateAs(c, [pid(7), pid(8)]), "succeeded");
    const before = { v: await variantCount(c.workspaceId), i: await inventoryCount(c.workspaceId), p: await productOf(c.workspaceId, pid(7)) };
    const j2 = await jobStatusIs(await hydrateAs(c, [pid(7), pid(8)]), "succeeded");
    expect(await variantCount(c.workspaceId)).toBe(before.v); expect(await inventoryCount(c.workspaceId)).toBe(before.i);
    expect((await itemsOf(j2.id as string)).map((i) => [i.new_count, i.changed_count])).toEqual([[0, 0], [0, 0]]);
    expect((await productOf(c.workspaceId, pid(7)))!.detail_hash).toBe(before.p!.detail_hash);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 90, reserved: 0 });          // 50 + 20 + 20
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("as real CJ answers, with no stock: the product and its variants are saved, and no stock is invented", async () => {
    const c = await seeded("mockok");
    await jobStatusIs(await hydrateAs(c, [pid(7)]), "succeeded");
    expect(await variantCount(c.workspaceId)).toBe(nVariants(7));
    expect(await inventoryCount(c.workspaceId)).toBe(0);
    expect(await productOf(c.workspaceId, pid(7))).toMatchObject({ detail_level: "full", weight_g: "120.00" });
  });

  it("changed content is written: stock moves, the item records a change (not a new product)", async () => {
    const c = await seeded("mockdetailmutate");
    await jobStatusIs(await hydrateAs(c, [pid(7)]), "succeeded");
    const us1 = (await inventoryOf(c.workspaceId, pid(7))).find((r) => r.country_code === "US")!.total_inventory;
    const j2 = await jobStatusIs(await hydrateAs(c, [pid(7)]), "succeeded");
    const us2 = (await inventoryOf(c.workspaceId, pid(7))).find((r) => r.country_code === "US")!.total_inventory;
    expect(Number(us2)).toBe(Number(us1) + 1);
    expect((await itemsOf(j2.id as string))[0]).toMatchObject({ new_count: 0, changed_count: 1 });
    expect(await variantCount(c.workspaceId)).toBe(nVariants(7));                           // replaced, not duplicated
  });

  it("a product CJ no longer has: dead at once, charged like any call, marked unavailable; the others succeed; retry creates a new run for it", async () => {
    const c = await seeded("mockgone");
    const jobId = await hydrateAs(c, [pid(12), pid(13), pid(14)]);
    const job = await jobStatusIs(jobId, "partially_failed");
    expect(job).toMatchObject({ points_used: 30 });
    const items = await itemsOf(jobId);
    expect(items.map((i) => [i.item_key, i.status])).toEqual([["pid:MOCK-0012", "succeeded"], ["pid:MOCK-0013", "dead"], ["pid:MOCK-0014", "succeeded"]]);
    expect(items[1]).toMatchObject({ last_error_code: "not_found", points_used: 10, attempts: 1 });
    expect((await productOf(c.workspaceId, pid(13)))).toMatchObject({ availability: "unavailable", detail_level: "summary" });
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 80, reserved: 0 }); expect(await ledgerBalanced(c.workspaceId)).toBe(true);
    const retry = await retryAs(c, jobId);
    const j2 = await jobStatusIs(retry, "partially_failed");
    expect(j2.title).toMatch(/^Retry:/);
    expect((await itemsOf(jobId)).filter((i) => i.status === "retried")).toHaveLength(1);
    expect((await itemsOf(retry)).map((i) => [i.item_key, i.status])).toEqual([["pid:MOCK-0013", "dead"]]);
  });

  it("an unreadable product is CHARGED, tried 3 times, then dead-lettered; the run continues and ends partially_failed", async () => {
    const c = await seeded("mockbaddetail");
    const jobId = await hydrateAs(c, [pid(11), pid(12)]);
    const job = await jobStatusIs(jobId, "partially_failed");
    expect(job).toMatchObject({ points_used: 40 });                                          // 3 charged attempts + the good product
    const items = await itemsOf(jobId);
    expect(items[0]).toMatchObject({ item_key: "pid:MOCK-0011", status: "dead", attempts: 3, points_used: 30, last_error_code: "bad_shape" });
    expect(items[1]).toMatchObject({ item_key: "pid:MOCK-0012", status: "succeeded" });
    expect((await productOf(c.workspaceId, pid(11)))!.detail_level).toBe("summary");
    expect(detailCalls(mock)).toBe(4);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 90, reserved: 0 }); expect(await ledgerBalanced(c.workspaceId)).toBe(true);
    const ev = await admin<{ kind: string }[]>`select kind from public.integration_events where job_id = ${jobId}`;
    expect(ev.map((e) => e.kind)).toContain("item_dead");
  });

  it("budget: enqueue is refused when under 10 points remain, and a run that runs dry mid-way keeps what it saved", async () => {
    const c = await seeded("mockok");
    await admin`update public.budget_usage set used = 29995 where workspace_id = ${c.workspaceId}`;
    await expect(hydrateAs(c, [pid(1)])).rejects.toMatchObject({ code: "53400" });
    await admin`update public.budget_usage set used = 29980 where workspace_id = ${c.workspaceId}`;       // 20 left: two products fit
    const jobId = await hydrateAs(c, [pid(1), pid(2), pid(3)]);
    const job = await jobStatusIs(jobId, "failed");
    expect(job.error_code).toBe("budget_exceeded");
    expect((await itemsOf(jobId)).map((i) => [i.item_key, i.status, i.last_error_code])).toEqual([   // S7b: the one never reached is recorded
      ["pid:MOCK-0001", "succeeded", null], ["pid:MOCK-0002", "succeeded", null], ["pid:MOCK-0003", "failed", "budget_exceeded"]]);
    expect(detailCalls(mock)).toBe(2);                                                       // the third product never reached CJ
    expect((await productOf(c.workspaceId, pid(2)))!.detail_level).toBe("full"); expect((await productOf(c.workspaceId, pid(3)))!.detail_level).toBe("summary");
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 30000, reserved: 0 });      // exactly the limit, nothing held
  });

  it("a 503 refunds the hold, saves nothing and retries the job later; the connection stays active", async () => {
    const c = await seeded("mockdetail503");
    const jobId = await hydrateAs(c, [pid(1)]);
    const j = await waitFor("first 503 handled", async () => { const x = await jobById(jobId); return x.status === "queued" && x.error_code === "supplier_unavailable" ? x : null; });
    expect(j).toMatchObject({ attempts: 1, error_code: "supplier_unavailable" });
    expect(await variantCount(c.workspaceId)).toBe(0);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 50, reserved: 0 });          // only the discovery page: failed calls cost nothing
    expect((await connOf(c.connectionId))!.status).toBe("active");
    await cancelAs(c, jobId);
  });

  it("a request CJ rejects (HTTP 400) fails the run but the CONNECTION stays active", async () => {
    const c = await seeded("mockdetailbad400");
    const job = await jobStatusIs(await hydrateAs(c, [pid(1)]), "failed");
    expect(job.error_code).toBe("supplier_rejected");
    expect((await connOf(c.connectionId))!.status).toBe("active");
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 50, reserved: 0 }); expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("an access token CJ no longer accepts is renewed once; the key is not blamed and the connection stays active", async () => {
    const c = await seeded("mocktokexpire");
    const job = await jobStatusIs(await hydrateAs(c, [pid(1)]), "succeeded");
    expect(job.attempts).toBe(0);
    expect((await connOf(c.connectionId))!.status).toBe("active");
    expect(await variantCount(c.workspaceId)).toBe(nVariants(1));
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 60, reserved: 0 });
  });

  it("cancel mid-run: products already saved stay, the rest never reach CJ, and the run ends cancelled", async () => {
    const c = await seeded("mockdetailslow");
    const jobId = await hydrateAs(c, [pid(1), pid(2), pid(3), pid(4), pid(5), pid(6)]);
    await waitFor("one product saved", async () => (await itemsOf(jobId)).length >= 1);
    await cancelAs(c, jobId);
    const job = await jobStatusIs(jobId, "cancelled");
    const done = (await itemsOf(jobId)).length;
    expect(done).toBeGreaterThanOrEqual(1); expect(done).toBeLessThan(6);
    expect(job.finished_at).not.toBeNull();
    await sleep(600);
    expect((await itemsOf(jobId)).length).toBe(done);                                        // nothing is written after the run ended
    expect(await usageOf(c.workspaceId)).toMatchObject({ reserved: 0 }); expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("disconnecting mid-run stops the run and leaves no credentials; late writes are refused", async () => {
    const c = await seeded("mockdetailslow");
    const jobId = await hydrateAs(c, [pid(1), pid(2), pid(3), pid(4), pid(5), pid(6)]);
    await waitFor("one product saved", async () => (await itemsOf(jobId)).length >= 1);
    await disconnectAs(c);
    const job = await waitFor("run closed", async () => { const j = await jobById(jobId); return ["cancelled", "failed", "partially_failed", "succeeded"].includes(j.status as string) ? j : null; });
    expect(["cancelled", "failed"]).toContain(job.status);
    const done = (await itemsOf(jobId)).length; await sleep(700);
    expect((await itemsOf(jobId)).length).toBe(done);
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("only products of this workspace's catalog can be hydrated (checked by the database, not the page)", async () => {
    const c = await seeded("mockok");
    await expect(hydrateAs(c, ["MOCK-0200"])).rejects.toMatchObject({ code: "22023" });      // never synced here
    await expect(hydrateAs(c, [pid(1), "NOPE"])).rejects.toMatchObject({ code: "22023" });
    expect(detailCalls(mock)).toBe(0);
  });

  it("selection: a member shortlists products and the shortlist is read back under RLS", async () => {
    const c = await seeded("mockok");
    expect((await callAs(c.userId, "catalog_selection_set", [c.workspaceId, "cj", pid(1), true], ["uuid", "text", "text", "boolean"]))!.catalog_selection_set).toBe(true);
    const rows = await admin<{ n: string }[]>`select count(*)::text n from public.catalog_selections where workspace_id = ${c.workspaceId}`;
    expect(Number(rows[0]!.n)).toBe(1);
  });

  it("nothing secret or product-shaped leaks: logs and every public table stay clean of the key, tokens and CJ text", async () => {
    const c = await seeded("mockok");
    await jobStatusIs(await hydrateAs(c, [pid(7)]), "succeeded");
    const text = sink.text();
    for (const k of keys) expect(text).not.toContain(k);
    expect(text).not.toMatch(/mocktok-|mockref-/);
    expect(text).not.toMatch(/alert\(1\)|Blue-S|cc-west-usa|Mock <b>/);                      // product content is never logged
    expect(text).toContain("product saved");
    for (const k of keys) expect(await publicTablesContain(new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBe(0);
    expect(await publicTablesContain(/mocktok-|mockref-/)).toBe(0);
  });

  it("product text never reaches the database server logs through the worker path; a literal control statement does (so the scan is not blind)", async () => {
    const c = await seeded("mockok");
    const canary = "CANARYPRODUCT" + Math.random().toString(36).slice(2, 10);
    const dbContainer = "supabase_db_" + (process.env.SUPABASE_PROJECT_ID ?? "arcatic-inventory");
    const logs = (): string | null => {                                                 // Postgres writes its log to stderr, which docker replays on stderr
      const r = spawnSync("docker", ["logs", dbContainer], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
      return r.status === 0 ? (r.stdout ?? "") + (r.stderr ?? "") : null;
    };
    if (logs() === null) return;                                                        // no docker access in this environment: nothing to scan
    // a refused write over the REAL worker connection with bound parameters (stale token -> LEASE error)
    const w = postgres(node.url, { max: 1, onnotice: () => {} });
    const bogus = "00000000-0000-4000-8000-000000000000";
    const detail = { pid: "MOCK-0001", title: canary, descriptionText: canary + " description", variants: [{ vid: "V1", variantKey: canary }] };
    await expect(w`select * from public.hydrate_commit_product(${bogus}::uuid, ${bogus}::uuid, ${"MOCK-0001"}::text, ${10}::int, ${JSON.stringify(detail)}::text::jsonb)`).rejects.toBeTruthy();
    await w.end({ timeout: 5 });
    // positive control: the same canary as a LITERAL in a failing statement IS logged by Postgres
    await expect(admin.unsafe(`select public.hydrate_commit_product('${bogus}'::uuid, '${bogus}'::uuid, 'X', 10, '{"t":"${canary}-control"}'::jsonb)`)).rejects.toBeTruthy();
    await sleep(1500);
    const text = logs()!;
    expect(text).toContain(canary + "-control");                                        // the control is visible: the scan can see statements
    expect(text.replace(new RegExp(canary + "-control", "g"), "")).not.toContain(canary);   // the worker path leaked nothing
    expect(await publicTablesContain(new RegExp(canary))).toBe(0);
    void c;
  });
});
