/**
 * A REAL worker process killed with SIGKILL while subscribing products (S5b): the job is requeued after the lease expires, another
 * worker finishes it, nothing is subscribed twice in our records, and the dead worker's 10-point hold counts as SPENT.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import type { Runner } from "../../src/runner.js";
import { PEPPER, activeConn, admin, callAs, cleanup, connOf, createNode, enqueueAs, jobById, jobOf, jobStatusIs, ledgerBalanced, LogSink, startWorker, usageOf, waitFor, type NodeRole } from "./helpers.js";

const WORKER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = "http://127.0.0.1:9";                    // never called: no messages are sent in this test
let mock: MockCj; let node: NodeRole; const children: ChildProcess[] = []; let rescuer: Runner | undefined;

function spawnWorker(id: string): { proc: ChildProcess; out: () => string } {
  let out = "";
  const proc = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: WORKER_DIR,
    env: {
      PATH: process.env.PATH ?? "", NODE_ENV: "test", DATABASE_URL: node.url, WORKER_FINGERPRINT_PEPPER: PEPPER, WORKER_ID: id,
      CJ_BASE_URL: mock.url, ALLOW_TEST_CJ_BASE_URL: "1", LOG_LEVEL: "debug", LEASE_SECONDS: "15", HEARTBEAT_MS: "2000", POLL_MS: "100",
      MAINT_MS: "1000", NODE_HEARTBEAT_MS: "1000", CJ_AUTH_RPS: "100", CJ_NODE_RPS: "100", CJ_CONN_RPS: "100", CJ_TIMEOUT_MS: "60000",
      WEBHOOK_BASE_URL: BASE, WEBHOOK_COALESCE_SECONDS: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout!.on("data", (d: Buffer) => { out += d.toString(); });
  proc.stderr!.on("data", (d: Buffer) => { out += d.toString(); });
  children.push(proc);
  return { proc, out: () => out };
}
const exited = (p: ChildProcess) => new Promise<{ signal: NodeJS.Signals | null }>((res) => (p.exitCode !== null || p.signalCode !== null ? res({ signal: p.signalCode }) : p.once("exit", (_c, signal) => res({ signal }))));

beforeAll(async () => { await cleanup(); mock = await startMockCj(0); node = await createNode("wcrash"); });
afterAll(async () => {
  children.forEach((c) => { try { c.kill("SIGKILL"); } catch { /* */ } });
  await rescuer?.stop(); await mock?.close(); await cleanup(); await admin.end({ timeout: 5 });
});

describe("webhook_sync with a real worker process", () => {
  it("kill -9 during subscribe: another worker finishes; the unfinished hold is counted as spent", async () => {
    const victim = spawnWorker("wvictim");
    await waitFor("victim registered", async () => /worker started/.test(victim.out()), 20_000);
    const c = await activeConn("mocksubsnail_");                    // each subscribe call takes 2.5 s
    await jobStatusIs(await enqueueAs(c, { keyWord: "", maxPages: 1, pageSize: 20 }), "succeeded");
    await callAs(c.userId, "catalog_track_set", [c.workspaceId, "cj", "{MOCK-0001,MOCK-0002}", true], ["uuid", "text", "text::text[]", "boolean"]);
    await callAs(c.userId, "connection_set_webhooks", [c.connectionId, true], ["uuid", "boolean"]);

    await waitFor("subscribe in flight", async () => (await connOf(c.connectionId))!.webhook_state === "on" && ((await usageOf(c.workspaceId))?.reserved ?? 0) === 10, 30_000, 50);
    victim.proc.kill("SIGKILL");
    expect((await exited(victim.proc)).signal).toBe("SIGKILL");
    const jobId = (await jobOf(c.connectionId, "webhook_sync"))!.id as string;
    expect((await jobById(jobId)).status).toBe("running");

    const sink = new LogSink();
    rescuer = await startWorker(node, mock.url, sink, { WEBHOOK_BASE_URL: BASE, WEBHOOK_COALESCE_SECONDS: "0" });
    const job = await jobStatusIs(jobId, "succeeded");
    expect(job.claims).toBe(2);
    const rows = await admin<{ subscribed: boolean }[]>`select subscribed from public.catalog_tracked where workspace_id = ${c.workspaceId}`;
    expect(rows.map((r) => r.subscribed)).toEqual([true, true]);
    expect(mock.account(c.cjUser).sets).toHaveLength(1);            // already registered: the rescuer does not register again
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 60, reserved: 10 });     // 50 discovery + 10 rescuer; victim's hold open
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
    await admin`update public.budget_reservations set expires_at = now() - interval '1 second' where workspace_id = ${c.workspaceId} and status = 'held'`;
    await waitFor("hold expired", async () => (await usageOf(c.workspaceId))?.reserved === 0, 15_000, 200);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 70, reserved: 0 });
    expect(victim.out() + sink.text()).not.toContain(c.key);
    await rescuer.stop(); rescuer = undefined;
  });
});
