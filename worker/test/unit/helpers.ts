import { Writable } from "node:stream";
import type { Clock } from "../../src/limits/rate-limiter.js";
import { createLogger } from "../../src/log.js";

/** Deterministic clock: sleep() advances virtual time instead of waiting. */
export class FakeClock implements Clock {
  t = 1_000_000;
  sleeps: number[] = [];
  now() { return this.t; }
  async sleep(ms: number, signal?: AbortSignal) {
    if (signal?.aborted) throw signal.reason;
    this.sleeps.push(ms);
    this.t += ms;
  }
}

/** Logger writing into a string buffer so tests can assert on EXACTLY what would be printed. */
export function captureLogger(level = "debug") {
  let out = "";
  const stream = new Writable({ write(chunk, _enc, cb) { out += chunk.toString(); cb(); } });
  return { log: createLogger(level, stream), text: () => out };
}

import type { ClaimedJob, CommitResult, DiscoveryStart, FailArgs, FailResult, HydrateCommit, HydrateStart, InboxMessage, JobRef, QueueDb, Reservation, WebhookState, WebhookSyncState, WorkerStatus, CopyBegin, CopyResult } from "../../src/db.js";
import { cjSupplier } from "../../src/cj/adapter.js";
import type { CjClient } from "../../src/cj/client.js";
import type { TokenManager } from "../../src/cj/token-manager.js";
import type { CatalogRow, Points, ProductDetail } from "../../src/suppliers/contract.js";
import { supplierSet } from "../../src/suppliers/set.js";

/** The engine's supplier set with only CJ in it, built from a test's own client. */
export const cjOnly = (cj: CjClient, tokens?: TokenManager) => supplierSet([cjSupplier(cj, tokens)]);

export const JOB: ClaimedJob = { jobId: "00000000-0000-0000-0000-0000000000a1", claimToken: "00000000-0000-0000-0000-0000000000b1", connectionId: "00000000-0000-0000-0000-0000000000c1", workspaceId: "00000000-0000-0000-0000-0000000000d1", kind: "validate", params: { _provider: "cj" }, attempts: 0, leaseUntil: new Date() };

