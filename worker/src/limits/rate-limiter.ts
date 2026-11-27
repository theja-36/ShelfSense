/**
 * Sliding-window rate limiting. A limiter with (limit, windowMs) guarantees that in ANY window of windowMs
 * at most `limit` requests are granted — stricter than a token bucket, which allows bursts above the rate.
 * CJ documents hard ceilings (auth 1/s, 10/s per IP, QPS per account level), so we never burst.
 */
export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
      const t = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
      const onAbort = () => { clearTimeout(t); reject(signal?.reason ?? new Error("aborted")); };
      signal?.addEventListener("abort", onAbort, { once: true });
    }),
};

export class RateLimiter {
  private readonly stamps: number[] = [];
  constructor(readonly limit: number, readonly windowMs: number) {}

  /** Milliseconds until one more request may be granted (0 = now). */
  waitMs(now: number): number {
    while (this.stamps.length && now - (this.stamps[0] as number) >= this.windowMs) this.stamps.shift();
    if (this.stamps.length < this.limit) return 0;
    return (this.stamps[this.stamps.length - this.limit] as number) + this.windowMs - now;
  }
  record(now: number): void { this.stamps.push(now); }
}

export function perSecond(rps: number): RateLimiter {
  // rps < 1 (e.g. 0.5) becomes 1 request per 1/rps seconds
  return rps >= 1 ? new RateLimiter(Math.floor(rps), 1000) : new RateLimiter(1, Math.ceil(1000 / rps));
}

/**
 * Per node (all connections), per connection, and — for the auth endpoint — a dedicated limiter.
 * A request is granted only when EVERY applicable limiter allows it, and is then recorded in all of them atomically
 * (single-threaded check+record), so the real request time equals the recorded time.
 */
export class CjLimiter {
  private readonly node: RateLimiter;
  private readonly auth: RateLimiter;
  private readonly conns = new Map<string, RateLimiter>();
  constructor(private readonly rates: { nodeRps: number; authRps: number; connRps: number }, private readonly clock: Clock = systemClock) {
    this.node = perSecond(rates.nodeRps);
    this.auth = perSecond(rates.authRps);
  }
  private conn(id: string): RateLimiter {
    let l = this.conns.get(id);
    if (!l) { l = perSecond(this.rates.connRps); this.conns.set(id, l); }
    return l;
  }
  async acquire(connectionId: string, kind: "auth" | "api", signal?: AbortSignal): Promise<void> {
    for (;;) {
      const now = this.clock.now();
      const limiters = [this.node, this.conn(connectionId), ...(kind === "auth" ? [this.auth] : [])];
      const wait = Math.max(...limiters.map((l) => l.waitMs(now)));
      if (wait <= 0) { limiters.forEach((l) => l.record(now)); return; }
      await this.clock.sleep(wait, signal);
    }
  }
}
