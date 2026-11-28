import postgres from "postgres";
import type { CatalogRow, Points, ProductDetail } from "./suppliers/contract.js";

export type JobKind = "validate" | "token_refresh" | "discovery" | "hydrate" | "refresh" | "webhook_refresh" | "webhook_sync" | "saved_search" | "ai_copy";
export interface ClaimedJob { jobId: string; claimToken: string; connectionId: string; workspaceId: string; kind: JobKind; params: Record<string, unknown>; attempts: number; leaseUntil: Date }
export type JobRef = Pick<ClaimedJob, "jobId" | "claimToken">;
export interface FailArgs { code: string; message: string; retryable: boolean; retryInSeconds?: number | undefined; burnAttempt?: boolean | undefined }
export type FailResult = "queued" | "failed" | "cancelled" | null;
export interface DiscoveryStart { connStatus: string; donePages: number[]; pointsUsed: number }
export interface Reservation { reservationId: string | null; remaining: number; resetsAt: Date }
export interface HydrateStart { connStatus: string; donePids: string[]; pointsUsed: number }
export interface HydrateCommit { outcome: "hydrated" | "unchanged" | "missing"; variants: number; inventories: number; rejected: number; truncated: number }
export type WebhookState = "off" | "pending" | "on" | "closed" | "disabling";
export interface WebhookSyncState { connStatus: string; state: WebhookState; pathToken: string; toSubscribe: string[]; toUnsubscribe: string[] }
export interface InboxMessage { id: string; connectionId: string; provider: string; sign: string; body: string }
export type CopyBegin = { state: "go"; facts: unknown } | { state: "already_sent" | "gone" };
export interface CopyResult { outcome: string; inputTokens: number; outputTokens: number; model: string; content: object | null; flags: object[] | null }
export interface CommitResult { inserted: number; updated: number; unchanged: number; rejected: number }
export type WorkerStatus = "invalid_credentials" | "token_expired" | "rate_limited" | "suspended" | "waiting_capacity" | "error";

/** The lease is gone (reaped, superseded, cancelled, or the connection was removed). The caller must stop and discard its work. */
export class LeaseLostError extends Error {
  constructor(message = "lease_lost") { super(message); this.name = "LeaseLostError"; }
}

/**
 * Everything the worker may do to the database. One method per SQL function: jobs contain NO ad-hoc SQL, and the
 * worker's DB role has no table grants at all (see supabase/migrations/20261119000003_p3c_queue.sql).
 */
