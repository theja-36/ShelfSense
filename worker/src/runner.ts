import { backoffMs } from "./backoff.js";
import type { ClaimedJob, JobKind, QueueDb, FailArgs } from "./db.js";
import { LeaseLostError } from "./db.js";
import type { Log } from "./log.js";
import { systemClock, type Clock } from "./limits/rate-limiter.js";
import { safeError } from "./redact.js";

export type Outcome =
  | { kind: "complete" }
  /** Not finished and nothing wrong: put it back in the queue (no attempt used) so a more urgent job runs first. */
  | { kind: "yield" }
  | ({ kind: "fail" } & FailArgs);
export interface HandlerCtx { job: ClaimedJob; signal: AbortSignal; log: Log }
export type Handler = (ctx: HandlerCtx) => Promise<Outcome>;

export interface RunnerOptions {
  db: QueueDb;
  handlers: Partial<Record<JobKind, Handler>>;
  log: Log;
  workerId: string;
  version: string;
  leaseSeconds: number;
  heartbeatMs: number;
  pollMs: number;
  maintMs: number;
  nodeHeartbeatMs: number;
  refreshScanMs?: number;
  /** Extra node-wide periodic work (scheduled refresh, webhook inbox). */
  periodic?: { name: string; ms: number; run: () => Promise<void> }[];
  clock?: Clock;
}

class ShutdownSignal extends Error { constructor() { super("shutdown"); this.name = "ShutdownSignal"; } }
class CancelSignal extends Error { constructor() { super("job_cancelled"); this.name = "CancelSignal"; } }

/**
 * One runner = one job at a time. Claim loop + 15 s lease heartbeat + fencing + cancellation + graceful shutdown.
 * Run several runners (processes or instances) for parallelism; the database guarantees they never share a job.
 */
export class Runner {
  private readonly clock: Clock;
  private readonly stopCtl = new AbortController();
  private loops: Promise<void>[] = [];
  private current: { job: ClaimedJob; ac: AbortController } | null = null;
  private stopping = false;
  nodeId: string | null = null;
  jobsRun = 0;

  constructor(private readonly o: RunnerOptions) { this.clock = o.clock ?? systemClock; }

  /** Verifies this DB role is a registered node (throws otherwise), then starts the loops. */
  async start(): Promise<void> {
    const hb = await this.o.db.workerHeartbeat(this.o.version);
    this.nodeId = hb.nodeId;
    this.o.log.info({ node: hb.nodeId, nodeStatus: hb.nodeStatus, capacity: hb.capacity, assigned: hb.assigned, worker: this.o.workerId }, "worker started");
    this.loops = [
      this.claimLoop(),
      this.every(this.o.nodeHeartbeatMs, "node heartbeat", async () => { await this.o.db.workerHeartbeat(this.o.version); }),
      this.every(this.o.maintMs, "maintenance", async () => {
        const reaped = await this.o.db.reap();
        const expired = await this.o.db.expireStale();
        const holds = await this.o.db.expireReservations();
        const rechecks = await this.o.db.enqueueDueRecoveries();
        if (reaped || expired || holds || rechecks) this.o.log.warn({ reaped, expired, holds, rechecks }, "maintenance changed state");
      }),
      this.every(this.o.refreshScanMs ?? 300_000, "token refresh scan", async () => {
        const n = await this.o.db.enqueueDueRefreshes();
        if (n) this.o.log.info({ enqueued: n }, "token refresh jobs enqueued");
      }),
      ...(this.o.periodic ?? []).map((t) => this.every(t.ms, t.name, t.run)),
    ];
  }

