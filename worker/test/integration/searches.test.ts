/** S7b: scheduled searches run by themselves, give way to people, survive CJ failures, and what fails can be retried. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import type { Runner } from "../../src/runner.js";
import {
  activeConn, admin, bumpNow, callAs, catalogCount, cleanup, connOf, createNode, enqueueAs, itemsOf, jobById, jobStatusIs, ledgerBalanced, LogSink,
  rotateAs, sleep, startWorker, waitFor, type Conn, type NodeRole,
} from "./helpers.js";

let mock: MockCj; let node: NodeRole; let runner: Runner; const sink = new LogSink();

beforeAll(async () => {
  await cleanup();
  mock = await startMockCj(0);
  node = await createNode("q");
  runner = await startWorker(node, mock.url, sink, { CJ_CONN_RPS: "2" });       // about half a second per page, so a run can be interrupted
});
afterAll(async () => { await runner?.stop(); await mock?.close(); await cleanup(); await admin.end({ timeout: 5 }); });

const save = async (c: Conn, name: string, params: Record<string, unknown>, hours: number | null = 24) =>
  (await callAs(c.userId, "saved_search_create", [c.workspaceId, "cj", name, JSON.stringify(params), hours], ["uuid", "text", "text", "text::jsonb", "smallint"]))!.saved_search_create as string;
const searchOf = async (id: string) => (await admin<Record<string, unknown>[]>`select * from public.saved_searches where id = ${id}`)[0]!;
const runsOf = (searchId: string) => admin<Record<string, unknown>[]>`select * from public.sync_jobs where search_id = ${searchId} and kind = 'saved_search' order by created_at`;
const runNumber = (searchId: string, n: number) => waitFor(`scheduled run ${n}`, async () => (await runsOf(searchId))[n - 1], 40_000);
/** Time passes: the schedule is due again. */
const makeDue = (searchId: string) => admin`update public.saved_searches set next_run_at = now() - interval '1 second' where id = ${searchId}`;
const hoursUntil = (iso: unknown) => (new Date(iso as string).getTime() - Date.now()) / 3_600_000;
const openFailures = (ws: string) => admin<{ item_id: string; item_key: string; code: string }[]>`select item_id, item_key, code from public._open_failures(${ws}) order by item_key`;
const runToFailure = (c: Conn, jobId: string) => waitFor("run gave up", async () => {
  if ((await jobById(jobId)).status === "failed") return true;
  await bumpNow(c.connectionId);
  return false;
}, 60_000, 200);

