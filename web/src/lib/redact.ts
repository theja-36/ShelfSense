/**
 * TypeScript twin of public.redact_text() (SQL). Apply to EVERY string before it is logged, stored in an
 * event, or sent to an error reporter. Keep the two implementations in sync: both are tested with the same vectors.
 */
export function redactText(input: string | null | undefined): string | null {
  if (input == null) return null;
  let r = String(input);
  r = r.replace(/[A-Za-z0-9._-]+@api@[A-Za-z0-9._-]+/g, "[redacted-key]"); // CJ API keys
  r = r.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "[redacted-jwt]");
  r = r.replace(/(Bearer|bearer|BEARER)\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [redacted]");
  r = r.replace(/sb_secret_[A-Za-z0-9_-]+/g, "[redacted]");
  r = r.replace(/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]");
  r = r.replace(/([0-9]{1,3}\.){3}[0-9]{1,3}/g, "[ip]"); // CJ echoes our egress IP in its errors
  r = r.replace(/([0-9a-fA-F]{1,4}:){4,7}[0-9a-fA-F]{1,4}/g, "[ip]"); // >= 5 groups so clock times survive
  r = r.replace(/(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|authorization|openid|password|sign)"?\s*[:=]\s*"?)[^\s",}]+/gi, "$1[redacted]");
  return r;
}

/** Keys whose VALUES must never be logged, whatever they contain (use as a pino/Sentry redact list). */
export const SENSITIVE_KEY_PATTERN = /key|token|secret|authorization|signature|^sign$|openid|password|cookie/i;
