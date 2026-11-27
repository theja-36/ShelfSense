/**
 * Worker-path secret-leak check (extends web/scripts/secret-leak-check.sh, which covers the browser->Postgres path).
 * Pushes CANARY secrets through every place the worker handles them — success, CJ failure, and database errors that make
 * Postgres log the failing statement — then looks for the canaries in container logs, a pg_dump, and every public table.
 * A positive control proves the log scan can see statements. Run:  npm run test:leak
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import { createPgDb } from "../../src/db.js";
import type { Runner } from "../../src/runner.js";
import { admin, cleanup, connect, connOf, createNode, jobOf, LogSink, publicTablesContain, sleep, startWorker, waitFor, type NodeRole } from "./helpers.js";

const run = promisify(execFile);
const PROJECT = process.env.SUPABASE_PROJECT_ID ?? "arcatic-inventory";
const RUN = randomBytes(4).toString("hex");
const CANARY_TOKEN = `WRKTOKEN${RUN}abcdefghijklmnopqrstuvwxyz0123456789`;
const CONTROL = `WRKCONTROL${RUN}`;
let mock: MockCj; let node: NodeRole; let runner: Runner; const sink = new LogSink();

const dockerLogs = async () => {
  const { stdout: names } = await run("docker", ["ps", "--format", "{{.Names}}"]);
  const out: Record<string, string> = {};
  for (const n of names.split("\n").filter((x) => x.endsWith(`_${PROJECT}`))) {
    const r = await run("docker", ["logs", n], { maxBuffer: 256 * 1024 * 1024 });
    out[n] = r.stdout + r.stderr;
  }
  return out;
};

beforeAll(async () => { await cleanup(); mock = await startMockCj(0); node = await createNode("leak"); runner = await startWorker(node, mock.url, sink); });
afterAll(async () => { await runner?.stop(); await mock?.close(); await cleanup(); await admin.end({ timeout: 5 }); });

describe("worker path leaks nothing", () => {
  const apiKeys: string[] = [];

  it("drives secrets through success, CJ failures and database errors", async () => {
    const ok = await connect("WRKOKCANARY"); apiKeys.push(ok.key);
    const bad = await connect("mockinvalid"); apiKeys.push(bad.key);
    const flaky = await connect("mock503"); apiKeys.push(flaky.key);
    await waitFor("ok active", async () => (await connOf(ok.connectionId))!.status === "active", 30_000);
    await waitFor("bad terminal", async () => (await connOf(bad.connectionId))!.status === "invalid_credentials", 30_000);
    await waitFor("flaky retrying", async () => Number((await jobOf(flaky.connectionId))!.attempts) >= 1, 30_000);

    // database-side failures that make Postgres LOG the failing statement while a canary is a bound parameter
    const db = createPgDb(node.url);
    // stop the shared runner FIRST (otherwise it could take the job), then claim by hand and lose the lease
    await runner.stop();
    const c2 = await connect("WRKLEASECANARY"); apiKeys.push(c2.key);
    await admin`update public.sync_jobs set run_after = now() where connection_id = ${c2.connectionId}`;
    const job = await waitFor("manual claim", () => db.claim("leak-manual", 15), 15_000);
    // (1) invalid kind while holding a valid lease -> statement error
    const e1 = await db.storeDerived(job!, "bogus" as "tokens", CANARY_TOKEN).catch((e: Error) => e);
    expect(e1).toBeInstanceOf(Error);
    expect(String((e1 as Error).message)).not.toContain(CANARY_TOKEN);
    expect(JSON.stringify(Object.assign({}, e1))).not.toContain(CANARY_TOKEN);
    // (2) the lease is lost (the reaper requeued it) -> LEASE error from a statement carrying the canary
    await admin`update public.sync_jobs set lease_expires_at = now() - interval '1 minute' where id = ${job!.jobId}`;
    await db.reap();
    const e2 = await db.storeDerived(job!, "tokens", CANARY_TOKEN).catch((e: Error) => e);
    expect(e2).toBeInstanceOf(Error);
    expect(String((e2 as Error).message)).not.toContain(CANARY_TOKEN);
    await db.close();

    // positive control: literal text in a failing statement IS logged by Postgres (so an empty scan is meaningful)
    await admin.unsafe(`select public.connection_store_secret('00000000-0000-0000-0000-000000000000', '${CONTROL} has spaces')`).catch(() => {});
    await sleep(2000);
  });

  it("canaries are absent from container logs, the worker's own log, a dump, and every public table; the control IS visible", async () => {
    const logs = await dockerLogs();
    const needles = [CANARY_TOKEN, "WRKOKCANARY", "WRKLEASECANARY", ...apiKeys, "mocktok-", "mockref-"];
    let control = 0;
    for (const [name, text] of Object.entries(logs)) {
      for (const n of needles) expect(text.includes(n), `${name} contains ${n.slice(0, 14)}…`).toBe(false);
      if (text.includes(CONTROL)) control++;
    }
    expect(control, "positive control must be visible in at least one container log").toBeGreaterThan(0);
    const worker = sink.text();
    expect(worker.length).toBeGreaterThan(500);
    for (const n of needles) expect(worker.includes(n), `worker log contains ${n.slice(0, 14)}…`).toBe(false);

    const dumpArgs = ["exec", `supabase_db_${PROJECT}`, "pg_dump", "-U", "postgres", "-d", "postgres", "--schema=public", "--schema=vault", "--data-only"];
    const dump = (await run("docker", dumpArgs, { maxBuffer: 256 * 1024 * 1024 })).stdout;
    for (const n of needles) expect(dump.includes(n), `dump contains ${n.slice(0, 14)}…`).toBe(false);
    expect(await publicTablesContain(new RegExp(["WRKTOKEN", "WRKOKCANARY", "WRKLEASECANARY", "mocktok-", "mockref-", "@api@"].join("|")))).toBe(0);
    const ev = await admin<{ n: string }[]>`select count(*)::text n from public.integration_events where message ~ 'CANARY|mocktok|mockref|@api@' or meta::text ~ 'CANARY|mocktok|mockref|@api@'`;
    expect(Number(ev[0]!.n)).toBe(0);
  });
});
