import { CjError } from "../cj/errors.js";
import type { CjClient } from "../cj/client.js";
import { ShapeError, type Points } from "../cj/schemas.js";
import { TokenManager, type Ensured } from "../cj/token-manager.js";
import type { JobRef, QueueDb } from "../db.js";
import { registerSecret } from "../redact.js";
import type { Handler } from "../runner.js";
import { applyCjFailure, bindSecrets, ensureUsable } from "./common.js";

/** subscribe / unsubscribe cost this per call of up to 100 products (webhook/set is free). */
export const SUBSCRIPTION_CALL_POINTS = 10;
const MAX_ROUNDS = 20;

export interface WebhookSyncDeps {
  db: QueueDb;
  cj: CjClient;
  tokens: TokenManager;
  /** Public base address of the web app; undefined = not configured. */
  webhookBaseUrl: string | undefined;
}

export const callbackUrl = (base: string, connectionId: string, pathToken: string) => `${base}/api/webhooks/cj/${connectionId}/${pathToken}`;

const fail = (code: string, message: string, retryable = false) => ({ kind: "fail" as const, code, message, retryable });
/** CJ's own refusal of a subscription change (limits, unknown product, ...): codes 16060xx. */
const isSubscriptionRefusal = (e: unknown): e is CjError => e instanceof CjError && /^16060\d\d$/.test(e.code ?? "");
/** CJ's refusal of the webhook registration itself (bad callback address, ...): codes 16070xx. */
const isRegistrationRefusal = (e: unknown): e is CjError => e instanceof CjError && /^16070\d\d$/.test(e.code ?? "");

/**
 * webhook_sync: makes CJ match what the database says.
 *   pending    -> register the callback (product + stock topics) -> on
 *   on         -> unsubscribe untracked products, subscribe new / ageing ones
 *   disabling  -> cancel the callback, unsubscribe everything -> off
 * The state is re-read between steps, so a change made by the user while the job runs is honoured.
 */
export function makeWebhookSync(deps: WebhookSyncDeps): Handler {
  return async ({ job, signal, log }) => {
    const { db, cj, tokens, webhookBaseUrl } = deps;
    try {
      let s = await db.webhookSyncBegin(job);
      if (!(await ensureUsable({ db, cj, tokens }, job, s.connStatus, signal))) return fail("connection_not_active", "This connection is not active. Check it and try again.");
      if (s.state === "off" || s.state === "closed") return { kind: "complete" };
      if (!webhookBaseUrl) return fail("webhook_url_missing", "No public web address is configured for CJ alerts on the sync engine.");

      const secrets = bindSecrets(db, job);
      let access: Ensured = await tokens.ensure(job.connectionId, secrets, signal);
      if (access.points) await db.recordPoints(job, access.points);
      let refreshed = false;
      /** Runs one CJ call; a revoked access token is renewed once before the API key is blamed. */
      const withToken = async <T>(fn: (token: string) => Promise<T>): Promise<T> => {
        try { return await fn(access.accessToken); }
        catch (err) {
          if (!(err instanceof CjError) || err.action !== "invalid_credentials" || refreshed) throw err;
          refreshed = true;
          access = await tokens.ensure(job.connectionId, secrets, signal, { force: true });
          return fn(access.accessToken);
        }
      };

      /** reserve -> call -> settle. Returns null when today's budget cannot pay for the call. */
      const paid = async <T extends { points?: Points | undefined }>(ref: string, fn: (token: string) => Promise<T>): Promise<{ value: T } | { refused: CjError } | null> => {
        const res = await db.reserveBudget(job, SUBSCRIPTION_CALL_POINTS, ref);
        if (!res.reservationId) return null;
        let held: string | null = res.reservationId;
        try {
          let value: T;
          try { value = await withToken(fn); }
          catch (err) {
            if (err instanceof ShapeError) { await db.settleBudget(job, held, SUBSCRIPTION_CALL_POINTS); held = null; }
            if (isSubscriptionRefusal(err)) return { refused: err };           // rejected, not charged: released below
            throw err;
          }
          await db.settleBudget(job, held, SUBSCRIPTION_CALL_POINTS); held = null;
          if (value.points) await db.recordPoints(job, value.points);
          return { value };
        } finally {
          if (held) await db.releaseReservation(job, held).catch(() => { /* an unreleased hold expires and counts as spent */ });
        }
      };

      const budgetStop = () => fail("budget_exceeded", "Today’s CJ points limit for this workspace has been reached. Alert changes continue after 00:00 UTC.");
      let cancelled = false;
      for (let round = 0; round < MAX_ROUNDS; round++) {
        signal.throwIfAborted();
        if (round > 0) s = await db.webhookSyncBegin(job);
        registerSecret(s.pathToken);
        const url = callbackUrl(webhookBaseUrl, job.connectionId, s.pathToken);

        if (s.state === "pending") {
          const r = await withToken((t) => cj.setWebhook(job.connectionId, t, "ENABLE", url, signal));
          if (r.points) await db.recordPoints(job, r.points);
          await db.webhookSyncRegistered(job);
          log.info("CJ alerts registered");
        } else if (s.state === "disabling") {
          if (!cancelled) {
            const r = await withToken((t) => cj.setWebhook(job.connectionId, t, "CANCEL", url, signal));
            if (r.points) await db.recordPoints(job, r.points);
            cancelled = true;
            log.info("CJ alerts cancelled");
          }
          if (s.toUnsubscribe.length === 0) { await db.webhookSyncDisabled(job); return { kind: "complete" }; }
          if (!(await unsubscribe(s.toUnsubscribe))) return budgetStop();
        } else if (s.state === "on") {
          if (s.toUnsubscribe.length) {
            if (!(await unsubscribe(s.toUnsubscribe))) return budgetStop();
          } else if (s.toSubscribe.length) {
            const r = await paid("subscribe", (t) => cj.subscribeProducts(job.connectionId, t, s.toSubscribe, signal));
            if (!r) return budgetStop();
            const accepted = "value" in r ? r.value.accepted : [];
            await db.webhookSyncSubscribed(job, s.toSubscribe, accepted);
            log.info({ asked: s.toSubscribe.length, accepted: accepted.length, ...("refused" in r ? { code: r.refused.code } : {}) }, "products subscribed");
          } else return { kind: "complete" };
        } else return { kind: "complete" };
      }
      return { kind: "complete" };                                    // anything left is picked up by the next scan

      /** false = no budget. A refusal means there is nothing (left) to unsubscribe: recording it avoids retrying for ever. */
      async function unsubscribe(pids: string[]): Promise<boolean> {
        const r = await paid("unsubscribe", (t) => cj.unsubscribeProducts(job.connectionId, t, pids, signal));
        if (!r) return false;
        if ("refused" in r) log.warn({ code: r.refused.code, count: pids.length }, "CJ refused to unsubscribe; treating as already gone");
        await db.webhookSyncUnsubscribed(job, pids);
        return true;
      }
    } catch (err) {
      if (isRegistrationRefusal(err)) return fail("cj_rejected_webhook", "CJ did not accept the alert address.");
      if (err instanceof ShapeError) return fail("cj_unreadable", "CJ returned an unexpected response.", true);
      if (err instanceof CjError && err.action === "our_bug") return fail("cj_rejected", "CJ rejected this request. Try again later.");
      return applyCjFailure(db, job as JobRef, err);
    }
  };
}
