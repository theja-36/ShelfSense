/**
 * Process-level resilience with a REAL worker process (node + tsx) talking to the local Postgres and the mock CJ:
 *   - kill -9 mid-validation: the lease expires, another worker's reaper requeues, the job completes once, no duplicate secrets
 *   - SIGTERM mid-validation: the job is released (no attempt burned) and finishes on the next worker
 */
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import type { Runner } from "../../src/runner.js";
import { PEPPER, admin, cleanup, connect, connOf, createNode, jobIs, jobOf, LogSink, secretKinds, sleep, startWorker, waitFor, type NodeRole } from "./helpers.js";

const WORKER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
let mock: MockCj; let node: NodeRole; const children: ChildProcess[] = []; let rescuer: Runner | undefined;

function spawnWorker(id: string): { proc: ChildProcess; out: () => string } {
  let out = "";
  const proc = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: WORKER_DIR,
    env: {
      PATH: process.env.PATH ?? "", NODE_ENV: "test", DATABASE_URL: node.url, WORKER_FINGERPRINT_PEPPER: PEPPER, WORKER_ID: id,
      CJ_BASE_URL: mock.url, ALLOW_TEST_CJ_BASE_URL: "1", LOG_LEVEL: "debug", LEASE_SECONDS: "15", HEARTBEAT_MS: "2000", POLL_MS: "100",
      MAINT_MS: "1000", NODE_HEARTBEAT_MS: "1000", CJ_AUTH_RPS: "100", CJ_NODE_RPS: "100", CJ_CONN_RPS: "100", CJ_TIMEOUT_MS: "60000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout!.on("data", (d: Buffer) => { out += d.toString(); });
  proc.stderr!.on("data", (d: Buffer) => { out += d.toString(); });
  children.push(proc);
  return { proc, out: () => out };
}
const exited = (p: ChildProcess) => new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((res) => (p.exitCode !== null || p.signalCode !== null ? res({ code: p.exitCode, signal: p.signalCode }) : p.once("exit", (code, signal) => res({ code, signal }))));
const isRunning = async (connId: string) => (await jobOf(connId))!.status === "running";

beforeAll(async () => { await cleanup(); mock = await startMockCj(0); node = await createNode("crash"); });
afterAll(async () => {
  children.forEach((c) => { try { c.kill("SIGKILL"); } catch { /* */ } });
  await rescuer?.stop(); mock?.releaseHangs(); await mock?.close(); await cleanup(); await admin.end({ timeout: 5 });
});

describe("real worker process", () => {
  it("kill -9 mid-validation: lease expires, another worker requeues it, the job completes exactly once with no duplicate secrets", async () => {
    const victim = spawnWorker("victim");
    await waitFor("victim registered", async () => /worker started/.test(victim.out()), 20_000);
    const c = await connect("mockhang");
    await waitFor("job running on the victim", () => isRunning(c.connectionId), 20_000);
    const [before] = await admin<{ claims: number; attempts: number; locked_by: string }[]>`select claims, attempts, locked_by from public.sync_jobs where connection_id = ${c.connectionId}`;
    expect(before).toMatchObject({ claims: 1, attempts: 0 });
    expect(before!.locked_by).toContain("victim");

    victim.proc.kill("SIGKILL");
    expect((await exited(victim.proc)).signal).toBe("SIGKILL");
    mock.releaseHangs();                                      // the mock now answers normally for whoever retries

    const sink = new LogSink();
    rescuer = await startWorker(node, mock.url, sink);        // a different process; its maintenance loop runs the reaper
    // nothing is requeued while the dead worker's lease is still valid
    expect((await jobOf(c.connectionId))!.status).toBe("running");
    await waitFor("reaped (lease expiry, 15 s min)", async () => (await jobOf(c.connectionId))!.status !== "running", 40_000, 300);
    await waitFor("completed by the rescuer", async () => (await connOf(c.connectionId))!.status === "active", 40_000, 300);
    expect(await jobIs(c.connectionId, "succeeded")).toMatchObject({ claims: 2, attempts: 1 });
    expect(await secretKinds(c.connectionId)).toEqual(["api_key", "tokens", "webhook_key"]);
    const [n] = await admin<{ n: string }[]>`select count(*)::text n from vault.secrets where name like ${"conn:" + c.connectionId + ":%"}`;
    expect(Number(n!.n)).toBe(3);
    const ev = await admin<{ message: string }[]>`select message from public.integration_events where connection_id = ${c.connectionId}`;
    expect(ev.length).toBeGreaterThan(0);
    expect(victim.out()).not.toContain(c.key);
    await rescuer.stop(); rescuer = undefined;
  });

  it("SIGTERM mid-validation: exits 0, releases the job without burning an attempt, the next worker finishes it", async () => {
    mock.reset();                                             // hangs apply again
    const w = spawnWorker("graceful");
    await waitFor("worker registered", async () => /worker started/.test(w.out()), 20_000);
    const c = await connect("mockhang");
    await waitFor("job running", () => isRunning(c.connectionId), 20_000);
    w.proc.kill("SIGTERM");
    const ex = await exited(w.proc);
    expect(ex.code).toBe(0);
    const j = await jobOf(c.connectionId);
    expect(j).toMatchObject({ status: "queued", attempts: 0, claims: 1 });
    expect(await admin`select 1 from public.sync_jobs where id = ${j!.id as string} and locked_by is null and lease_token is null`).toHaveLength(1);
    expect(w.out()).toContain("job released on shutdown");
    expect(w.out()).not.toContain(c.key);

    mock.releaseHangs();
    const sink = new LogSink();
    rescuer = await startWorker(node, mock.url, sink);
    await waitFor("completed", async () => (await connOf(c.connectionId))!.status === "active", 30_000);
    expect(await jobIs(c.connectionId, "succeeded")).toMatchObject({ claims: 2, attempts: 0 });
    await rescuer.stop(); rescuer = undefined;
  });

  it("refuses to start when its database role is not a registered node", async () => {
    await admin.unsafe(`do $$ begin if not exists (select 1 from pg_roles where rolname='cj_worker_it_orphan') then create role cj_worker_it_orphan login password 'orphan-orphan-orphan-1' in role sync_worker; end if; end $$`);
    const proc = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: WORKER_DIR, env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", DATABASE_URL: "postgres://cj_worker_it_orphan:orphan-orphan-orphan-1@127.0.0.1:54422/postgres", WORKER_FINGERPRINT_PEPPER: PEPPER, CJ_BASE_URL: mock.url }, stdio: ["ignore", "pipe", "pipe"] });
    let out = ""; proc.stdout!.on("data", (d: Buffer) => (out += d)); proc.stderr!.on("data", (d: Buffer) => (out += d));
    children.push(proc);
    const ex = await exited(proc);
    expect(ex.code).toBe(1);
    expect(out).toContain("cannot start");
    expect(out).not.toContain("orphan-orphan");               // the password is never printed
    await sleep(10);
  });
});