  /** Graceful: stop claiming, abort the running job, give it back (no attempt burned), close the DB. */
  async stop(timeoutMs = 10_000): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.stopCtl.abort(new ShutdownSignal());
    this.current?.ac.abort(new ShutdownSignal());
    await Promise.race([Promise.allSettled(this.loops), new Promise((r) => setTimeout(r, timeoutMs))]);
    await this.o.db.close().catch(() => {});
    this.o.log.info("worker stopped");
  }

  private async every(ms: number, name: string, fn: () => Promise<void>): Promise<void> {
    let errors = 0;
    await this.sleep(Math.min(ms, 500));
    while (!this.stopping) {
      try { await fn(); errors = 0; }
      catch (err) { errors++; this.o.log.warn({ err: safeError(err), task: name }, "periodic task failed"); }
      await this.sleep(errors ? Math.min(ms, backoffMs(errors, { baseMs: 1000, maxMs: 30_000 })) : ms);
    }
  }

  private async claimLoop(): Promise<void> {
    let errors = 0;
    while (!this.stopping) {
      let job: ClaimedJob | null = null;
      try {
        job = await this.o.db.claim(this.o.workerId, this.o.leaseSeconds);
        errors = 0;
      } catch (err) {
        errors++;
        this.o.log.warn({ err: safeError(err), consecutive: errors }, "claim failed; backing off");
        await this.sleep(backoffMs(errors, { baseMs: 500, maxMs: 30_000 }));
        continue;
      }
      if (!job) { await this.sleep(this.o.pollMs * (0.8 + Math.random() * 0.4)); continue; }
      await this.runJob(job);
    }
  }

  private async runJob(job: ClaimedJob): Promise<void> {
    const log = this.o.log.child({ job: job.jobId, kind: job.kind, connection: job.connectionId, attempt: job.attempts });
    const handler = this.o.handlers[job.kind];
    const ac = new AbortController();
    this.current = { job, ac };
    if (this.stopping) ac.abort(new ShutdownSignal());
    let lost = false;
    let cancelled = false;
    let lastOk = Date.now();
    const hbTimer = setInterval(() => {
      this.o.db.heartbeat(job, this.o.leaseSeconds).then((r) => {
        lastOk = Date.now();
        if (!r.alive) { lost = true; ac.abort(new LeaseLostError()); }
        else if (r.shouldCancel && !cancelled) { cancelled = true; ac.abort(new CancelSignal()); }
      }).catch((err) => {
        log.warn({ err: safeError(err) }, "heartbeat failed");
        // if we cannot prove we still hold the lease for most of its duration, assume it is gone
        if (Date.now() - lastOk > this.o.leaseSeconds * 1000 - this.o.heartbeatMs * 2 && !lost) { lost = true; ac.abort(new LeaseLostError()); }
      });
    }, this.o.heartbeatMs);

    let outcome: Outcome | "discard" | "release";
    try {
      if (!handler) outcome = { kind: "fail", code: "unsupported_kind", message: "This worker cannot run that job type.", retryable: false };
      else {
        log.info("job started");
        outcome = await handler({ job, signal: ac.signal, log });
      }
    } catch (err) {
      if (this.stopping) outcome = "release";
      else if (err instanceof LeaseLostError && err.message === "job_cancelled") outcome = { kind: "fail", code: "cancelled", message: "Superseded.", retryable: false };   // the database told us the job was cancelled / the connection removed: close it now
      else if (lost || err instanceof LeaseLostError) outcome = "discard";
      else if (cancelled || err instanceof CancelSignal) outcome = { kind: "fail", code: "cancelled", message: "Superseded.", retryable: false };
      else {
        log.error({ err: safeError(err) }, "job crashed");
        outcome = { kind: "fail", code: "worker_error", message: "The sync engine hit an internal error.", retryable: true, burnAttempt: true };
      }
    } finally {
      clearInterval(hbTimer);
      this.current = null;
    }

    try {
      if (outcome === "discard") log.warn("lease lost; result discarded");
      else if (outcome === "release") { await this.o.db.release(job, 0); log.info("job released on shutdown"); }
      else if (outcome.kind === "yield") { await this.o.db.release(job, 0); log.info("job gave way to a more urgent one"); }
      else if (outcome.kind === "complete") { const ok = await this.o.db.complete(job); log.info({ applied: ok }, "job completed"); }
      else {
        const { kind: _k, ...args } = outcome;
        const res = await this.o.db.fail(job, args);
        log.info({ result: res, code: args.code, retryable: args.retryable }, "job failed");
      }
      this.jobsRun++;
    } catch (err) {
      // the lease will expire and the reaper will requeue it; nothing else is safe to do
      log.error({ err: safeError(err) }, "could not report job outcome");
    }
  }

  private async sleep(ms: number): Promise<void> {
    try { await this.clock.sleep(ms, this.stopCtl.signal); } catch { /* shutting down */ }
  }
}
