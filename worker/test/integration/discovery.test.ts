/**
 * Discovery sync against the mock CJ, a real worker role and the local Postgres (S4).
 * Every run goes through the SAME SQL functions the browser uses (enqueue / cancel / retry as the signed-in user); the worker
 * claims, pages, reserves budget and commits exactly as in production. No real CJ account or key exists anywhere in this file.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import type { Runner } from "../../src/runner.js";
import {
  activeConn, admin, bumpNow, cancelAs, catalogCount, cleanup, connOf, createNode, disconnectAs, enqueueAs, itemsOf, jobById, jobStatusIs, LogSink, ledgerBalanced,
  listCalls, publicTablesContain, retryAs, secretKinds, sleep, startWorker, usageOf, waitFor, type Conn, type NodeRole,
} from "./helpers.js";

let mock: MockCj; let node: NodeRole; let runner: Runner; const sink = new LogSink();
const keys: string[] = [];

beforeAll(async () => {
  await cleanup();
  mock = await startMockCj(0);
  node = await createNode("disc");
  runner = await startWorker(node, mock.url, sink);
});
afterAll(async () => { await runner?.stop(); await mock?.close(); await cleanup(); await admin.end({ timeout: 5 }); });
beforeEach(() => mock.reset());

const conn = async (marker: string) => { const c = await activeConn(marker); keys.push(c.key); return c; };
const rowsOf = (ws: string) => admin<Record<string, unknown>[]>`select * from public.catalog_products where workspace_id = ${ws} order by supplier_product_id`;

describe("discovery (real Postgres, real worker role, mock CJ)", () => {
  it("happy path: a keyword search fills the catalog, spends exactly the points it used, and every number adds up", async () => {
    const c = await conn("mockok");
    const jobId = await enqueueAs(c, { keyWord: "watch", maxPages: 2, pageSize: 100 });
    const job = await jobStatusIs(jobId, "succeeded");
    expect(job).toMatchObject({ kind: "discovery", attempts: 0, points_used: 50, pages_planned: 1 });            // 35 watches fit on page 1: page 2 is never paid for
    expect(await catalogCount(c.workspaceId)).toBe(35);
    expect(listCalls(mock)).toBe(1);
    const items = await itemsOf(jobId);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ item_key: "page:1", status: "succeeded", points_used: 50, seen_count: 35, new_count: 35, changed_count: 0 });
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 50, reserved: 0 });
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
    const [p28] = await admin<Record<string, unknown>[]>`select * from public.catalog_products where workspace_id = ${c.workspaceId} and supplier_product_id = 'MOCK-0028'`;
    expect(p28).toMatchObject({ title: "Watch model 0028", sku: "CJ-SKU-0028", sell_price_min: "2.00", sell_price_max: "4.00", delivery_cycle: null, delivery_min: null, delivery_max: null, category_path: "Home > Watches > Mock", detail_level: "summary", availability: "active", connection_id: c.connectionId });
    expect(p28!.main_image).toMatch(/^https:\/\//);
    const ev = await admin<{ kind: string }[]>`select kind from public.integration_events where job_id = ${jobId}`;
    expect(ev.map((e) => e.kind).sort()).toEqual(["job_succeeded", "sync_started"]);
    expect(Number((await admin<{ n: string }[]>`select count(*)::text n from public.integration_events where connection_id = ${c.connectionId} and kind = 'sync_requested'`)[0]!.n)).toBe(1);
  });

  it("re-running the same search is idempotent: no duplicates, everything 'unchanged', but the points are (correctly) spent again", async () => {
    const c = await conn("mockok");
    const p = { keyWord: "", maxPages: 3, pageSize: 100 };
    const j1 = await jobStatusIs(await enqueueAs(c, p), "succeeded");
    expect(j1).toMatchObject({ points_used: 150, pages_planned: 3 });
    expect(await catalogCount(c.workspaceId)).toBe(250);
    const j2 = await jobStatusIs(await enqueueAs(c, p), "succeeded");
    expect(j2.id).not.toBe(j1.id);
    expect(await catalogCount(c.workspaceId)).toBe(250);
    const items = await itemsOf(j2.id as string);
    expect(items.map((i) => [i.new_count, i.changed_count, i.seen_count])).toEqual([[0, 0, 100], [0, 0, 100], [0, 0, 50]]);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 300, reserved: 0 });
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("a double click is ONE run", async () => {
    const c = await conn("mocklistslow");
    const [a, b, d] = await Promise.all([enqueueAs(c, { keyWord: "lamp", maxPages: 2 }), enqueueAs(c, { keyWord: "lamp", maxPages: 2 }), enqueueAs(c, { keyWord: "lamp", maxPages: 2 })]);
    expect(new Set([a, b, d]).size).toBe(1);
    await jobStatusIs(a, "succeeded");
    expect(Number((await admin<{ n: string }[]>`select count(*)::text n from public.sync_jobs where connection_id = ${c.connectionId} and kind = 'discovery'`)[0]!.n)).toBe(1);
  });

  it("budget exhausted: the run makes NO call to CJ, says why, and the budget is untouched", async () => {
    const c = await conn("mockok");
    await admin`insert into public.budget_usage (workspace_id, pool, period_key, used, reserved, limit_snapshot) values (${c.workspaceId}, 'cj', to_char(now() at time zone 'utc', 'YYYY-MM-DD'), 29990, 0, 30000)`;
    await expect(enqueueAs(c, { maxPages: 1 })).rejects.toMatchObject({ code: "53400" });                       // refused at the door...
    const [j] = await admin<{ id: string }[]>`insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, params) values (${c.workspaceId}, ${c.connectionId}, 'discovery', 'user', '{"maxPages":1,"pageSize":100,"orderBy":0}') returning id`;
    const job = await jobStatusIs(j!.id, "failed");                                                              // ...and refused again by the worker if the budget drops after enqueue
    expect(job).toMatchObject({ error_code: "budget_exceeded" });
    expect(job.error_message as string).toMatch(/00:00 UTC/);
    expect(listCalls(mock)).toBe(0);
    expect(await catalogCount(c.workspaceId)).toBe(0);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 29990, reserved: 0 });
    expect(Number((await admin<{ n: string }[]>`select count(*)::text n from public.integration_events where connection_id = ${c.connectionId} and kind = 'budget_blocked'`)[0]!.n)).toBe(1);
  });

  it("budget runs out mid-run: the pages already saved stay, the next page is not requested", async () => {
    const c = await conn("mockok");
    await admin`insert into public.budget_usage (workspace_id, pool, period_key, used, reserved, limit_snapshot) values (${c.workspaceId}, 'cj', to_char(now() at time zone 'utc', 'YYYY-MM-DD'), 29925, 0, 30000)`;
    const jobId = await enqueueAs(c, { keyWord: "", maxPages: 3, pageSize: 20 });
    const job = await jobStatusIs(jobId, "failed");
    expect(job.error_code).toBe("budget_exceeded");
    expect(await catalogCount(c.workspaceId)).toBe(20);
    expect(listCalls(mock)).toBe(1);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 29975, reserved: 0 });
    const [bal] = await admin<{ d: number }[]>`select (select coalesce(sum(delta),0) from public.budget_ledger where workspace_id = ${c.workspaceId})::int as d`;
    expect(bal!.d).toBe(50);                                                                                       // (the seeded usage has no ledger rows: from the seed on, the ledger tracks exactly what this run did)
  });

  it("CJ quota (HTTP 429): the hold is refunded, the run waits WITHOUT burning an attempt, then resumes where it stopped once CJ reports points again", async () => {
    const c = await conn("mockquota1_");
    const jobId = await enqueueAs(c, { keyWord: "", maxPages: 3, pageSize: 20 });
    const waiting = await waitFor("run deferred by the 429", async () => { const j = await jobById(jobId); return j.status === "queued" && j.error_code === "quota" ? j : null; });   // page 1 saved, page 2 got a 429
    expect(waiting).toMatchObject({ attempts: 0, error_code: "quota" });
    expect(Number(waiting.deferrals)).toBe(1);
    expect(await catalogCount(c.workspaceId)).toBe(20);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 50, reserved: 0 });                              // the rejected call was not charged
    expect((await connOf(c.connectionId))!.points_remaining).toBe(0);                                            // CJ's own reading is mirrored
    // S6: while CJ's last word is "0 left", the reserve forbids spending. A newer report (as a key check would bring) lifts it.
    await admin`update public.connections set points_remaining = 40000, points_seen_at = now() where id = ${c.connectionId}`;
    await bumpNow(c.connectionId);
    const job = await jobStatusIs(jobId, "succeeded");
    expect(job).toMatchObject({ attempts: 0, points_used: 150 });
    expect(await catalogCount(c.workspaceId)).toBe(60);
    expect((await itemsOf(jobId)).map((i) => [i.item_key, i.status])).toEqual([["page:1", "succeeded"], ["page:2", "succeeded"], ["page:3", "succeeded"]]);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 150, reserved: 0 });
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("S6 reserve: after CJ says no points are left, the waiting run stops without another CJ call", async () => {
    const c = await conn("mockquota1_");
    const jobId = await enqueueAs(c, { keyWord: "", maxPages: 3, pageSize: 20 });
    await waitFor("run deferred by the 429", async () => { const j = await jobById(jobId); return j.status === "queued" && j.error_code === "quota" ? j : null; });
    const callsBefore = listCalls(mock);
    await bumpNow(c.connectionId);
    const job = await jobStatusIs(jobId, "failed");
    expect(job).toMatchObject({ error_code: "budget_exceeded", points_used: 50 });
    expect(listCalls(mock)).toBe(callsBefore);
    expect(await catalogCount(c.workspaceId)).toBe(20);                                                          // what was saved stays
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 50, reserved: 0 });
    const [event] = await admin<{ meta: { reason?: string } }[]>`select meta from public.integration_events where workspace_id = ${c.workspaceId} and kind = 'budget_blocked'`;
    expect(event!.meta.reason).toBe("supplier_reserve");
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("a page CJ answers in an unreadable shape is charged, dead-lettered after 3 tries, the rest of the run still lands, and 'retry failed' re-queues exactly that page", async () => {
    const c = await conn("mockbadpage2_");
    const jobId = await enqueueAs(c, { keyWord: "", maxPages: 3, pageSize: 20 });
    const job = await jobStatusIs(jobId, "partially_failed");
    expect(job.points_used).toBe(250);                                                                           // 5 answered calls x 50: pages 1 and 3, and three tries of page 2
    expect(await catalogCount(c.workspaceId)).toBe(40);
    const items = await itemsOf(jobId);
    expect(items.map((i) => [i.item_key, i.status, i.attempts])).toEqual([["page:1", "succeeded", 1], ["page:2", "dead", 3], ["page:3", "succeeded", 1]]);
    expect(items[1]).toMatchObject({ last_error_code: "bad_shape" });
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 250, reserved: 0 });
    const retryId = await retryAs(c, jobId);
    expect((await itemsOf(jobId)).find((i) => i.item_key === "page:2")!.status).toBe("retried");
    const retried = await jobStatusIs(retryId, "partially_failed");                                              // CJ still answers page 2 badly: dead again, nothing else was refetched
    expect((await itemsOf(retryId)).map((i) => [i.item_key, i.status])).toEqual([["page:2", "dead"]]);
    expect(retried.points_used).toBe(150);
    expect(await catalogCount(c.workspaceId)).toBe(40);
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("a transient CJ outage (HTTP 503) retries the whole run with backoff and finishes once CJ recovers", async () => {
    const c = await conn("mocklistflaky");
    const jobId = await enqueueAs(c, { keyWord: "", maxPages: 1, pageSize: 20 });
    const first = await waitFor("first 503 handled", async () => { const j = await jobById(jobId); return j.status === "queued" && j.error_code === "supplier_unavailable" ? j : null; });
    expect(first).toMatchObject({ attempts: 1, error_code: "supplier_unavailable" });
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 0, reserved: 0 });                                // failed calls cost nothing
    for (let i = 0; i < 2; i++) { await bumpNow(c.connectionId); await sleep(500); }
    const job = await jobStatusIs(jobId, "succeeded");
    expect(job.attempts).toBe(2);
    expect(await catalogCount(c.workspaceId)).toBe(20);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 50, reserved: 0 });
  });

  it("a request CJ rejects (HTTP 400) fails the run but the CONNECTION stays active", async () => {
    const c = await conn("mocklistbad400");
    const job = await jobStatusIs(await enqueueAs(c, { keyWord: "x", maxPages: 1 }), "failed");
    expect(job.error_code).toBe("supplier_rejected");
    expect((await connOf(c.connectionId))!.status).toBe("active");
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 0, reserved: 0 });                               // refunded: nothing was ever spent
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("an access token CJ no longer accepts is renewed once; the key is not blamed and the connection stays active", async () => {
    const c = await conn("mocktokexpire");
    const job = await jobStatusIs(await enqueueAs(c, { keyWord: "", maxPages: 1, pageSize: 20 }), "succeeded");
    expect(job.points_used).toBe(50);
    expect((await connOf(c.connectionId))!.status).toBe("active");
    expect(await catalogCount(c.workspaceId)).toBe(20);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 50, reserved: 0 });
  });

  it("cancel mid-run: the run stops at the next page boundary, nothing is left reserved, and the saved pages stay", async () => {
    const c = await conn("mocklistslow");
    const jobId = await enqueueAs(c, { keyWord: "", maxPages: 5, pageSize: 20 });
    await waitFor("first page saved", async () => (await catalogCount(c.workspaceId)) >= 20);
    await cancelAs(c, jobId);
    const job = await jobStatusIs(jobId, "cancelled");
    expect(job.status).toBe("cancelled");
    const saved = await catalogCount(c.workspaceId);
    expect(saved).toBeGreaterThanOrEqual(20); expect(saved).toBeLessThan(100);
    expect(listCalls(mock)).toBeLessThan(5);
    const u = await usageOf(c.workspaceId);
    expect(u!.reserved).toBe(0);
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
    await sleep(1200);
    expect(await catalogCount(c.workspaceId)).toBe(saved);                                                       // nothing lands after the cancel
  });

  it("disconnect mid-run: the run ends, no more rows land, the products already saved are kept, and every credential is gone", async () => {
    const c = await conn("mocklistslow");
    const jobId = await enqueueAs(c, { keyWord: "", maxPages: 5, pageSize: 20 });
    await waitFor("first page saved", async () => (await catalogCount(c.workspaceId)) >= 20);
    await disconnectAs(c);
    await jobStatusIs(jobId, "cancelled");
    const saved = await catalogCount(c.workspaceId);
    expect(saved).toBeGreaterThanOrEqual(20); expect(saved).toBeLessThan(100);
    await sleep(1200);
    expect(await catalogCount(c.workspaceId)).toBe(saved);
    expect((await connOf(c.connectionId))!.status).toBe("disconnected");
    expect(await secretKinds(c.connectionId)).toEqual([]);
    expect((await usageOf(c.workspaceId))!.reserved).toBe(0);
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("two runners of the same node never run the same discovery twice: exactly one claim, exactly the points of one run", async () => {
    const sink2 = new LogSink(); const second = await startWorker(node, mock.url, sink2);
    try {
      const c = await conn("mockok");
      const jobId = await enqueueAs(c, { keyWord: "", maxPages: 3, pageSize: 50 });
      const job = await jobStatusIs(jobId, "succeeded");
      expect(job).toMatchObject({ claims: 1, points_used: 150 });
      expect(listCalls(mock)).toBe(3);
      expect(await catalogCount(c.workspaceId)).toBe(150);
      expect(await usageOf(c.workspaceId)).toMatchObject({ used: 150, reserved: 0 });
    } finally { await second.stop(); }
  });

  it("nothing sensitive leaks: not the API key, not tokens, not the search term, not product text — in logs or any public table", async () => {
    const c = await conn("mockok");
    const needle = "ZEBRASEARCHCANARY";
    const jobId = await enqueueAs(c, { keyWord: needle, maxPages: 1, pageSize: 20 });
    await jobStatusIs(jobId, "succeeded");                                                                       // zero results: that is fine
    const logs = sink.text();
    for (const k of keys) expect(logs).not.toContain(k);
    expect(logs).not.toContain(needle);
    expect(logs).not.toMatch(/mocktok-|mockref-/);
    expect(logs).not.toMatch(/Phone case model|Desk lamp model|Watch model/);
    for (const k of keys) expect(await publicTablesContain(new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBe(0);
    expect(await publicTablesContain(/mocktok-|mockref-/)).toBe(0);
    const j = await jobById(jobId);
    expect(JSON.stringify(j)).not.toMatch(/mocktok-/);
  });
});
