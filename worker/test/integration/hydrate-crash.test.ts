/**
 * A REAL worker process killed with SIGKILL in the middle of a hydrate run (S5a):
 *   - products already committed stay committed, the run resumes on another worker after the lease expires
 *   - no duplicate variants/inventory rows, exactly one item per product, the killed worker's hold expires and is counted as SPENT
 *   - the budget ledger still balances (sum(delta) = used + reserved)
 */
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import type { Runner } from "../../src/runner.js";
import { PEPPER, activeConn, admin, catalogCount, cleanup, createNode, enqueueAs, hydrateAs, inventoryCount, itemsOf, jobById, jobStatusIs, ledgerBalanced, LogSink, startWorker, usageOf, variantCount, variantsOf, waitFor, type NodeRole } from "./helpers.js";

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
const exited = (p: ChildProcess) => new Promise<{ signal: NodeJS.Signals | null }>((res) => (p.exitCode !== null || p.signalCode !== null ? res({ signal: p.signalCode }) : p.once("exit", (_c, signal) => res({ signal }))));

beforeAll(async () => { await cleanup(); mock = await startMockCj(0); node = await createNode("hcrash"); });
afterAll(async () => {
  children.forEach((c) => { try { c.kill("SIGKILL"); } catch { /* */ } });
  await rescuer?.stop(); await mock?.close(); await cleanup(); await admin.end({ timeout: 5 });
});

const pid = (n: number) => "MOCK-" + String(n).padStart(4, "0");
const nVariants = (n: number) => 2 + (n % 3);

describe("hydrate with a real worker process", () => {
  it("kill -9 mid-run: saved products survive, the run resumes elsewhere, no duplicates, the dead worker's hold counts as spent", async () => {
    const victim = spawnWorker("hvictim");
    await waitFor("victim registered", async () => /worker started/.test(victim.out()), 20_000);
    const c = await activeConn("mockstock_mockdetailsnail_");                    // each product/query call takes 2.5 s
    await jobStatusIs(await enqueueAs(c, { keyWord: "", maxPages: 1, pageSize: 20 }), "succeeded");
    expect(await catalogCount(c.workspaceId)).toBe(20);
    const jobId = await hydrateAs(c, [pid(1), pid(2), pid(3), pid(4)]);

    // after product 1 is committed the victim is inside product 2's call, holding a reservation
    await waitFor("product 1 committed", async () => (await itemsOf(jobId)).some((i) => i.status === "succeeded"), 30_000, 50);
    await waitFor("product 2 reserved", async () => ((await usageOf(c.workspaceId))?.reserved ?? 0) === 10, 10_000, 50);
    victim.proc.kill("SIGKILL");
    expect((await exited(victim.proc)).signal).toBe("SIGKILL");

    expect(await variantCount(c.workspaceId)).toBe(nVariants(1));
    expect((await jobById(jobId)).status).toBe("running");               // lease still valid: nothing is requeued yet

    const sink = new LogSink();
    rescuer = await startWorker(node, mock.url, sink);
    await waitFor("reaped after lease expiry", async () => (await jobById(jobId)).status !== "running" || (await jobById(jobId)).claims === 2, 45_000, 300);
    const job = await jobStatusIs(jobId, "succeeded");
    expect(job.claims).toBe(2);

    const items = await itemsOf(jobId);
    expect(items.map((i) => i.item_key)).toEqual(["pid:MOCK-0001", "pid:MOCK-0002", "pid:MOCK-0003", "pid:MOCK-0004"]);
    expect(items.every((i) => i.status === "succeeded")).toBe(true);
    expect(await variantCount(c.workspaceId)).toBe([1, 2, 3, 4].reduce((a, n) => a + nVariants(n), 0));   // no duplicates
    expect((await variantsOf(c.workspaceId, pid(1))).length).toBe(nVariants(1));
    expect(await inventoryCount(c.workspaceId)).toBe([1, 2, 3, 4].reduce((a, n) => a + nVariants(n) * 2, 0));
    // discovery 50 + product 1 (victim) 10 + products 2-4 (rescuer) 30 = 90 settled; the dead worker's 10-point hold is still open
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 90, reserved: 10 });
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
    // when the hold expires the rescuer's maintenance loop counts it as SPENT (conservative: CJ may have charged us)
    await admin`update public.budget_reservations set expires_at = now() - interval '1 second' where workspace_id = ${c.workspaceId} and status = 'held'`;
    await waitFor("hold expired", async () => (await usageOf(c.workspaceId))?.reserved === 0, 15_000, 200);
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: 100, reserved: 0 });
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
    expect(victim.out()).not.toContain(c.key);
    expect(sink.text()).not.toContain(c.key);
    await rescuer.stop(); rescuer = undefined;
  });
});