export interface QueueDb {
  workerHeartbeat(version: string): Promise<{ nodeId: string; nodeStatus: string; capacity: number; assigned: number }>;
  claim(workerId: string, leaseSeconds: number): Promise<ClaimedJob | null>;
  heartbeat(job: JobRef, leaseSeconds: number): Promise<{ alive: boolean; shouldCancel: boolean }>;
  complete(job: JobRef): Promise<boolean>;
  fail(job: JobRef, args: FailArgs): Promise<FailResult>;
  release(job: JobRef, delaySeconds: number): Promise<boolean>;
  reap(): Promise<number>;
  expireStale(): Promise<number>;
  enqueueDueRefreshes(): Promise<number>;
  /** Connections left waiting for their supplier with nothing queued get a fresh validation (S7a). */
  enqueueDueRecoveries(): Promise<number>;
  // state, fenced by the lease
  markActive(job: JobRef, accessExpiresAt?: Date, refreshExpiresAt?: Date): Promise<void>;
  /** After a successful free call: waiting_capacity -> active. True when the connection is usable. */
  reopen(job: JobRef): Promise<boolean>;
  setStatus(job: JobRef, status: WorkerStatus, code: string, message: string): Promise<void>;
  recordPoints(job: JobRef, points: Points): Promise<void>;
  setFingerprint(job: JobRef, fingerprint: string): Promise<boolean>;
  storeDerived(job: JobRef, kind: "tokens" | "webhook_key", secret: string): Promise<void>;
  // discovery + budget (S4), all fenced by the lease
  discoveryBegin(job: JobRef): Promise<DiscoveryStart>;
  reserveBudget(job: JobRef, amount: number, ref: string): Promise<Reservation>;
  settleBudget(job: JobRef, reservationId: string, actual: number): Promise<boolean>;
  releaseReservation(job: JobRef, reservationId: string): Promise<boolean>;
  commitPage(job: JobRef, page: number, pagesPlanned: number, points: number, rows: CatalogRow[]): Promise<CommitResult>;
  failPage(job: JobRef, page: number, code: string, message: string, points: number): Promise<"failed" | "dead">;
  hydrateBegin(job: JobRef): Promise<HydrateStart>;
  commitProduct(job: JobRef, pid: string, points: number, detail: ProductDetail): Promise<HydrateCommit>;
  failItem(job: JobRef, pid: string, code: string, message: string, points: number, terminal?: boolean): Promise<"failed" | "dead">;
  expireReservations(): Promise<number>;
  // scheduled work (S5b), node-bound
  enqueueDueProductRefreshes(): Promise<number>;
  enqueueDueWebhookRefreshes(windowSeconds: number): Promise<number>;
  enqueueDueWebhookSyncs(): Promise<number>;
  /** Queues saved searches whose schedule is due, within their share of the daily points (S7b). */
  enqueueDueSavedSearches(): Promise<number>;
  /** True when a scheduled run should hand the connection back to a more urgent job (fenced by the lease). */
  shouldYield(job: JobRef): Promise<boolean>;
  // webhook_sync (S5b), fenced by the lease
  webhookSyncBegin(job: JobRef): Promise<WebhookSyncState>;
  webhookSyncRegistered(job: JobRef): Promise<WebhookState>;
  webhookSyncSubscribed(job: JobRef, attempted: string[], accepted: string[]): Promise<void>;
  webhookSyncUnsubscribed(job: JobRef, pids: string[]): Promise<void>;
  webhookSyncDisabled(job: JobRef): Promise<void>;
  // webhook inbox (S5b), node-bound
  inboxPending(limit: number): Promise<InboxMessage[]>;
  inboxResolve(id: string, ok: boolean, pids: string[], vids: string[]): Promise<number>;
  /** The Anthropic key of the connection this job runs on (lease-fenced; throws "no_secret" if none). */
  readAiKey(job: JobRef): Promise<string>;
  // writing with Claude (S8b), all fenced by the lease
  /** Marks the request as sent and returns the facts to send. Never says "go" twice for one request. */
  aiCopyBegin(job: JobRef): Promise<CopyBegin>;
  /** Anthropic answered with an error (nothing billed): the request may be sent again. */
  aiCopyUnsent(job: JobRef): Promise<boolean>;
  aiCopyNotBilled(job: JobRef, outcome: string): Promise<boolean>;
  /** Records the cost, and the draft if there is one. False when the lease is gone. */
  aiCopyFinish(job: JobRef, result: CopyResult): Promise<boolean>;
  // node-bound (S1)
  readSecret(connectionId: string, kind: "api_key" | "tokens" | "webhook_key"): Promise<string | null>;
  close(): Promise<void>;
}

type Row = Record<string, unknown>;