/** In-memory QueueDb that records every call (never any secret leaves it except through readSecret). */
export class FakeDb implements QueueDb {
  calls: { fn: string; args: unknown[] }[] = [];
  queue: ClaimedJob[] = [];
  secrets: Record<string, string | null> = { api_key: null, tokens: null, webhook_key: null };
  claimErrors = 0;
  hb: () => Promise<{ alive: boolean; shouldCancel: boolean }> = async () => ({ alive: true, shouldCancel: false });
  fingerprintOk = true;
  private rec<T>(fn: string, args: unknown[], v: T): T { this.calls.push({ fn, args }); return v; }
  of(fn: string) { return this.calls.filter((c) => c.fn === fn); }
  async workerHeartbeat(v: string) { return this.rec("workerHeartbeat", [v], { nodeId: "node-1", nodeStatus: "online", capacity: 3, assigned: 0 }); }
  async claim(w: string, l: number) { if (this.claimErrors > 0) { this.claimErrors--; throw Object.assign(new Error("connection terminated"), { code: "08006" }); } return this.rec("claim", [w, l], this.queue.shift() ?? null); }
  async heartbeat(j: JobRef, l: number) { this.calls.push({ fn: "heartbeat", args: [j, l] }); return this.hb(); }
  async complete(j: JobRef) { return this.rec("complete", [j], true); }
  async fail(j: JobRef, a: FailArgs): Promise<FailResult> { return this.rec("fail", [j, a], a.retryable ? "queued" : "failed"); }
  async release(j: JobRef, d: number) { return this.rec("release", [j, d], true); }
  async reap() { return this.rec("reap", [], 0); }
  async expireStale() { return this.rec("expireStale", [], 0); }
  async enqueueDueRefreshes() { return this.rec("enqueueDueRefreshes", [], 0); }
  async enqueueDueRecoveries() { return this.rec("enqueueDueRecoveries", [], 0); }
  reopenOk = true;
  async reopen(j: JobRef) { return this.rec("reopen", [j], this.reopenOk); }
  async markActive(j: JobRef, a?: Date, r?: Date) { this.calls.push({ fn: "markActive", args: [j, a, r] }); }
  async setStatus(j: JobRef, s: WorkerStatus, c: string, m: string) { this.calls.push({ fn: "setStatus", args: [j, s, c, m] }); }
  async recordPoints(j: JobRef, p: Points) { this.calls.push({ fn: "recordPoints", args: [j, p] }); }
  async setFingerprint(j: JobRef, fp: string) { return this.rec("setFingerprint", [j, fp], this.fingerprintOk); }
  async storeDerived(j: JobRef, k: "tokens" | "webhook_key", s: string) { this.calls.push({ fn: "storeDerived", args: [j, k, s] }); if (k === "tokens") this.secrets.tokens = s; }
  // discovery + budget
  begin: DiscoveryStart = { connStatus: "active", donePages: [], pointsUsed: 0 };
  budgetLeft = 100000;
  failPageResults: ("failed" | "dead")[] = [];
  private nextRes = 1;
  async discoveryBegin(j: JobRef) { return this.rec("discoveryBegin", [j], this.begin); }
  async reserveBudget(j: JobRef, amount: number, ref: string): Promise<Reservation> {
    const ok = this.budgetLeft >= amount; if (ok) this.budgetLeft -= amount;
    return this.rec("reserveBudget", [j, amount, ref], { reservationId: ok ? `res-${this.nextRes++}` : null, remaining: this.budgetLeft, resetsAt: new Date() });
  }
  async settleBudget(j: JobRef, id: string, actual: number) { return this.rec("settleBudget", [j, id, actual], true); }
  async releaseReservation(j: JobRef, id: string) { return this.rec("releaseReservation", [j, id], true); }
  async commitPage(j: JobRef, page: number, planned: number, points: number, rows: CatalogRow[]): Promise<CommitResult> {
    return this.rec("commitPage", [j, page, planned, points, rows], { inserted: rows.length, updated: 0, unchanged: 0, rejected: 0 });
  }
  async failPage(j: JobRef, page: number, code: string, message: string, points: number): Promise<"failed" | "dead"> {
    return this.rec("failPage", [j, page, code, message, points], this.failPageResults.shift() ?? "failed");
  }
  // hydrate
  hbegin: HydrateStart = { connStatus: "active", donePids: [], pointsUsed: 0 };
  failItemResults: ("failed" | "dead")[] = [];
  commitOutcome: HydrateCommit = { outcome: "hydrated", variants: 2, inventories: 4, rejected: 0, truncated: 0 };
  async hydrateBegin(j: JobRef) { return this.rec("hydrateBegin", [j], this.hbegin); }
  async commitProduct(j: JobRef, pid: string, points: number, detail: ProductDetail): Promise<HydrateCommit> { return this.rec("commitProduct", [j, pid, points, detail], this.commitOutcome); }
  async failItem(j: JobRef, pid: string, code: string, message: string, points: number, terminal = false): Promise<"failed" | "dead"> {
    return this.rec("failItem", [j, pid, code, message, points, terminal], terminal ? "dead" : (this.failItemResults.shift() ?? "failed"));
  }
  async expireReservations() { return this.rec("expireReservations", [], 0); }
  async enqueueDueProductRefreshes() { return this.rec("enqueueDueProductRefreshes", [], 0); }
  async enqueueDueWebhookRefreshes(w: number) { return this.rec("enqueueDueWebhookRefreshes", [w], 0); }
  async enqueueDueWebhookSyncs() { return this.rec("enqueueDueWebhookSyncs", [], 0); }
  async enqueueDueSavedSearches() { return this.rec("enqueueDueSavedSearches", [], 0); }
  /** answers for successive "should this scheduled run give way?" checks (default: no) */
  yields: boolean[] = [];
  async shouldYield(j: JobRef) { return this.rec("shouldYield", [j], this.yields.shift() ?? false); }
  // webhook_sync: a tiny stand-in for the SQL state machine
  wh: WebhookSyncState = { connStatus: "active", state: "pending", pathToken: "ab".repeat(18), toSubscribe: [], toUnsubscribe: [] };
  async webhookSyncBegin(j: JobRef) { return this.rec("webhookSyncBegin", [j], { ...this.wh, toSubscribe: [...this.wh.toSubscribe], toUnsubscribe: [...this.wh.toUnsubscribe] }); }
  async webhookSyncRegistered(j: JobRef): Promise<WebhookState> { if (this.wh.state === "pending") this.wh.state = "on"; return this.rec("webhookSyncRegistered", [j], this.wh.state); }
  async webhookSyncSubscribed(j: JobRef, attempted: string[], accepted: string[]) { this.wh.toSubscribe = this.wh.toSubscribe.filter((p) => !attempted.includes(p)); this.calls.push({ fn: "webhookSyncSubscribed", args: [j, attempted, accepted] }); }
  async webhookSyncUnsubscribed(j: JobRef, pids: string[]) { this.wh.toUnsubscribe = this.wh.toUnsubscribe.filter((p) => !pids.includes(p)); this.calls.push({ fn: "webhookSyncUnsubscribed", args: [j, pids] }); }
  async webhookSyncDisabled(j: JobRef) { this.wh.state = "off"; this.calls.push({ fn: "webhookSyncDisabled", args: [j] }); }
  inbox: InboxMessage[] = [];
  async inboxPending(limit: number) { return this.rec("inboxPending", [limit], this.inbox.slice(0, limit)); }
  async inboxResolve(id: string, ok: boolean, pids: string[], vids: string[]) { this.inbox = this.inbox.filter((m) => m.id !== id); return this.rec("inboxResolve", [id, ok, pids, vids], ok ? pids.length + vids.length : 0); }
  aiKey: string | null = null;
  async readAiKey(j: JobRef) { this.calls.push({ fn: "readAiKey", args: [j] }); if (!this.aiKey) throw new Error("no_secret"); return this.aiKey; }
  copyBegin: CopyBegin = { state: "go", facts: { title: "Folding Desk Lamp", category: "Home > Lamps", options: ["Black", "White"], weightGrams: 320, sizeCm: [12.5, 8, 4] } };
  async aiCopyBegin(j: JobRef) { return this.rec("aiCopyBegin", [j], this.copyBegin); }
  async aiCopyUnsent(j: JobRef) { return this.rec("aiCopyUnsent", [j], true); }
  async aiCopyNotBilled(j: JobRef, outcome: string) { return this.rec("aiCopyNotBilled", [j, outcome], true); }
  async aiCopyFinish(j: JobRef, result: CopyResult) { return this.rec("aiCopyFinish", [j, result], true); }
  async readSecret(_c: string, k: "api_key" | "tokens" | "webhook_key") { this.calls.push({ fn: "readSecret", args: [k] }); return this.secrets[k] ?? null; }
  async close() { this.calls.push({ fn: "close", args: [] }); }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error("timed out waiting for condition"); await sleep(5); }
}
