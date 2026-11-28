/** S7a: a connection recovers by itself after CJ's address limit, and outages pause automatic updates instead of switching them off. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import type { Runner } from "../../src/runner.js";
import {
  activeConn, admin, bumpNow, callAs, catalogCount, cleanup, connOf, createNode, enqueueAs, hydrateAs, jobById, jobStatusIs, ledgerBalanced, LogSink,
  productOf, publicTablesContain, sleep, startWorker, usageOf, waitFor, type Conn, type NodeRole,
} from "./helpers.js";

let mock: MockCj; let node: NodeRole; let runner: Runner; const sink = new LogSink();
const statusIs = (id: string, status: string) => waitFor(`connection ${id.slice(0, 8)} -> ${status}`, async () => (await connOf(id))!.status === status, 40_000);

beforeAll(async () => {
  await cleanup();
  mock = await startMockCj(0);
  node = await createNode("r");
  runner = await startWorker(node, mock.url, sink);
});
afterAll(async () => { await runner?.stop(); await mock?.close(); await cleanup(); await admin.end({ timeout: 5 }); });

describe("address limit on a run", () => {
  it("the run waits, then resumes and the connection is active again without anyone pressing anything", async () => {
    const c = await activeConn("mocklistip1");
    const job = await enqueueAs(c, { maxPages: 1, pageSize: 20 });
    await statusIs(c.connectionId, "waiting_capacity");
    await waitFor("run deferred", async () => (await jobById(job)).status === "queued");
    await bumpNow(c.connectionId);
    const done = await jobStatusIs(job, "succeeded", "failed", "partially_failed", "cancelled");
    expect(done).toMatchObject({ status: "succeeded" });
    expect((await connOf(c.connectionId))!.status).toBe("active");
    expect(await catalogCount(c.workspaceId)).toBe(20);
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("a detail load resumes the same way", async () => {
    const c = await activeConn("mockdetailip1");
    await jobStatusIs(await enqueueAs(c, { maxPages: 1, pageSize: 20 }), "succeeded");
    const job = await hydrateAs(c, ["MOCK-0006"]);
    await statusIs(c.connectionId, "waiting_capacity");
    await waitFor("run deferred", async () => (await jobById(job)).status === "queued");
    await bumpNow(c.connectionId);
    expect(await jobStatusIs(job, "succeeded", "failed", "partially_failed")).toMatchObject({ status: "succeeded" });
    expect((await productOf(c.workspaceId, "MOCK-0006"))!.detail_level).toBe("full");
    expect(await eventsOf(c.connectionId, "connection_recovered")).toBe(1);
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("while CJ still refuses the free check, the run keeps waiting: no points, no attempt burned", async () => {
    const c = await activeConn("mocklistip1mockcatip1");
    const job = await enqueueAs(c, { maxPages: 1, pageSize: 20 });
    await waitFor("first refusal", async () => { const j = await jobById(job); return j.status === "queued" && Number(j.deferrals) === 1; });
    const listCallsBefore = mock.stats().calls.length;
    await bumpNow(c.connectionId);
    await waitFor("second refusal", async () => { const j = await jobById(job); return j.status === "queued" && Number(j.deferrals) === 2; });
    expect(await jobById(job)).toMatchObject({ attempts: 0, error_code: "ip_limit" });
    expect((await connOf(c.connectionId))!.status).toBe("waiting_capacity");
    expect(mock.stats().calls.slice(listCallsBefore).map((x) => x.path)).toEqual(["/product/getCategory"]);   // no paid call while refused
    expect((await usageOf(c.workspaceId))?.used ?? 0).toBe(0);
    await bumpNow(c.connectionId);
    expect(await jobStatusIs(job, "succeeded", "failed")).toMatchObject({ status: "succeeded" });
    expect((await connOf(c.connectionId))!.status).toBe("active");
    expect(await publicTablesContain(/203\.0\.113\.7/)).toBe(0);
  });

  it("left waiting with nothing queued: checked again after 30 minutes, not before", async () => {
    const c = await activeConn("mockok");
    const checks = () => admin`select * from public.sync_jobs where connection_id = ${c.connectionId} and kind = 'validate' and trigger = 'schedule'`;
    await admin`update public.connections set status = 'waiting_capacity', status_code = 'ip_limit', last_error_at = now() - interval '29 minutes' where id = ${c.connectionId}`;
    await sleep(2500);
    expect(await checks()).toHaveLength(0);
    await admin`update public.connections set last_error_at = now() - interval '31 minutes' where id = ${c.connectionId}`;
    await statusIs(c.connectionId, "active");
    expect(await checks()).toHaveLength(1);
  });
});

describe("a CJ outage during scheduled updates", () => {
  it("pauses them with a growing wait and leaves them switched on", async () => {
    const c = await activeConn("mockdetail503");
    await jobStatusIs(await enqueueAs(c, { maxPages: 1, pageSize: 20 }), "succeeded");
    await callAs(c.userId, "catalog_track_set", [c.workspaceId, "cj", "{MOCK-0006,MOCK-0007}", true], ["uuid", "text", "text::text[]", "boolean"]);
    await callAs(c.userId, "connection_set_refresh", [c.connectionId, 24], ["uuid", "smallint"]);
    const waits = [30, 60];
    for (const [i, minutes] of waits.entries()) {
      const job = await waitFor(`scheduled run ${i + 1}`, async () => (await refreshJobs(c))[i]);
      await runToFailure(c, job.id as string);
      expect(await jobById(job.id as string)).toMatchObject({ status: "failed", error_code: "supplier_unavailable" });
      const conn = (await connOf(c.connectionId))!;
      expect(conn).toMatchObject({ status: "active", refresh_every_hours: 24, refresh_failures: 0, refresh_wait_count: i + 1, refresh_wait_reason: "supplier_unavailable", refresh_paused_reason: null });
      const left = (new Date(conn.refresh_wait_until as string).getTime() - Date.now()) / 60_000;
      expect(left).toBeGreaterThan(minutes - 2);
      expect(left).toBeLessThanOrEqual(minutes);
      await sleep(2500);
      expect(await refreshJobs(c)).toHaveLength(i + 1);                                       // nothing new while waiting
      await admin`update public.connections set refresh_wait_until = now() - interval '1 second' where id = ${c.connectionId}`;
    }
    await waitFor("tried again after the wait", async () => (await refreshJobs(c)).length === 3);   // the same products, not a day later
    expect(await eventsOf(c.connectionId, "refresh_waiting")).toBe(1);
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });
});

const eventsOf = async (connectionId: string, kind: string) =>
  Number((await admin<{ n: string }[]>`select count(*)::text n from public.integration_events where connection_id = ${connectionId} and kind = ${kind}`)[0]!.n);
const refreshJobs = (c: Conn) => admin<Record<string, unknown>[]>`select * from public.sync_jobs where connection_id = ${c.connectionId} and kind = 'refresh' order by created_at`;
/** Skips the real backoff between attempts until the run gives up. */
const runToFailure = (c: Conn, jobId: string) => waitFor("run gave up", async () => {
  if ((await jobById(jobId)).status === "failed") return true;
  await bumpNow(c.connectionId);
  return false;
}, 60_000, 200);
