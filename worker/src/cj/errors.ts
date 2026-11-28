/**
 * Maps CJ failures to ONE action each. Codes come from CJ's documented list; anything unknown is retried a few
 * times and then surfaced as an error, never silently treated as success.
 */
import { SupplierError, type SupplierAction, type SupplierErrorInfo } from "../suppliers/errors.js";

export { defaultWaitSeconds } from "../suppliers/errors.js";

/** CJ's failures are the contract's actions; the comments say what they mean at CJ. */
export type CjAction = SupplierAction;
const BY_CODE: Record<string, CjAction> = {
  "1600001": "invalid_credentials",
  "1600003": "refresh_invalid",
  "1600004": "invalid_credentials",   // "check your email and API key are correct, or your API store is authorized"
  "1600005": "invalid_credentials",   // what CJ really answered to a wrong key (test/fixtures/cj/sign-in-wrong-key.json)
  "1600006": "invalid_credentials",
  "1600008": "invalid_credentials",
  "1601000": "invalid_credentials",
  "1600014": "suspended",
  "1600200": "rate_limit",
  "1600201": "quota",
  "16900500": "quota",
  "1604000": "quota",
  "1600301": "transient",
  "1602001": "not_found",
  "1602002": "not_found",
};

export function classify(input: { httpStatus: number; code?: string | number | undefined; message?: string | null | undefined }): CjAction {
  const code = input.code === undefined ? undefined : String(input.code);
  if (input.message && /ip\s*limit/i.test(input.message)) return "ip_limit";
  if (code && BY_CODE[code]) return BY_CODE[code] as CjAction;
  const s = input.httpStatus;
  if (s === 429) return "quota";
  if (s === 401) return "invalid_credentials";
  if (s === 408 || s >= 500) return "transient";
  if (s >= 400 && s < 500 && s !== 403) return "our_bug";
  return "unknown";
}

/** Static, user-safe text. CJ's own message is never shown to users or stored (it can echo our IP). */
export const SAFE_MESSAGE: Record<CjAction, string> = {
  invalid_credentials: "CJ rejected this API key. Check the key and reconnect.",
  refresh_invalid: "CJ rejected the stored refresh token.",
  suspended: "CJ has disabled API access for this account. CJ suspends API access after 30 days without an order; place a CJ order or contact CJ support, then reconnect.",
  rate_limit: "CJ asked us to slow down. Retrying shortly.",
  quota: "CJ API points are used up for now. Waiting for them to replenish.",
  ip_limit: "CJ limits how many accounts can call from one server address. Waiting for capacity.",
  transient: "CJ did not respond. Retrying.",
  not_found: "CJ could not find the requested item.",
  our_bug: "CJ returned an unexpected response.",
  unknown: "CJ returned an unrecognised error. Retrying.",
};

export class CjError extends SupplierError {
  constructor(action: CjAction, info: SupplierErrorInfo = {}) {
    super(action, SAFE_MESSAGE[action], info);
    this.name = "CjError";
  }
}
