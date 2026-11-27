/** Exponential backoff with jitter: base·2^attempt, capped, ±jitter. attempt starts at 0. */
export function backoffMs(attempt: number, opts: { baseMs?: number; maxMs?: number; jitter?: number; rng?: () => number } = {}): number {
  const { baseMs = 1_000, maxMs = 30_000, jitter = 0.2, rng = Math.random } = opts;
  const raw = Math.min(maxMs, baseMs * 2 ** Math.max(0, Math.min(attempt, 30)));
  const factor = 1 - jitter + rng() * jitter * 2;
  return Math.max(1, Math.round(raw * factor));
}
