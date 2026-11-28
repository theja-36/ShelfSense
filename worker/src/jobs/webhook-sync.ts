import type { JobRef, QueueDb } from "../db.js";
import { registerSecret } from "../redact.js";
import type { Handler } from "../runner.js";
import type { Access, Points } from "../suppliers/contract.js";
import { ShapeError, SupplierError } from "../suppliers/errors.js";
import { forSupplier, type Suppliers } from "../suppliers/set.js";
import { applySupplierFailure, bindSecrets, ensureUsable } from "./common.js";

const MAX_ROUNDS = 20;

export interface WebhookSyncDeps {
  db: QueueDb;
  suppliers: Suppliers;
  /** Public base address of the web app; undefined = not configured. */
  webhookBaseUrl: string | undefined;
}

const fail = (code: string, message: string, retryable = false) => ({ kind: "fail" as const, code, message, retryable });
const refusalCode = (err: unknown) => (err instanceof SupplierError ? err.code : undefined);

/**
 * webhook_sync: makes the supplier match what the database says.
 *   pending    -> register the callback -> on
 *   on         -> unsubscribe untracked products, subscribe new / ageing ones
 *   disabling  -> cancel the callback, unsubscribe everything -> off
 * The state is re-read between steps, so a change made by the user while the job runs is honoured.
 */
export function makeWebhookSync(deps: WebhookSyncDeps): Handler {
  return forSupplier(deps.suppliers, async (supplier, { job, signal, log }) => {
    const { db, webhookBaseUrl } = deps;
    if (!supplier.alerts) return fail("alerts_unsupported", `${supplier.name} does not offer change alerts.`);
    const alerts = supplier.alerts;
    try {
      let s = await db.webhookSyncBegin(job);
      if (!(await ensureUsable({ db, supplier }, job, s.connStatus, signal))) return fail("connection_not_active", "This connection is not active. Check it and try again.");
      if (s.state === "off" || s.state === "closed") return { kind: "complete" };
      if (!webhookBaseUrl) return fail("webhook_url_missing", `No public web address is configured for ${supplier.name} alerts on the sync engine.`);

      const secrets = bindSecrets(db, job);
      let access: Access = await supplier.access(job.connectionId, secrets, signal);
      if (access.points) await db.recordPoints(job, access.points);
      let refreshed = false;
      /** Runs one supplier call; a revoked access token is renewed once before the API key is blamed. */
      const withToken = async <T>(fn: (token: string) => Promise<T>): Promise<T> => {
        try { return await fn(access.accessToken); }
        catch (err) {
          if (!(err instanceof SupplierError) || err.action !== "invalid_credentials" || refreshed) throw err;
          refreshed = true;
          access = await supplier.access(job.connectionId, secrets, signal, { force: true });
          return fn(access.accessToken);
        }
      };

      /** reserve -> call -> settle. Returns null when today's budget cannot pay for the call. */
      const paid = async <T extends { points?: Points | undefined }>(ref: string, fn: (token: string) => Promise<T>): Promise<{ value: T } | { refused: unknown } | null> => {
        const res = await db.reserveBudget(job, alerts.callPoints, ref);
        if (!res.reservationId) return null;
        let held: string | null = res.reservationId;
        try {
          let value: T;
          try { value = await withToken(fn); }
          catch (err) {
            if (err instanceof ShapeError) { await db.settleBudget(job, held, alerts.callPoints); held = null; }
            if (alerts.isSubscriptionRefusal(err)) return { refused: err };           // rejected, not charged: released below
            throw err;
          }
          await db.settleBudget(job, held, alerts.callPoints); held = null;
          if (value.points) await db.recordPoints(job, value.points);
          return { value };
        } finally {
          if (held) await db.releaseReservation(job, held).catch(() => { /* an unreleased hold expires and counts as spent */ });
        }
      };

      const budgetStop = () => fail("budget_exceeded", `Today’s ${supplier.name} points limit for this workspace has been reached. Alert changes continue after 00:00 UTC.`);
      let cancelled = false;
      for (let round = 0; round < MAX_ROUNDS; round++) {
        signal.throwIfAborted();
        if (round > 0) s = await db.webhookSyncBegin(job);
        registerSecret(s.pathToken);
        const url = webhookBaseUrl + alerts.callbackPath(job.connectionId, s.pathToken);

        if (s.state === "pending") {
          const r = await withToken((t) => alerts.register(job.connectionId, t, url, signal));
          if (r.points) await db.recordPoints(job, r.points);
          await db.webhookSyncRegistered(job);
          log.info(`${supplier.name} alerts registered`);
        } else if (s.state === "disabling") {
          if (!cancelled) {
            const r = await withToken((t) => alerts.cancel(job.connectionId, t, url, signal));
            if (r.points) await db.recordPoints(job, r.points);
            cancelled = true;
            log.info(`${supplier.name} alerts cancelled`);
          }
          if (s.toUnsubscribe.length === 0) { await db.webhookSyncDisabled(job); return { kind: "complete" }; }
          if (!(await unsubscribe(s.toUnsubscribe))) return budgetStop();
        } else if (s.state === "on") {
          if (s.toUnsubscribe.length) {
            if (!(await unsubscribe(s.toUnsubscribe))) return budgetStop();
          } else if (s.toSubscribe.length) {
            const r = await paid("subscribe", (t) => alerts.subscribe(job.connectionId, t, s.toSubscribe, signal));
            if (!r) return budgetStop();
            const accepted = "value" in r ? r.value.accepted : [];
            await db.webhookSyncSubscribed(job, s.toSubscribe, accepted);
            log.info({ asked: s.toSubscribe.length, accepted: accepted.length, ...("refused" in r ? { code: refusalCode(r.refused) } : {}) }, "products subscribed");
          } else return { kind: "complete" };
        } else return { kind: "complete" };
      }
      return { kind: "complete" };                                    // anything left is picked up by the next scan

      /** false = no budget. A refusal means there is nothing (left) to unsubscribe: recording it avoids retrying for ever. */
      async function unsubscribe(pids: string[]): Promise<boolean> {
        const r = await paid("unsubscribe", (t) => alerts.unsubscribe(job.connectionId, t, pids, signal));
        if (!r) return false;
        if ("refused" in r) log.warn({ code: refusalCode(r.refused), count: pids.length }, `${supplier.name} refused to unsubscribe; treating as already gone`);
        await db.webhookSyncUnsubscribed(job, pids);
        return true;
      }
    } catch (err) {
      if (alerts.isRegistrationRefusal(err)) return fail("supplier_rejected_webhook", `${supplier.name} did not accept the alert address.`);
      if (err instanceof ShapeError) return fail("supplier_unreadable", supplier.messages.our_bug, true);
      if (err instanceof SupplierError && err.action === "our_bug") return fail("supplier_rejected", `${supplier.name} rejected this request. Try again later.`);
      return applySupplierFailure(supplier, db, job as JobRef, err);
    }
  });
}
