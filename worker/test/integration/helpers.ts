/**
 * Integration-test plumbing. LOCAL STACK ONLY: the admin connection is the local Supabase Postgres (127.0.0.1:54422)
 * and refuses to run against anything else. Every row/role created here is prefixed "it-"/"cj_worker_it" and removed by cleanup().
 */
import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import postgres from "postgres";
import { createWorker } from "../../src/app.js";
import { loadConfig, type Config } from "../../src/config.js";
import { createLogger } from "../../src/log.js";
import type { Runner } from "../../src/runner.js";

export const ADMIN_URL = process.env.IT_ADMIN_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:54422/postgres";
if (!/@(127\.0\.0\.1|localhost):54422\//.test(ADMIN_URL)) throw new Error("integration tests only run against the local Supabase stack (127.0.0.1:54422)");
export const PEPPER = randomBytes(32).toString("hex");

export const admin = postgres(ADMIN_URL, { max: 4, onnotice: () => {} });
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 30_000, everyMs = 150): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await sleep(everyMs);
  }
}

export interface NodeRole { label: string; role: string; url: string }

/** A real LOGIN role in cj_worker + its worker_nodes row (the same shape web/scripts/create-worker-role.sh makes). */
export async function createNode(label: string, capacity = 50): Promise<NodeRole> {
  const role = `cj_worker_it_${label}`;
  const pw = randomBytes(18).toString("base64url");
  await admin.unsafe(`do $$ begin
    if not exists (select 1 from pg_roles where rolname = '${role}') then create role ${role} login password '${pw}' in role sync_worker;
    else alter role ${role} login password '${pw}'; end if; end $$`);
  await admin`delete from public.worker_nodes where label = ${"it-" + label}`;
  await admin`insert into public.worker_nodes (label, db_role, capacity_accounts) values (${"it-" + label}, ${role}, ${capacity})`;
  return { label: "it-" + label, role, url: `postgres://${role}:${pw}@127.0.0.1:54422/postgres` };
}

/** Everything the log writer received, for canary scans. */
export class LogSink extends Writable {
  lines: string[] = [];
  override _write(chunk: Buffer, _enc: string, cb: () => void) { this.lines.push(...chunk.toString().split("\n").filter(Boolean)); cb(); }
  text() { return this.lines.join("\n"); }
}

export function testConfig(node: NodeRole, cjUrl: string, over: Record<string, string> = {}): Config {
  return loadConfig({
    DATABASE_URL: node.url, WORKER_FINGERPRINT_PEPPER: PEPPER, WORKER_ID: node.label, CJ_BASE_URL: cjUrl, ALLOW_TEST_CJ_BASE_URL: "1",
    LOG_LEVEL: "debug", LEASE_SECONDS: "15", HEARTBEAT_MS: "2000", POLL_MS: "100", MAINT_MS: "1000", NODE_HEARTBEAT_MS: "1000",
    CJ_AUTH_RPS: "100", CJ_NODE_RPS: "100", CJ_CONN_RPS: "100", ...over,
  });
}

export async function startWorker(node: NodeRole, cjUrl: string, sink: LogSink, over: Record<string, string> = {}): Promise<Runner> {
  const cfg = testConfig(node, cjUrl, over);
  const { runner } = createWorker(cfg, createLogger("debug", sink));
  await runner.start();
  return runner;
}

export interface Conn { connectionId: string; workspaceId: string; userId: string; key: string; cjUser: string }

/**
 * The browser path: a test user creates a workspace + connection and stores a (fake) API key by calling the same
 * SECURITY DEFINER functions PostgREST would, with that user's JWT claims. Enqueues the validate job exactly as S1/S2a do.
 */
