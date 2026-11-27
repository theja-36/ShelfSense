import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import type { Runner } from "../../src/runner.js";
import { admin, bumpNow, cleanup, connect, connOf, createNode, jobIs, jobOf, LogSink, publicTablesContain, type Conn, secretKinds, startWorker, vaultContains, waitFor, type NodeRole } from "./helpers.js";

let mock: MockCj; let node: NodeRole; let runner: Runner; const sink = new LogSink();
const keys: string[] = [];
const statusOf = async (id: string) => (await connOf(id))!.status as string;
const done = (id: string, ...statuses: string[]) => waitFor(`connection ${id.slice(0, 8)} -> ${statuses.join("|")}`, async () => { const s = await statusOf(id); return statuses.includes(s) ? s : null; });

beforeAll(async () => {
  await cleanup();
  mock = await startMockCj(0);
  node = await createNode("a");
  runner = await startWorker(node, mock.url, sink);
});
afterAll(async () => { await runner?.stop(); await mock?.close(); await cleanup(); await admin.end({ timeout: 5 }); });

describe("validate flow against the mock CJ (real Postgres, real worker role)", () => {
  it("valid key: active, tokens + webhook key in Vault, fingerprint, points, no secret anywhere it should not be", async () => {
    const c = await connect("mockok"); keys.push(c.key);
    await done(c.connectionId, "active");
    const job = await jobIs(c.connectionId, "succeeded");
    expect(job).toMatchObject({ attempts: 0, claims: 1 });
    expect(await secretKinds(c.connectionId)).toEqual(["api_key", "tokens", "webhook_key"]);
    const [p] = await admin<{ fp: string | null; node: string | null }[]>`select account_fingerprint as fp, worker_node_id as node from public.connection_private where connection_id = ${c.connectionId}`;
    expect(p!.fp).toMatch(/^[0-9a-f]{64}$/);
    expect(p!.node).not.toBeNull();
    const conn = await connOf(c.connectionId);
    expect(conn).toMatchObject({ status: "active", points_total: 50000, points_remaining: 49000 });
    // the API key is still only in Vault; tokens too
    expect(await vaultContains(c.key)).toBe(1);
    expect(await vaultContains("mocktok-")).toBeGreaterThanOrEqual(1);
    const events = await admin<{ message: string }[]>`select message from public.integration_events where connection_id = ${c.connectionId}`;
    expect(events.length).toBeGreaterThan(0);
    // the mock saw the token via the CJ header, never as a Bearer
    expect(mock.stats().calls.some((x) => x.path.endsWith("/product/getCategory") && x.viaCjHeader && !x.viaBearer)).toBe(true);
  });

  it("invalid key: invalid_credentials, job failed, non-retryable, message is the static safe text", async () => {
    const c = await connect("mockinvalid"); keys.push(c.key);
    await done(c.connectionId, "invalid_credentials");
    expect(await jobIs(c.connectionId, "failed")).toMatchObject({ error_code: "invalid_credentials" });
    expect((await connOf(c.connectionId))!.status_message).toMatch(/rejected|invalid|API key/i);
    expect(await secretKinds(c.connectionId)).toEqual(["api_key"]);
  });

  it("suspended account: suspended status, job failed", async () => {
    const c = await connect("mocksuspended"); keys.push(c.key);
    await done(c.connectionId, "suspended");
    await jobIs(c.connectionId, "failed");
  });

  it("IP-limit: waiting_capacity, deferred without burning attempts, and the IP CJ echoed is stored nowhere", async () => {
    const c = await connect("mockiplimit"); keys.push(c.key);
    await done(c.connectionId, "waiting_capacity");
    const j = await jobIs(c.connectionId, "queued");
    expect(j).toMatchObject({ attempts: 0 });
    expect(Number(j!.deferrals)).toBeGreaterThanOrEqual(1);
    expect(await publicTablesContain(/203\.0\.113\.7/)).toBe(0);
    expect(await vaultContains("203.0.113.7")).toBe(0);
  });

  it("rate limit (code 1600200 twice, then OK): deferred twice, never fails, finishes active with 0 attempts burned", async () => {
    const c = await connect("mockratelimit"); keys.push(c.key);
    for (let i = 0; i < 2; i++) {
      await waitFor("deferral " + (i + 1), async () => Number((await jobOf(c.connectionId))!.deferrals) >= i + 1);
      await bumpNow(c.connectionId);
    }
    await done(c.connectionId, "active");
    expect(await jobIs(c.connectionId, "succeeded")).toMatchObject({ attempts: 0 });
  });

  it("HTTP 429 with pointsInfo: treated as quota (deferred), points mirrored, finishes after the mock recovers", async () => {
    const c = await connect("mock429"); keys.push(c.key);
    await waitFor("first deferral", async () => Number((await jobOf(c.connectionId))!.deferrals) >= 1);
    expect(await connOf(c.connectionId)).toMatchObject({ points_remaining: 0 });
    for (let i = 0; i < 3 && (await statusOf(c.connectionId)) !== "active"; i++) { await bumpNow(c.connectionId); await new Promise((r) => setTimeout(r, 1200)); }
    await done(c.connectionId, "active");
  });

  it("transient 503 twice: retried with backoff (attempts burned), then succeeds", async () => {
    const c = await connect("mockflaky"); keys.push(c.key);
    for (let i = 0; i < 2; i++) {
      await waitFor("retry " + (i + 1), async () => Number((await jobOf(c.connectionId))!.attempts) >= i + 1);
      await bumpNow(c.connectionId);
    }
    await done(c.connectionId, "active");
    expect(Number((await jobIs(c.connectionId, "succeeded"))!.attempts)).toBe(2);
  });

  it("permanent 503: fails after max_attempts, status error, not retried forever", async () => {
    const c = await connect("mock503"); keys.push(c.key);
    const max = Number((await jobOf(c.connectionId))!.max_attempts);
    await waitFor("job failed", async () => { const j = await jobOf(c.connectionId); if (j!.status === "failed") return true; await bumpNow(c.connectionId); return false; }, 60_000);
    expect(await jobOf(c.connectionId)).toMatchObject({ status: "failed", attempts: max });
    expect(await statusOf(c.connectionId)).toBe("error");
  });

  it("malformed 200 (no accessToken): fails safely without storing anything", async () => {
    const c = await connect("mockbadshape"); keys.push(c.key);
    await waitFor("job leaves running", async () => { const j = await jobOf(c.connectionId); return Number(j!.attempts) >= 1 || j!.status === "failed"; });
    expect(await secretKinds(c.connectionId)).toEqual(["api_key"]);
    expect(await statusOf(c.connectionId)).not.toBe("active");
  });

  it("one CJ account cannot back two workspaces: the second gets a generic connection_conflict", async () => {
    const first = await connect("mockok", { cjUser: "CJUserDup4242" }); keys.push(first.key);
    await done(first.connectionId, "active");
    const second = await connect("mockok", { cjUser: "CJUserDup4242" }); keys.push(second.key);
    await done(second.connectionId, "error");
    const j = await jobIs(second.connectionId, "failed");
    expect(j).toMatchObject({ error_code: "connection_conflict" });
    expect(String(j!.error_message)).not.toContain(first.workspaceId);
    expect(String((await connOf(second.connectionId))!.status_message ?? "")).not.toContain(first.workspaceId);
    expect(await statusOf(first.connectionId)).toBe("active");
  });

  it("40 validations on two competing runners: each job ran exactly once, CJ saw each account exactly once", async () => {
    const node2 = await createNode("b");
    const sink2 = new LogSink();
    const r2 = await startWorker(node2, mock.url, sink2);
    mock.reset();
    try {
      const made: Conn[] = [];
      for (let i = 0; i < 40; i++) made.push(await connect("mockok", { cjUser: `CJUserBulk${1000 + i}` }));
      made.forEach((m) => keys.push(m.key));
      await waitFor("all 40 active", async () => {
        const [r] = await admin<{ n: string }[]>`select count(*)::text n from public.connections where id = any(${made.map((m) => m.connectionId)}::uuid[]) and status = 'active'`;
        return Number(r!.n) === 40;
      }, 80_000);
      await waitFor("all 40 jobs closed out", async () => {
        const [r] = await admin<{ n: string }[]>`select count(*)::text n from public.sync_jobs where connection_id = any(${made.map((m) => m.connectionId)}::uuid[]) and kind = 'validate' and status = 'succeeded'`;
        return Number(r!.n) === 40;
      }, 30_000);
      const jobs = await admin<{ claims: number; attempts: number; status: string }[]>`select claims, attempts, status from public.sync_jobs where connection_id = any(${made.map((m) => m.connectionId)}::uuid[]) and kind = 'validate'`;
      expect(jobs).toHaveLength(40);
      expect(jobs.every((j) => j.claims === 1 && j.attempts === 0 && j.status === "succeeded")).toBe(true);
      const perUser = mock.stats().getAccessTokenByUser;
      for (const m of made) expect(perUser[m.cjUser]).toBe(1);
      const byNode = await admin<{ label: string; n: string }[]>`select n.label, count(*)::text n from public.connection_private p join public.worker_nodes n on n.id = p.worker_node_id where p.connection_id = any(${made.map((m) => m.connectionId)}::uuid[]) group by 1`;
      expect(byNode.length).toBe(2);           // both runners really competed
    } finally { await r2.stop(); }
  });

  it("a finished validation leaves exactly one Vault secret of each kind", async () => {
    const c = await connect("mockok"); keys.push(c.key);
    await done(c.connectionId, "active");
    await jobIs(c.connectionId, "succeeded");
    expect(await secretKinds(c.connectionId)).toEqual(["api_key", "tokens", "webhook_key"]);
    const [n] = await admin<{ n: string }[]>`select count(*)::text n from public.connection_secrets where connection_id = ${c.connectionId}`;
    expect(Number(n!.n)).toBe(3);
  });

  it("recovers from dropped database connections (pg_terminate_backend) and keeps working", async () => {
    const before = await connect("mockok"); keys.push(before.key);
    await done(before.connectionId, "active");
    const killed = await admin<{ pid: number }[]>`select pg_terminate_backend(pid) as ok, pid from pg_stat_activity where usename = ${node.role} and application_name = 'arcatic-worker'`;
    expect(killed.length).toBeGreaterThan(0);
    const after = await connect("mockok"); keys.push(after.key);
    await done(after.connectionId, "active");
  });

  it("canary: no API key, access token or refresh token (nor the echoed IP) appears in any worker log line or public table", async () => {
    const logs = sink.text();
    expect(logs.length).toBeGreaterThan(1000);              // the logger really captured the run
    expect(logs).toContain("job completed");
    for (const k of keys) expect(logs.includes(k) || logs.includes(k.split("@api@")[1]!)).toBe(false);
    expect(logs).not.toMatch(/mocktok-|mockref-/);
    expect(logs).not.toContain("203.0.113.7");
    expect(await publicTablesContain(/mocktok-|mockref-|@api@/)).toBe(0);
  });
});
