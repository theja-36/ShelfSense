/**
 * S5b end to end: tracking, scheduled refresh, CJ change alerts (register -> subscribe -> signed message -> refresh) and teardown,
 * against the mock CJ, a real worker role and the local Postgres. The receiver below stands in for the web route: it does exactly
 * what the route does (hand the raw body and signature to inbox_insert_webhook as the anonymous role, always answer 200).
 * No real CJ account or key exists anywhere in this file.
 */
import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import type { Runner } from "../../src/runner.js";
import {
  activeConn, admin, callAs, cleanup, connOf, createNode, disconnectAs, enqueueAs, hydrateAs, jobById, jobStatusIs, ledgerBalanced,
  LogSink, productOf, publicTablesContain, rotateAs, secretKinds, sleep, startWorker, usageOf, waitFor, type Conn, type NodeRole,
} from "./helpers.js";

let mock: MockCj; let node: NodeRole; let runner: Runner; let receiver: Server; let base = "";
const sink = new LogSink();
const received: number[] = [];

beforeAll(async () => {
  await cleanup();
  mock = await startMockCj(0);
  receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const m = /^\/api\/webhooks\/cj\/([0-9a-f-]{36})\/([0-9a-f]{36})$/.exec(req.url ?? "");
      const done = () => { received.push(200); res.writeHead(200).end(); };
      if (!m) return done();
      admin.begin(async (tx) => {
        await tx.unsafe("set local role anon");
        await tx`select public.inbox_insert_webhook(${m[1]!}::uuid, ${m[2]!}, ${String(req.headers.sign ?? "")}, ${Buffer.concat(chunks).toString("utf8")})`;
      }).then(done, done);
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(receiver.address() as { port: number }).port}`;
  node = await createNode("wh");
  runner = await startWorker(node, mock.url, sink, { WEBHOOK_BASE_URL: base, WEBHOOK_COALESCE_SECONDS: "0" });
});
afterAll(async () => { await runner?.stop(); await mock?.close(); receiver?.close(); await cleanup(); await admin.end({ timeout: 5 }); });

const pid = (n: number) => "MOCK-" + String(n).padStart(4, "0");
const trackAs = (c: Conn, pids: string[], on = true) => callAs(c.userId, "catalog_track_set", [c.workspaceId, "cj", "{" + pids.join(",") + "}", on], ["uuid", "text", "text::text[]", "boolean"]);
const alertsAs = (c: Conn, on: boolean) => callAs(c.userId, "connection_set_webhooks", [c.connectionId, on], ["uuid", "boolean"]);
const scheduleAs = (c: Conn, hours: number | null) => callAs(c.userId, "connection_set_refresh", [c.connectionId, hours], ["uuid", "smallint"]);
const trackedOf = (ws: string) => admin<{ supplier_product_id: string; active: boolean; subscribed: boolean }[]>`select supplier_product_id, active, subscribed from public.catalog_tracked where workspace_id = ${ws} order by supplier_product_id`;
const jobsOf = (connectionId: string, kind: string) => admin<Record<string, unknown>[]>`select * from public.sync_jobs where connection_id = ${connectionId} and kind = ${kind} order by created_at`;
const inboxOf = (connectionId: string) => admin<{ status: string; body: string | null }[]>`select status, body from public.webhook_inbox where connection_id = ${connectionId} order by id`;
const stateIs = (c: Conn, state: string) => waitFor(`alerts ${state}`, async () => (await connOf(c.connectionId))!.webhook_state === state);

async function seeded(marker = "mockok"): Promise<Conn> {
  const c = await activeConn(marker);
  await jobStatusIs(await enqueueAs(c, { keyWord: "", maxPages: 1, pageSize: 20 }), "succeeded");
  return c;
}
/** Tracked + alerts on + everything subscribed. */
async function alerting(pids: string[], marker = "mockok"): Promise<Conn> {
  const c = await seeded(marker);
  await trackAs(c, pids);
  await alertsAs(c, true);
  await stateIs(c, "on");
  await waitFor("subscribed", async () => (await trackedOf(c.workspaceId)).every((t) => t.subscribed));
  await waitFor("sync closed", async () => (await jobsOf(c.connectionId, "webhook_sync")).every((j) => j.status === "succeeded"));
  return c;
}

describe("CJ change alerts (real Postgres, real worker role, mock CJ)", () => {
  it("nothing is changed at CJ until an admin turns alerts on", async () => {
    const c = await seeded();
    await trackAs(c, [pid(1), pid(2)]);
    await sleep(2500);                                                     // several maintenance passes
    expect(mock.account(c.cjUser).sets).toEqual([]);
    expect(mock.account(c.cjUser).subscribeCalls).toEqual([]);
    expect(await jobsOf(c.connectionId, "webhook_sync")).toEqual([]);
    expect(await jobsOf(c.connectionId, "refresh")).toEqual([]);
  });

  it("enable -> registers product + stock only, subscribes; a signed alert refreshes exactly the tracked product", async () => {
    const c = await alerting([pid(3), pid(4)]);
    const a = mock.account(c.cjUser);
    expect(a.sets).toHaveLength(1);
    expect(Object.keys(a.sets[0]!).sort()).toEqual(["product", "stock"]);
    const [priv] = await admin<{ webhook_path_token: string }[]>`select webhook_path_token from public.connection_private where connection_id = ${c.connectionId}`;
    expect(a.callback).toBe(`${base}/api/webhooks/cj/${c.connectionId}/${priv!.webhook_path_token}`);
    expect(a.subscribed.sort()).toEqual([pid(3), pid(4)]);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 60, reserved: 0 });                 // 50 discovery + 10 subscribe
    expect((await productOf(c.workspaceId, pid(3)))!.detail_level).toBe("summary");

    expect(await mock.emit(c.cjUser, "PRODUCT", { pid: pid(3), productNameEn: "CANARY-ALERT-TEXT-9931" })).toBe(200);
    const job = await waitFor("alert refresh", async () => (await jobsOf(c.connectionId, "webhook_refresh"))[0]);
    await jobStatusIs(job.id as string, "succeeded");
    expect(await jobById(job.id as string)).toMatchObject({ points_used: 10, pages_planned: 1, trigger: "system" });
    expect((await productOf(c.workspaceId, pid(3)))!.detail_level).toBe("full");
    expect((await productOf(c.workspaceId, pid(4)))!.detail_level).toBe("summary");
    expect(await inboxOf(c.connectionId)).toEqual([{ status: "done", body: null }]);               // the message is not kept
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);

    // STOCK messages name variants, not products
    expect(await mock.emit(c.cjUser, "STOCK", { "V-0003-1": [{ vid: "V-0003-1", countryCode: "US", storageNum: 5 }] })).toBe(200);
    await waitFor("second alert refresh", async () => (await jobsOf(c.connectionId, "webhook_refresh")).filter((j) => j.status === "succeeded").length === 2);
  });

  it("a forged signature, an untracked product and an order message cause no CJ call", async () => {
    const c = await alerting([pid(5)]);
    const before = (await usageOf(c.workspaceId))!.used;
    await mock.emit(c.cjUser, "PRODUCT", { pid: pid(5) }, { badSign: true });
    await mock.emit(c.cjUser, "PRODUCT", { pid: pid(9) });
    await mock.emit(c.cjUser, "ORDER", { pid: pid(5), orderId: "1" });
    await waitFor("all processed", async () => { const r = await inboxOf(c.connectionId); return r.length === 3 && r.every((x) => x.status !== "pending"); });
    await sleep(2500);
    expect((await inboxOf(c.connectionId)).map((x) => x.status)).toEqual(["rejected", "done", "done"]);
    expect(await jobsOf(c.connectionId, "webhook_refresh")).toEqual([]);
    expect((await usageOf(c.workspaceId))!.used).toBe(before);
    const [e] = await admin<{ n: string }[]>`select count(*)::text n from public.integration_events where connection_id = ${c.connectionId} and kind = 'webhook_rejected'`;
    expect(e!.n).toBe("1");
  });

  it("untracking unsubscribes at CJ; turning alerts off cancels, unsubscribes the rest and ignores late messages", async () => {
    const c = await alerting([pid(1), pid(2)]);
    await trackAs(c, [pid(1)], false);
    await waitFor("unsubscribed", async () => (await trackedOf(c.workspaceId)).length === 1);
    expect(mock.account(c.cjUser).subscribed).toEqual([pid(2)]);

    const url = mock.account(c.cjUser).callback!;
    await alertsAs(c, false);
    await stateIs(c, "off");
    const a = mock.account(c.cjUser);
    expect(a.subscribed).toEqual([]);
    expect(a.sets.at(-1)!.product).toEqual({ type: "CANCEL", callbackUrls: [url] });
    expect(a.callback).toBeNull();
    expect(await trackedOf(c.workspaceId)).toEqual([{ supplier_product_id: pid(2), active: true, subscribed: false }]);     // still tracked
    await fetch(url, { method: "POST", headers: { sign: "A".repeat(43) + "=" }, body: '{"type":"PRODUCT","params":{"pid":"MOCK-0002"}}' });
    expect(await inboxOf(c.connectionId)).toEqual([]);
  });

  it("scheduled refresh updates stale tracked products once an admin turns it on", async () => {
    const c = await seeded();
    await trackAs(c, [pid(6), pid(7)]);
    await jobStatusIs(await hydrateAs(c, [pid(7)]), "succeeded");             // fresh: not due
    await scheduleAs(c, 24);
    const job = await waitFor("scheduled run", async () => (await jobsOf(c.connectionId, "refresh"))[0]);
    await jobStatusIs(job.id as string, "succeeded");
    expect(await jobById(job.id as string)).toMatchObject({ trigger: "schedule", pages_planned: 1, points_used: 10 });
    expect((await productOf(c.workspaceId, pid(6)))!.detail_level).toBe("full");
    await sleep(2500);
    expect(await jobsOf(c.connectionId, "refresh")).toHaveLength(1);          // nothing due again for 24 h
    await admin`update public.catalog_products set hydrated_at = now() - interval '25 hours' where workspace_id = ${c.workspaceId} and hydrated_at is not null`;
    await admin`update public.catalog_tracked set refresh_attempted_at = now() - interval '25 hours' where workspace_id = ${c.workspaceId}`;
    await waitFor("next run", async () => (await jobsOf(c.connectionId, "refresh")).length === 2);
    await scheduleAs(c, null);
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
  });

  it("refused products are remembered, not retried in a loop", async () => {
    const c = await seeded("mocksubrefuse");
    await trackAs(c, [pid(13), pid(14)]);
    await alertsAs(c, true);
    await stateIs(c, "on");
    await waitFor("subscribe recorded", async () => (await trackedOf(c.workspaceId)).some((t) => t.subscribed));
    await sleep(3000);
    expect(mock.account(c.cjUser).subscribeCalls).toHaveLength(1);
    expect((await trackedOf(c.workspaceId)).map((t) => t.subscribed)).toEqual([false, true]);
  });

  it("a refused callback address leaves alerts off and the connection healthy", async () => {
    const c = await seeded("mockwebhookbad");
    await alertsAs(c, true);
    await stateIs(c, "off");
    const [job] = await jobsOf(c.connectionId, "webhook_sync");
    expect(job).toMatchObject({ status: "failed", error_code: "supplier_rejected_webhook" });
    expect((await connOf(c.connectionId))!.status).toBe("active");
  });

  it("replacing the key or disconnecting turns alerts off here; later messages are dropped", async () => {
    const c = await alerting([pid(2)]);
    const url = mock.account(c.cjUser).callback!;
    await rotateAs(c, `${c.cjUser}@api@mockokROTATED0123456789`);
    expect((await connOf(c.connectionId))!.webhook_state).toBe("off");
    expect((await trackedOf(c.workspaceId)).map((t) => t.subscribed)).toEqual([false]);
    await waitFor("re-verified", async () => (await connOf(c.connectionId))!.status === "active" && (await secretKinds(c.connectionId)).includes("webhook_key"));
    expect((await connOf(c.connectionId))!.webhook_state).toBe("off");        // re-enabling is the admin's choice

    const d = await alerting([pid(2)]);
    await scheduleAs(d, 12);
    await disconnectAs(d);
    expect((await connOf(d.connectionId))!).toMatchObject({ status: "disconnected", webhook_state: "off", refresh_every_hours: null });
    await mock.emit(d.cjUser, "PRODUCT", { pid: pid(2) });
    expect(await inboxOf(d.connectionId)).toEqual([]);
    expect(await secretKinds(d.connectionId)).toEqual([]);

    for (const url2 of [url, mock.account(d.cjUser).callback!]) {
      const token = url2.split("/").pop()!;
      expect(sink.text()).not.toContain(token);                              // the callback address never reaches the logs
    }
  });

  it("database server logs: the signing key, the callback token and the alert text never appear; a literal control does", async () => {
    const dbContainer = `supabase_db_${process.env.SUPABASE_PROJECT_ID ?? "arcatic-inventory"}`;
    const logs = (): string | null => {
      const r = spawnSync("docker", ["logs", "--since", "10m", dbContainer], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
      return r.status === 0 ? r.stdout + r.stderr : null;
    };
    if (logs() === null) return;                                                        // no docker access in this environment: nothing to scan
    const canary = "CANARYALERT" + Math.random().toString(36).slice(2, 10);
    const c = await alerting([pid(1)]);
    const url = mock.account(c.cjUser).callback!;
    const token = url.split("/").pop()!;
    expect(await mock.emit(c.cjUser, "PRODUCT", { pid: pid(1), productNameEn: canary })).toBe(200);
    expect(await mock.emit(c.cjUser, "PRODUCT", { pid: pid(1), productNameEn: canary + "-forged" }, { badSign: true })).toBe(200);
    await waitFor("processed", async () => { const r = await inboxOf(c.connectionId); return r.length === 2 && r.every((x) => x.status !== "pending"); });
    // positive control: the same canary as a LITERAL in a failing statement IS logged by Postgres
    await expect(admin.unsafe(`select public.webhook_sync_begin('00000000-0000-0000-0000-000000000000'::uuid, '${canary}-control'::uuid)`)).rejects.toBeTruthy();
    await sleep(1000);
    const text = logs()!;
    expect(text).toContain(canary + "-control");
    const rest = text.split(canary + "-control").join("");
    expect(rest).not.toContain(canary);
    expect(rest).not.toContain(token);
    expect(rest).not.toContain("open-" + c.cjUser);                                    // the HMAC key
  });

  it("no key, webhook key, access token or message text reaches the logs or the public tables", async () => {
    const logs = sink.text();
    expect(logs).not.toMatch(/@api@mock|mocktok-|mockref-|CANARY-ALERT-TEXT-9931|open-CJUser\d/);
    expect(logs).not.toMatch(/\/api\/webhooks\/cj\/[0-9a-f-]{36}\/[0-9a-f]{36}/);
    expect(await publicTablesContain(/@api@mock|mocktok-|mockref-|open-CJUser\d|CANARY-ALERT-TEXT-9931/)).toBe(0);
    expect(logs).toContain("webhook messages processed");                      // positive control: the sink did capture this worker
  });
});
