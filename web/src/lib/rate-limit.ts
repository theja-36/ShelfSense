// Tiny in-memory sliding-window limiter. Good enough for a single Node process (dev / one VM).
// In serverless production replace with @upstash/ratelimit (MIT) keyed on user id.
const hits = new Map<string, number[]>();

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfter: number } {
  const now = Date.now();
  const arr = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    hits.set(key, arr);
    return { ok: false, retryAfter: Math.ceil((windowMs - (now - arr[0])) / 1000) };
  }
  arr.push(now);
  hits.set(key, arr);
  // bounded: public routes can be called with made-up keys, so the oldest entries are dropped rather than kept for ever
  if (hits.size > 10_000) for (const k of hits.keys()) { hits.delete(k); if (hits.size <= 8_000) break; }
  return { ok: true, retryAfter: 0 };
}