describe("a scheduled search", () => {
  it("runs by itself, newest first, counts what is new, and comes round again", async () => {
    const c = await activeConn("mockok");
    const s = await save(c, "Watches", { keyWord: "watch", maxPages: 2, pageSize: 20 });
    const first = await runNumber(s, 1);
    expect(await jobStatusIs(first.id as string, "succeeded", "failed")).toMatchObject({ status: "succeeded", trigger: "schedule", priority: 150 });
    const found = await catalogCount(c.workspaceId);
    expect(found).toBeGreaterThan(0);
    const newIn = async (id: string) => (await itemsOf(id)).reduce((n, i) => n + Number(i.new_count), 0);
    expect(await newIn(first.id as string)).toBe(found);
    expect(Number((await admin<{ n: string }[]>`select count(*)::text n from public.catalog_products where first_seen_job = ${first.id as string}`)[0]!.n)).toBe(found);
    expect(hoursUntil((await searchOf(s)).next_run_at)).toBeGreaterThan(23.9);
    await sleep(2500);
    expect(await runsOf(s)).toHaveLength(1);                                        // not before it is due

    await makeDue(s);
    const second = await runNumber(s, 2);
    expect(await jobStatusIs(second.id as string, "succeeded", "failed")).toMatchObject({ status: "succeeded" });
    expect(await newIn(second.id as string)).toBe(0);
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("gives way to a search the person starts, then finishes where it stopped", async () => {
    const c = await activeConn("mockok");
    const s = await save(c, "Everything", { maxPages: 5, pageSize: 20 });
    const run = await runNumber(s, 1);
    await waitFor("first page saved", async () => (await itemsOf(run.id as string)).length >= 1);
    const mine = await enqueueAs(c, { keyWord: "lamp", maxPages: 1, pageSize: 20 });
    const person = await jobStatusIs(mine, "succeeded", "failed");
    expect(person).toMatchObject({ status: "succeeded" });
    expect((await jobById(run.id as string)).status).not.toBe("succeeded");          // it was still waiting for its turn
    const done = await jobStatusIs(run.id as string, "succeeded", "failed", "partially_failed");
    expect(done).toMatchObject({ status: "succeeded", attempts: 0 });
    expect(Number(done.claims)).toBeGreaterThanOrEqual(2);
    expect(new Date(done.finished_at as string).getTime()).toBeGreaterThan(new Date(person.finished_at as string).getTime());
    const items = await itemsOf(run.id as string);
    expect(items.map((i) => i.item_key)).toEqual(["page:1", "page:2", "page:3", "page:4", "page:5"]);
    expect(items.every((i) => Number(i.attempts) === 1)).toBe(true);                 // no page fetched twice
    expect(Number(done.points_used)).toBe(250);
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("waits through a CJ outage without losing its schedule, and lists what it could not fetch", async () => {
    const c = await activeConn("mocklist503");
    const s = await save(c, "Outage", { maxPages: 2, pageSize: 20 });
    const run = await runNumber(s, 1);
    await runToFailure(c, run.id as string);
    expect(await jobById(run.id as string)).toMatchObject({ status: "failed", error_code: "supplier_unavailable" });
    const conn = (await connOf(c.connectionId))!;
    expect(conn).toMatchObject({ status: "active", refresh_wait_count: 1, refresh_wait_reason: "supplier_unavailable" });
    const search = await searchOf(s);
    expect(search).toMatchObject({ every_hours: 24, failures: 0, paused_reason: null });
    expect(new Date(search.next_run_at as string).getTime()).toBe(new Date(conn.refresh_wait_until as string).getTime());
    expect((await openFailures(c.workspaceId)).map((f) => `${f.item_key} ${f.code}`)).toEqual(["page:1 supplier_unavailable", "page:2 supplier_unavailable"]);
    await sleep(2500);
    expect(await runsOf(s)).toHaveLength(1);                                        // nothing new while waiting

    // the wait is over (and with it the search is due)
    await admin`update public.connections set refresh_wait_until = now() - interval '1 second' where id = ${c.connectionId}`;
    await makeDue(s);
    await runNumber(s, 2);
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("is turned off after five rejected runs; after a fix the failed pages are retried and leave the list", async () => {
    const c = await activeConn("mocklistbad400");
    const s = await save(c, "Rejected", { maxPages: 1, pageSize: 20 });
    for (let n = 1; n <= 5; n++) {
      if (n > 1) await makeDue(s);
      const run = await runNumber(s, n);
      expect(await jobStatusIs(run.id as string, "failed", "succeeded")).toMatchObject({ status: "failed", error_code: "supplier_rejected" });
    }
    expect(await searchOf(s)).toMatchObject({ every_hours: null, next_run_at: null, paused_reason: "supplier_rejected" });
    await sleep(2500);
    expect(await runsOf(s)).toHaveLength(5);

    const open = await openFailures(c.workspaceId);
    expect(open.map((f) => f.item_key)).toEqual(["page:1"]);                          // one entry, not five
    await rotateAs(c, `${c.cjUser}@api@mockokabcdef0123456789`);
    await waitFor("new key accepted", async () => (await connOf(c.connectionId))!.status === "active", 40_000);
    const retry = (await callAs(c.userId, "request_retry_items", [c.workspaceId, `{${open[0]!.item_id}}`], ["uuid", "text::bigint[]"]))!.request_retry_items as string;
    expect(await jobStatusIs(retry, "succeeded", "failed")).toMatchObject({ status: "succeeded", kind: "discovery" });
    expect(await openFailures(c.workspaceId)).toHaveLength(0);
    expect(await catalogCount(c.workspaceId)).toBe(20);
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });
});