export function createPgDb(databaseUrl: string): QueueDb {
  const sql = postgres(databaseUrl, {
    max: 4, idle_timeout: 30, connect_timeout: 10, max_lifetime: 60 * 30,
    onnotice: () => {},                                   // notices can echo statement text
    connection: { application_name: "arcatic-worker" },
  });

  // Errors from postgres.js carry the SQL text and bound parameters (secrets!). Only SQLSTATE + a short message leave this file.
  async function run<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); }
    catch (err) {
      const e = err as { code?: string; message?: string };
      if (e?.code === "LEASE") throw new LeaseLostError(e.message === "job_cancelled" ? "job_cancelled" : e.message === "connection_unavailable" ? "connection_unavailable" : "lease_lost");
      const clean = Object.assign(new Error(typeof e?.message === "string" ? e.message.slice(0, 200) : "database error"), { code: e?.code, name: "DbError" });
      throw clean;
    }
  }
  const iso = (d?: Date) => (d ? d.toISOString() : null);

  return {
    async workerHeartbeat(version) {
      const [r] = await run(() => sql<Row[]>`select * from public.worker_heartbeat(${version}::text)`);
      return { nodeId: r!.node_id as string, nodeStatus: r!.node_status as string, capacity: Number(r!.capacity), assigned: Number(r!.assigned) };
    },
    async claim(workerId, leaseSeconds) {
      const rows = await run(() => sql<Row[]>`select * from public.claim_sync_job(${workerId}::text, ${leaseSeconds}::int)`);
      const r = rows[0];
      if (!r) return null;
      return {
        jobId: r.job_id as string, claimToken: r.claim_token as string, connectionId: r.conn_id as string, workspaceId: r.ws_id as string,
        kind: r.job_kind as JobKind, params: (r.job_params ?? {}) as Record<string, unknown>, attempts: Number(r.job_attempts), leaseUntil: r.lease_until as Date,
      };
    },
    async heartbeat(j, leaseSeconds) {
      const [r] = await run(() => sql<Row[]>`select * from public.heartbeat_job(${j.jobId}::uuid, ${j.claimToken}::uuid, ${leaseSeconds}::int)`);
      return { alive: r!.alive === true, shouldCancel: r!.should_cancel === true };
    },
    async complete(j) {
      const [r] = await run(() => sql<Row[]>`select public.complete_job(${j.jobId}::uuid, ${j.claimToken}::uuid) as ok`);
      return r!.ok === true;
    },
    async fail(j, a) {
      const [r] = await run(() => sql<Row[]>`select public.fail_job(${j.jobId}::uuid, ${j.claimToken}::uuid, ${a.code}::text, ${a.message}::text, ${a.retryable}::boolean, ${a.retryInSeconds ?? null}::int, ${a.burnAttempt ?? true}::boolean) as s`);
      return (r!.s as FailResult) ?? null;
    },
    async release(j, delay) {
      const [r] = await run(() => sql<Row[]>`select public.release_job(${j.jobId}::uuid, ${j.claimToken}::uuid, ${delay}::int) as ok`);
      return r!.ok === true;
    },
    async reap() { const [r] = await run(() => sql<Row[]>`select public.reap_expired_leases() as n`); return Number(r!.n); },
    async expireStale() { const [r] = await run(() => sql<Row[]>`select public.expire_stale_verifications() as n`); return Number(r!.n); },
    async enqueueDueRefreshes() { const [r] = await run(() => sql<Row[]>`select public.enqueue_due_token_refreshes() as n`); return Number(r!.n); },
    async enqueueDueRecoveries() { const [r] = await run(() => sql<Row[]>`select public.enqueue_due_recoveries() as n`); return Number(r!.n); },
    async reopen(j) {
      const [r] = await run(() => sql<Row[]>`select public.connection_reopen(${j.jobId}::uuid, ${j.claimToken}::uuid) as ok`);
      return r!.ok === true;
    },
    async markActive(j, access, refresh) {
      await run(() => sql`select public.connection_mark_active(${j.jobId}::uuid, ${j.claimToken}::uuid, ${iso(access)}::timestamptz, ${iso(refresh)}::timestamptz)`);
    },
    async setStatus(j, status, code, message) {
      await run(() => sql`select public.connection_set_status(${j.jobId}::uuid, ${j.claimToken}::uuid, ${status}::text, ${code}::text, ${message}::text)`);
    },
    async recordPoints(j, p) {
      await run(() => sql`select public.connection_record_points(${j.jobId}::uuid, ${j.claimToken}::uuid, ${Math.round(p.total)}::int, ${Math.round(p.remaining)}::int, ${Math.round(p.used)}::int)`);
    },
    async setFingerprint(j, fp) {
      const [r] = await run(() => sql<Row[]>`select public.connection_set_fingerprint(${j.jobId}::uuid, ${j.claimToken}::uuid, ${fp}::text) as ok`);
      return r!.ok === true;
    },
    async storeDerived(j, kind, secret) {
      await run(() => sql`select public.job_store_derived(${j.jobId}::uuid, ${j.claimToken}::uuid, ${kind}::text, ${secret}::text)`);
    },
    async discoveryBegin(j) {
      const [r] = await run(() => sql<Row[]>`select * from public.discovery_begin(${j.jobId}::uuid, ${j.claimToken}::uuid)`);
      return { connStatus: String(r!.conn_status), donePages: ((r!.done_pages as number[] | null) ?? []).map(Number), pointsUsed: Number(r!.points_used) };
    },
    async reserveBudget(j, amount, ref) {
      const [r] = await run(() => sql<Row[]>`select * from public.reserve_budget(${j.jobId}::uuid, ${j.claimToken}::uuid, ${amount}::int, ${ref}::text)`);
      return { reservationId: (r!.reservation_id as string | null) ?? null, remaining: Number(r!.remaining), resetsAt: r!.resets_at as Date };
    },
    async settleBudget(j, id, actual) {
      const [r] = await run(() => sql<Row[]>`select public.settle_budget(${j.jobId}::uuid, ${j.claimToken}::uuid, ${id}::uuid, ${Math.round(actual)}::int) as ok`);
      return r!.ok === true;
    },
    async releaseReservation(j, id) {
      const [r] = await run(() => sql<Row[]>`select public.release_reservation(${j.jobId}::uuid, ${j.claimToken}::uuid, ${id}::uuid) as ok`);
      return r!.ok === true;
    },
    async commitPage(j, page, planned, points, rows) {
      const [r] = await run(() => sql<Row[]>`select * from public.discovery_commit_page(${j.jobId}::uuid, ${j.claimToken}::uuid, ${page}::int, ${planned}::int, ${points}::int, ${JSON.stringify(rows)}::text::jsonb)`);   // text first: postgres.js would double-encode a string bound as jsonb
      return { inserted: Number(r!.inserted), updated: Number(r!.updated), unchanged: Number(r!.unchanged), rejected: Number(r!.rejected) };
    },
    async failPage(j, page, code, message, points) {
      const [r] = await run(() => sql<Row[]>`select public.discovery_fail_page(${j.jobId}::uuid, ${j.claimToken}::uuid, ${page}::int, ${code}::text, ${message}::text, ${points}::int) as s`);
      return r!.s === "dead" ? "dead" : "failed";
    },
    async hydrateBegin(j) {
      const [r] = await run(() => sql<Row[]>`select * from public.hydrate_begin(${j.jobId}::uuid, ${j.claimToken}::uuid)`);
      return { connStatus: String(r!.conn_status), donePids: ((r!.done_pids as string[] | null) ?? []).map(String), pointsUsed: Number(r!.points_used) };
    },
    async commitProduct(j, pid, points, detail) {
      const [r] = await run(() => sql<Row[]>`select * from public.hydrate_commit_product(${j.jobId}::uuid, ${j.claimToken}::uuid, ${pid}::text, ${points}::int, ${JSON.stringify(detail)}::text::jsonb)`);
      return { outcome: r!.outcome as HydrateCommit["outcome"], variants: Number(r!.variants), inventories: Number(r!.inventories), rejected: Number(r!.rejected), truncated: Number(r!.truncated) };
    },
    async failItem(j, pid, code, message, points, terminal = false) {
      const [r] = await run(() => sql<Row[]>`select public.hydrate_fail_item(${j.jobId}::uuid, ${j.claimToken}::uuid, ${pid}::text, ${code}::text, ${message}::text, ${points}::int, ${terminal}::boolean) as s`);
      return r!.s === "dead" ? "dead" : "failed";
    },
    async expireReservations() { const [r] = await run(() => sql<Row[]>`select public.expire_budget_reservations() as n`); return Number(r!.n); },
    async enqueueDueProductRefreshes() { const [r] = await run(() => sql<Row[]>`select public.enqueue_due_refreshes() as n`); return Number(r!.n); },
    async enqueueDueWebhookRefreshes(windowSeconds) { const [r] = await run(() => sql<Row[]>`select public.enqueue_due_webhook_refreshes(${Math.round(windowSeconds)}::int) as n`); return Number(r!.n); },
    async enqueueDueWebhookSyncs() { const [r] = await run(() => sql<Row[]>`select public.enqueue_due_webhook_syncs() as n`); return Number(r!.n); },
    async enqueueDueSavedSearches() { const [r] = await run(() => sql<Row[]>`select public.enqueue_due_saved_searches() as n`); return Number(r!.n); },
    async shouldYield(j) {
      const [r] = await run(() => sql<Row[]>`select public.job_should_yield(${j.jobId}::uuid, ${j.claimToken}::uuid) as ok`);
      return r!.ok === true;
    },
    async webhookSyncBegin(j) {
      const [r] = await run(() => sql<Row[]>`select * from public.webhook_sync_begin(${j.jobId}::uuid, ${j.claimToken}::uuid)`);
      return {
        connStatus: String(r!.conn_status), state: r!.webhook_state as WebhookState, pathToken: String(r!.path_token),
        toSubscribe: ((r!.to_subscribe as string[] | null) ?? []).map(String), toUnsubscribe: ((r!.to_unsubscribe as string[] | null) ?? []).map(String),
      };
    },
    async webhookSyncRegistered(j) {
      const [r] = await run(() => sql<Row[]>`select public.webhook_sync_registered(${j.jobId}::uuid, ${j.claimToken}::uuid) as s`);
      return r!.s as WebhookState;
    },
    // arrays travel as JSON text: no driver-specific array encoding, and arbitrary strings stay data
    async webhookSyncSubscribed(j, attempted, accepted) {
      await run(() => sql`select public.webhook_sync_subscribed(${j.jobId}::uuid, ${j.claimToken}::uuid,
        array(select jsonb_array_elements_text(${JSON.stringify(attempted)}::text::jsonb)), array(select jsonb_array_elements_text(${JSON.stringify(accepted)}::text::jsonb)))`);
    },
    async webhookSyncUnsubscribed(j, pids) {
      await run(() => sql`select public.webhook_sync_unsubscribed(${j.jobId}::uuid, ${j.claimToken}::uuid, array(select jsonb_array_elements_text(${JSON.stringify(pids)}::text::jsonb)))`);
    },
    async webhookSyncDisabled(j) { await run(() => sql`select public.webhook_sync_disabled(${j.jobId}::uuid, ${j.claimToken}::uuid)`); },
    async inboxPending(limit) {
      const rows = await run(() => sql<Row[]>`select * from public.webhook_inbox_pending(${limit}::int)`);
      return rows.map((r) => ({ id: String(r.inbox_id), connectionId: String(r.conn_id), provider: String(r.provider), sign: String(r.signature), body: String(r.raw_body ?? "") }));
    },
    async inboxResolve(id, ok, pids, vids) {
      const [r] = await run(() => sql<Row[]>`select public.webhook_inbox_resolve(${id}::bigint, ${ok}::boolean,
        array(select jsonb_array_elements_text(${JSON.stringify(pids)}::text::jsonb)), array(select jsonb_array_elements_text(${JSON.stringify(vids)}::text::jsonb))) as n`);
      return Number(r!.n);
    },
    async readSecret(connectionId, kind) {
      try {
        const [r] = await run(() => sql<Row[]>`select public.connection_read_secret(${connectionId}::uuid, ${kind}::text) as s`);
        return (r!.s as string | null) ?? null;
      } catch (err) {
        if ((err as { code?: string }).code === "P0002") return null;       // no_secret
        throw err;
      }
    },
    async readAiKey(j) {
      const [r] = await run(() => sql<Row[]>`select public.ai_read_key(${j.jobId}::uuid, ${j.claimToken}::uuid) as k`);
      return r!.k as string;
    },
    async aiCopyBegin(j) {
      const [r] = await run(() => sql<Row[]>`select public.ai_copy_begin(${j.jobId}::uuid, ${j.claimToken}::uuid) as b`);
      return r!.b as CopyBegin;
    },
    async aiCopyUnsent(j) {
      const [r] = await run(() => sql<Row[]>`select public.ai_copy_unsent(${j.jobId}::uuid, ${j.claimToken}::uuid) as ok`);
      return r!.ok === true;
    },
    async aiCopyNotBilled(j, outcome) {
      const [r] = await run(() => sql<Row[]>`select public.ai_copy_not_billed(${j.jobId}::uuid, ${j.claimToken}::uuid, ${outcome}::text) as ok`);
      return r!.ok === true;
    },
    async aiCopyFinish(j, c) {
      const json = (v: object | null) => (v === null ? null : JSON.stringify(v));
      const [r] = await run(() => sql<Row[]>`select public.ai_copy_finish(${j.jobId}::uuid, ${j.claimToken}::uuid, ${c.outcome}::text, ${c.inputTokens}::int, ${c.outputTokens}::int,
        ${c.model}::text, ${json(c.content)}::text::jsonb, ${json(c.flags)}::text::jsonb) as ok`);
      return r!.ok === true;
    },
    async close() { await sql.end({ timeout: 5 }); },
  };
}
