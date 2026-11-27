import { describe, expect, it } from "vitest";
import { backoffMs } from "../../src/backoff.js";

describe("backoffMs", () => {
  it("doubles, caps, and jitters ±20%", () => {
    const mid = () => 0.5;
    expect(backoffMs(0, { rng: mid })).toBe(1000);
    expect(backoffMs(1, { rng: mid })).toBe(2000);
    expect(backoffMs(3, { rng: mid })).toBe(8000);
    expect(backoffMs(20, { rng: mid })).toBe(30_000);
    expect(backoffMs(2, { rng: () => 0 })).toBe(3200);
    expect(backoffMs(2, { rng: () => 1 })).toBe(4800);
  });
  it("handles absurd attempt numbers", () => { expect(backoffMs(10_000, { rng: () => 0.5 })).toBe(30_000); expect(backoffMs(-5, { rng: () => 0.5 })).toBe(1000); });
});