export async function connect(marker: string, opts: { cjUser?: string; keySuffix?: string } = {}): Promise<Conn> {
  const userId = randomUUID();
  const cjUser = opts.cjUser ?? "CJUser" + (10000 + Math.floor(Math.random() * 89999));
  const key = `${cjUser}@api@${marker}${opts.keySuffix ?? randomBytes(8).toString("hex")}`;
  const out = await admin.begin(async (tx) => {
    await tx`insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
             values (${userId}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`it-${userId.slice(0, 8)}@example.com`}, '', now(), now(), now())`;
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`;
    await tx`select set_config('request.jwt.claim.sub', ${userId}, true)`;
    await tx.unsafe("set local role authenticated");
    const [w] = await tx<{ id: string }[]>`select public.create_workspace(${"it-" + userId.slice(0, 8)}) as id`;
    const [c] = await tx<{ id: string }[]>`select public.connection_create(${w!.id}::uuid, 'cj', 'Mock CJ', 1::smallint) as id`;
    await tx`select public.connection_store_secret(${c!.id}::uuid, ${key})`;
    return { workspaceId: w!.id, connectionId: c!.id };
  });
  return { ...out, userId, key, cjUser };
}

/** The same path for an Anthropic key (never a real one: the mock reads a marker out of it). */
export async function connectAi(marker: string, workspace?: Conn): Promise<Conn> {
  const base = workspace ?? await emptyWorkspace();
  const key = `sk-ant-api03-${marker}-ITKEY${randomBytes(10).toString("hex")}`;
  const row = await callAs(base.userId, "connection_connect", [base.workspaceId, "anthropic", "Mock Claude", null, key], ["uuid", "text", "text", "smallint", "text"]);
  return { workspaceId: base.workspaceId, userId: base.userId, connectionId: row!.connection_connect as string, key, cjUser: "" };
}
export async function emptyWorkspace(): Promise<Conn> {
  const userId = randomUUID();
  await admin`insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
              values (${userId}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', ${`it-${userId.slice(0, 8)}@example.com`}, '', now(), now(), now())`;
  const w = await callAs(userId, "create_workspace", ["it-" + userId.slice(0, 8)], ["text"]);
  return { workspaceId: w!.create_workspace as string, userId, connectionId: "", key: "", cjUser: "" };
}

/** Calls a SECURITY DEFINER function exactly as the signed-in user would through PostgREST (their JWT claims, role authenticated). */
export async function callAs(userId: string, fn: string, params: unknown[], casts: string[]): Promise<Record<string, unknown> | undefined> {
  return admin.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`;
    await tx`select set_config('request.jwt.claim.sub', ${userId}, true)`;
    await tx.unsafe("set local role authenticated");
    const rows = await tx.unsafe(`select public.${fn}(${casts.map((c, i) => `$${i + 1}::${c}`).join(", ")})`, params as never[]);
    return rows[0] as Record<string, unknown> | undefined;
  });
}
export const disconnectAs = (c: Conn) => callAs(c.userId, "connection_request_disconnect", [c.connectionId], ["uuid"]);
export const rotateAs = (c: Conn, newKey: string) => callAs(c.userId, "connection_store_secret", [c.connectionId, newKey], ["uuid", "text"]);
export const recheckAs = (c: Conn) => callAs(c.userId, "connection_request_validation", [c.connectionId], ["uuid"]);

// ── discovery (S4) ──
/** A connected, VALIDATED account: waits until the worker has marked the connection active. */
export async function activeConn(marker: string, opts: { cjUser?: string; keySuffix?: string } = {}): Promise<Conn> {
  const c = await connect(marker, opts);
  await waitFor(`connection ${c.connectionId.slice(0, 8)} active`, async () => (await connOf(c.connectionId))!.status === "active");
  return c;
}
export const enqueueAs = async (c: Conn, params: Record<string, unknown>) =>
  (await callAs(c.userId, "enqueue_discovery", [c.connectionId, JSON.stringify(params)], ["uuid", "text::jsonb"]))!.enqueue_discovery as string;
export const cancelAs = (c: Conn, jobId: string) => callAs(c.userId, "cancel_sync_job", [jobId], ["uuid"]);
export const retryAs = async (c: Conn, jobId: string) => (await callAs(c.userId, "request_retry_failed", [jobId], ["uuid"]))!.request_retry_failed as string;
export const jobById = async (id: string) => (await admin<Record<string, unknown>[]>`select * from public.sync_jobs where id = ${id}`)[0]!;
export const jobStatusIs = (id: string, ...statuses: string[]) =>
  waitFor(`job ${id.slice(0, 8)} -> ${statuses.join("|")}`, async () => { const j = await jobById(id); return statuses.includes(j.status as string) ? j : null; }, 60_000, 150);
export const catalogCount = async (workspaceId: string) => Number((await admin<{ n: string }[]>`select count(*)::text n from public.catalog_products where workspace_id = ${workspaceId}`)[0]!.n);
export const itemsOf = (jobId: string) => admin<Record<string, unknown>[]>`select * from public.sync_job_items where job_id = ${jobId} order by item_key`;
export const usageOf = async (workspaceId: string) => (await admin<{ used: number; reserved: number; limit_snapshot: number }[]>`select used, reserved, limit_snapshot from public.budget_usage where workspace_id = ${workspaceId}`)[0];
/** The append-only ledger must always sum to used + reserved. */
export async function ledgerBalanced(workspaceId: string): Promise<boolean> {
  const [r] = await admin<{ ok: boolean }[]>`select coalesce((select sum(delta) from public.budget_ledger where workspace_id = ${workspaceId}), 0) = coalesce((select used + reserved from public.budget_usage where workspace_id = ${workspaceId}), 0) as ok`;
  return r!.ok;
}
export const detailCalls = (mock: { stats(): { calls: { path: string }[] } }) => mock.stats().calls.filter((c) => c.path === "/product/query").length;
export const listCalls = (mock: { stats(): { calls: { path: string }[] } }) => mock.stats().calls.filter((c) => c.path === "/product/listV2").length;

// ── hydrate (S5a) ──
/** enqueue_hydrate as the signed-in user (ids are safe [A-Za-z0-9_-] strings, so a literal array text is fine). */
export const hydrateAs = async (c: Conn, pids: string[]) =>
  (await callAs(c.userId, "enqueue_hydrate", [c.connectionId, "{" + pids.join(",") + "}"], ["uuid", "text::text[]"]))!.enqueue_hydrate as string;
export const selectAs = (c: Conn, pid: string, on = true) => callAs(c.userId, "catalog_selection_set", [c.workspaceId, "cj", pid, on], ["uuid", "text", "text", "boolean"]);
export const productOf = async (ws: string, pid: string) => (await admin<Record<string, unknown>[]>`select * from public.catalog_products where workspace_id = ${ws} and supplier_product_id = ${pid}`)[0];
export const variantsOf = (ws: string, pid: string) => admin<Record<string, unknown>[]>`select * from public.catalog_variants where workspace_id = ${ws} and supplier_product_id = ${pid} order by supplier_variant_id`;
export const inventoryOf = (ws: string, pid: string) => admin<Record<string, unknown>[]>`
  select i.* from public.catalog_inventory i join public.catalog_variants v on v.workspace_id = i.workspace_id and v.supplier_variant_id = i.supplier_variant_id
   where v.workspace_id = ${ws} and v.supplier_product_id = ${pid} order by i.supplier_variant_id, i.country_code`;
export const variantCount = async (ws: string) => Number((await admin<{ n: string }[]>`select count(*)::text n from public.catalog_variants where workspace_id = ${ws}`)[0]!.n);
export const inventoryCount = async (ws: string) => Number((await admin<{ n: string }[]>`select count(*)::text n from public.catalog_inventory where workspace_id = ${ws}`)[0]!.n);

export const jobOf = async (connectionId: string, kind = "validate") =>
  (await admin<Record<string, unknown>[]>`select * from public.sync_jobs where connection_id = ${connectionId} and kind = ${kind} order by created_at desc limit 1`)[0];
/** Waits for the JOB row itself (the connection status is written a moment before the job is closed out). */
export const jobIs = (connectionId: string, status: string, kind = "validate", timeoutMs = 40_000) =>
  waitFor(`job of ${connectionId.slice(0, 8)} -> ${status}`, async () => { const j = await jobOf(connectionId, kind); return j && j.status === status ? j : null; }, timeoutMs, 150);
export const connOf = async (connectionId: string) =>
  (await admin<Record<string, unknown>[]>`select * from public.connections where id = ${connectionId}`)[0];
export const secretKinds = async (connectionId: string) =>
  (await admin<{ kind: string }[]>`select kind from public.connection_secrets where connection_id = ${connectionId} order by kind`).map((r) => r.kind);

/** Makes a deferred/retrying job runnable now (instead of waiting out a real 5-600 s backoff). */
export const bumpNow = (connectionId: string) => admin`update public.sync_jobs set run_after = now() where connection_id = ${connectionId} and status = 'queued'`;

/** Every public table, as text, for canary scans (the S1 leak-check does the same). */
export async function publicTablesContain(needle: RegExp): Promise<number> {
  const tables = await admin<{ tablename: string }[]>`select tablename from pg_tables where schemaname = 'public'`;
  let hits = 0;
  for (const t of tables) {
    const rows = await admin.unsafe(`select x::text as t from public."${t.tablename}" x`);
    hits += rows.filter((r) => needle.test(String(r.t))).length;
  }
  return hits;
}

export async function vaultContains(needle: string): Promise<number> {
  const [r] = await admin<{ n: string }[]>`select count(*)::text as n from vault.decrypted_secrets where decrypted_secret like ${"%" + needle + "%"}`;
  return Number(r!.n);
}

export async function cleanup(): Promise<void> {
  await admin`select pg_terminate_backend(pid) from pg_stat_activity where usename like 'cj_worker_it_%'`.catch(() => {});
  await admin`delete from public.workspaces where name like 'it-%'`;
  await admin`delete from auth.users where email like 'it-%@example.com'`;
  await admin`delete from public.worker_nodes where label like 'it-%'`;
  const roles = await admin<{ rolname: string }[]>`select rolname from pg_roles where rolname like 'cj_worker_it_%'`;
  for (const r of roles) await admin.unsafe(`drop role if exists ${r.rolname}`);
}
