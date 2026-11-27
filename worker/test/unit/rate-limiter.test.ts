import { describe, expect, it } from "vitest";
import { CjLimiter, RateLimiter, perSecond } from "../../src/limits/rate-limiter.js";
import { FakeClock } from "./helpers.js";

/** Largest number of grants inside any window of `windowMs`. */
function maxInWindow(times: number[], windowMs: number): number {
  let best = 0;
  for (let i = 0; i < times.length; i++) { let n = 0; for (let j = i; j < times.length && (times[j] as number) - (times[i] as number) < windowMs; j++) n++; best = Math.max(best, n); }
  return best;
}

describe("RateLimiter (sliding window)", () => {
  it("never grants more than `limit` in any window", () => {
    const l = new RateLimiter(3, 1000); const grants: number[] = []; let t = 0;
    for (let i = 0; i < 50; i++) { const w = l.waitMs(t); t += w; l.record(t); grants.push(t); t += 37; }
    expect(maxInWindow(grants, 1000)).toBeLessThanOrEqual(3);
  });
  it("sub-1 rps becomes one request per 1/rps seconds", () => { const l = perSecond(0.5); l.record(0); expect(l.waitMs(100)).toBe(1900); });
});

describe("CjLimiter (fake clock)", () => {
  const rates = { nodeRps: 10, authRps: 1, connRps: 1 };
  it("auth calls never exceed 1 per second, even across connections", async () => {
    const clock = new FakeClock(); const lim = new CjLimiter(rates, clock); const t: number[] = [];
    for (let i = 0; i < 12; i++) { await lim.acquire("c" + (i % 5), "auth"); t.push(clock.now()); }
    expect(maxInWindow(t, 1000)).toBe(1);
    expect(t[11]! - t[0]!).toBeGreaterThanOrEqual(11_000);
  });
  it("a connection never exceeds its own rate", async () => {
    const clock = new FakeClock(); const lim = new CjLimiter({ nodeRps: 10, authRps: 1, connRps: 2 }, clock); const t: number[] = [];
    for (let i = 0; i < 20; i++) { await lim.acquire("same", "api"); t.push(clock.now()); }
    expect(maxInWindow(t, 1000)).toBeLessThanOrEqual(2);
  });
  it("a node never exceeds 10 requests per second across many connections", async () => {
    const clock = new FakeClock(); const lim = new CjLimiter({ nodeRps: 10, authRps: 1, connRps: 1 }, clock); const t: number[] = [];
    for (let i = 0; i < 100; i++) { await lim.acquire("c" + i, "api"); t.push(clock.now()); }
    expect(maxInWindow(t, 1000)).toBeLessThanOrEqual(10);
  });
  it("different connections do not slow each other below the node limit", async () => {
    const clock = new FakeClock(); const lim = new CjLimiter(rates, clock);
    for (let i = 0; i < 5; i++) await lim.acquire("c" + i, "api");
    expect(clock.sleeps.length).toBe(0);
  });
  it("is abortable while waiting", async () => {
    const lim = new CjLimiter(rates, { now: () => 0, sleep: async (_m, s) => { if (s?.aborted) throw s.reason; throw new Error("slept"); } });
    await lim.acquire("c", "api");
    const ac = new AbortController(); ac.abort(new Error("stop"));
    await expect(lim.acquire("c", "api", ac.signal)).rejects.toThrow("stop");
  });
});
