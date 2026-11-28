/** The two ways a supplier call fails, in words every job understands. */
import type { Points } from "./contract.js";

export type SupplierAction =
  | "invalid_credentials" // the user's key is wrong / revoked         -> stop, ask the user
  | "refresh_invalid"     // refresh token rejected                    -> fall back to the key
  | "suspended"           // the supplier disabled the account's API   -> stop, tell the user how to fix
  | "rate_limit"          // asked to slow down                        -> wait, no attempt burned
  | "quota"               // the supplier's allowance is used up       -> wait, no attempt burned
  | "ip_limit"            // too many accounts from our address        -> waiting_capacity
  | "transient"           // 5xx / timeout / network                   -> backoff, attempt burned
  | "not_found"
  | "our_bug"             // a request we caused / unparsable response -> stop, surface as error
  | "unknown";            // unrecognised                              -> backoff, attempt burned

export interface SupplierErrorInfo {
  code?: string | undefined;
  httpStatus?: number | undefined;
  retryAfterSec?: number | undefined;
  points?: Points | undefined;
  detail?: string | undefined;
}

/** `message` is the adapter's static, user-safe text for the action. */
export class SupplierError extends Error {
  constructor(readonly action: SupplierAction, message: string, readonly info: SupplierErrorInfo = {}) {
    super(message);
    this.name = "SupplierError";
  }
  get code(): string | undefined { return this.info.code; }
}

/** The call succeeded (and was charged) but the body is not something the adapter understands. */
export class ShapeError extends Error {
  constructor(readonly points: Points | undefined, readonly detail: string) { super("unexpected supplier response"); this.name = "ShapeError"; }
}

/** Default wait before retrying a deferrable failure (seconds). */
export function defaultWaitSeconds(action: SupplierAction): number {
  switch (action) {
    case "rate_limit": return 5;
    case "quota": return 90;       // allowances are usually replenished gradually
    case "ip_limit": return 600;
    default: return 30;
  }
}
