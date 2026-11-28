import { createHmac } from "node:crypto";
import type { JobRef, QueueDb } from "../db.js";
import { registerSecret } from "../redact.js";
import type { Outcome } from "../runner.js";
import type { SecretAccess, SupplierAdapter } from "../suppliers/contract.js";
import { SupplierError, defaultWaitSeconds } from "../suppliers/errors.js";

export function bindSecrets(db: QueueDb, job: JobRef & { connectionId: string }): SecretAccess {
  return {
    // the user's key is masked in logs from the moment it is read, whatever the adapter does with it
    read: async (kind) => {
      const value = await db.readSecret(job.connectionId, kind);
      if (kind === "api_key") registerSecret(value);
      return value;
    },
    storeTokens: (json) => db.storeDerived(job, "tokens", json),
    storeWebhookKey: (key) => db.storeDerived(job, "webhook_key", key),
  };
}

/**
 * A run claimed while the connection is "waiting_capacity" (the supplier's address limit) must not just fail: that left the
 * connection stuck until someone pressed "check again". Prove access with a free call, then reopen it. A refusal throws
 * the SupplierError, which defers the run as before. False: the connection is not usable.
 */
export async function ensureUsable(deps: { db: QueueDb; supplier: SupplierAdapter }, job: JobRef & { connectionId: string }, connStatus: string, signal: AbortSignal): Promise<boolean> {
  if (connStatus === "active") return true;
  if (connStatus !== "waiting_capacity") return false;
  const { db, supplier } = deps;
  const secrets = bindSecrets(db, job);
  const probe = async (force: boolean) => {
    const access = await supplier.access(job.connectionId, secrets, signal, { force });
    return supplier.probe(job.connectionId, access.accessToken, signal);
  };
  let res;
  try { res = await probe(false); }
  catch (err) {
    if (!(err instanceof SupplierError) || err.action !== "invalid_credentials") throw err;
    res = await probe(true);                    // the cached access token may have been revoked: renew it once
  }
  if (res.points) await db.recordPoints(job, res.points);
  return db.reopen(job);
}

/** HMAC-SHA256(accountRef, pepper): lets us enforce one-supplier-account-one-workspace without storing the account id. */
export function fingerprint(accountRef: string, pepper: string): string {
  return createHmac("sha256", pepper).update(accountRef).digest("hex");
}

/**
 * Turns a supplier failure into (a) the right connection status, written through the fenced SQL function, and
 * (b) the queue outcome. Messages stored in the database are the adapter's static text — never the supplier's own message.
 * Other errors are rethrown (the runner treats them as a crash of this attempt).
 */
export async function applySupplierFailure(supplier: SupplierAdapter, db: QueueDb, job: JobRef, err: unknown): Promise<Outcome> {
  if (err instanceof Error && err.message === "no_secret") {
    const message = "No stored key was found. Enter your API key again.";
    await db.setStatus(job, "error", "no_secret", message);
    return { kind: "fail", code: "no_secret", message, retryable: false };
  }
  if (!(err instanceof SupplierError)) throw err;
  const code = err.code ?? err.action;
  const message = supplier.messages[err.action];
  // a supplier may report the remaining points even on a quota failure; mirroring them shows "0 left" instead of a stale number
  if (err.info.points) await db.recordPoints(job, err.info.points);
  switch (err.action) {
    case "invalid_credentials":
    case "refresh_invalid":   // a validation/refresh that ends here means the API key itself no longer works
      await db.setStatus(job, "invalid_credentials", code, supplier.messages.invalid_credentials);
      return { kind: "fail", code: "invalid_credentials", message: supplier.messages.invalid_credentials, retryable: false };
    case "suspended":
      await db.setStatus(job, "suspended", code, message);
      return { kind: "fail", code: "suspended", message, retryable: false };
    case "ip_limit":
      await db.setStatus(job, "waiting_capacity", "ip_limit", message);
      return { kind: "fail", code: "ip_limit", message, retryable: true, retryInSeconds: err.info.retryAfterSec ?? defaultWaitSeconds("ip_limit"), burnAttempt: false };
    case "rate_limit":
    case "quota":             // waits never burn an attempt (the SQL caps them at 20)
      return { kind: "fail", code: err.action, message, retryable: true, retryInSeconds: err.info.retryAfterSec ?? defaultWaitSeconds(err.action), burnAttempt: false };
    case "transient":
    case "unknown":
      return { kind: "fail", code: err.action === "transient" ? "supplier_unavailable" : "supplier_unknown", message, retryable: true, burnAttempt: true };
    default:                  // our_bug, not_found
      await db.setStatus(job, "error", "unexpected_response", message);
      return { kind: "fail", code: "unexpected_response", message, retryable: false };
  }
}
