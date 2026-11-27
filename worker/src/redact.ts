/**
 * TypeScript twin of public.redact_text() (SQL) and web/src/lib/redact.ts. Apply to EVERY string before it is logged,
 * stored in an event, or sent anywhere. Keep the three implementations in sync (same test vectors).
 */
// Exact-value registry: every credential the worker handles (API keys, access/refresh tokens) is registered, and any
// occurrence of it in ANY string that gets logged or stored is replaced — including bare tokens that no pattern could
// recognise. Bounded FIFO so it cannot grow without limit.
const KNOWN = new Set<string>();
const KNOWN_MAX = 256;
export function registerSecret(value: string | null | undefined): void {
  if (!value || value.length < 8) return;
  KNOWN.delete(value);
  KNOWN.add(value);
  while (KNOWN.size > KNOWN_MAX) KNOWN.delete(KNOWN.values().next().value as string);
}
export function clearRegisteredSecrets(): void { KNOWN.clear(); }

export function redactText(input: string | null | undefined): string | null {
  if (input == null) return null;
  let r = String(input);
  for (const v of KNOWN) if (r.includes(v)) r = r.split(v).join("[redacted]");
  r = r.replace(/[A-Za-z0-9._-]+@api@[A-Za-z0-9._-]+/g, "[redacted-key]"); // CJ API keys
  r = r.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "[redacted-jwt]");
  r = r.replace(/(Bearer|bearer|BEARER)\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [redacted]");
  r = r.replace(/sb_secret_[A-Za-z0-9_-]+/g, "[redacted]");
  r = r.replace(/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]");
  r = r.replace(/([0-9]{1,3}\.){3}[0-9]{1,3}/g, "[ip]"); // CJ echoes our egress IP in its errors
  r = r.replace(/([0-9a-fA-F]{1,4}:){4,7}[0-9a-fA-F]{1,4}/g, "[ip]"); // >= 5 groups so clock times survive
  r = r.replace(/(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|authorization|openid|password|sign)"?\s*[:=]\s*"?)[^\s",}]+/gi, "$1[redacted]");
  // connection strings carry passwords
  r = r.replace(/(postgres(?:ql)?:\/\/[^:\s/@]+:)[^@\s]+@/gi, "$1[redacted]@");
  return r;
}

/** Keys whose VALUES must never be logged, whatever they contain. */
export const SENSITIVE_KEY_PATTERN = /key|token|secret|authorization|signature|^sign$|openid|password|cookie|database_?url|pepper|fingerprint/i;

/** Deep-copies a value for logging: sensitive keys are masked, strings redacted, errors reduced to name/code/message. */
export function scrub(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value == null) return value;
  if (typeof value === "string") return redactText(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object") return `[${typeof value}]`;
  if (value instanceof Error) return safeError(value);
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return "[circular]";
  if (depth >= 6) return "[truncated]";
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => scrub(v, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY_PATTERN.test(k) ? "[redacted]" : scrub(v, depth + 1, seen);
  }
  return out;
}

/**
 * The only way an error may be logged or stored. Drops everything except a redacted message, name and code:
 * postgres.js errors carry the SQL text AND bound parameters; fetch errors can carry URLs.
 */
export function safeError(err: unknown): { name: string; code?: string; message: string } {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return { name: err.name, ...(typeof code === "string" || typeof code === "number" ? { code: String(code) } : {}), message: (redactText(err.message) ?? "").slice(0, 300) };
  }
  return { name: "NonError", message: (redactText(typeof err === "string" ? err : "non-error thrown") ?? "").slice(0, 300) };
}
