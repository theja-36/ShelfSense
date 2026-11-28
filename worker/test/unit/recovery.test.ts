import { describe, expect, it } from "vitest";
import type { CjClient } from "../../src/cj/client.js";
import { CjError } from "../../src/cj/errors.js";
import type { TokenManager } from "../../src/cj/token-manager.js";
import { cjSupplier } from "../../src/cj/adapter.js";
import { ensureUsable } from "../../src/jobs/common.js";
import { FakeDb, JOB } from "./helpers.js";

/** The free check is played by a script: each entry is one CJ answer (an error to throw, or null for success). */
function setup(answers: (CjError | null)[] = [null]) {
  const db = new FakeDb(); const probes: string[] = []; const forced: boolean[] = [];
  const cj = { getCategory: async (_c: string, token: string) => { probes.push(token); const a = answers.shift() ?? null; if (a) throw a; return { points: { used: 0, remaining: 50000, total: 50000 } }; } } as unknown as CjClient;
  const tokens = { ensure: async (_c: string, _s: unknown, _sig: unknown, o: { force?: boolean } = {}) => { forced.push(!!o.force); return { accessToken: o.force ? "fresh" : "cached" }; } } as unknown as TokenManager;
  const run = (status: string) => ensureUsable({ db, supplier: cjSupplier(cj, tokens) }, { ...JOB, connectionId: JOB.connectionId! }, status, new AbortController().signal);
  return { db, probes, forced, run };
}

describe("ensureUsable", () => {
  it("an active connection needs no check", async () => {
    const s = setup();
    expect(await s.run("active")).toBe(true);
    expect(s.probes).toHaveLength(0);
    expect(s.db.of("reopen")).toHaveLength(0);
  });
  it("any other state than waiting is unusable, without calling CJ", async () => {
    for (const status of ["verifying", "invalid_credentials", "suspended", "error", "disconnecting", "disconnected", "pending"]) {
      const s = setup();
      expect(await s.run(status)).toBe(false);
      expect(s.probes).toHaveLength(0);
      expect(s.db.of("reopen")).toHaveLength(0);
    }
  });
  it("waiting: proves access, records the points CJ reports, then asks the database to reopen", async () => {
    const s = setup();
    expect(await s.run("waiting_capacity")).toBe(true);
    expect(s.probes).toEqual(["cached"]);
    expect(s.db.of("recordPoints")).toHaveLength(1);
    expect(s.db.of("reopen")).toHaveLength(1);
  });
  it("the database has the last word", async () => {
    const s = setup(); s.db.reopenOk = false;
    expect(await s.run("waiting_capacity")).toBe(false);
  });
  it("still refused: the CJ error goes to the caller and nothing is reopened", async () => {
    const refused = new CjError("ip_limit", {});
    const s = setup([refused]);
    await expect(s.run("waiting_capacity")).rejects.toBe(refused);
    expect(s.db.of("reopen")).toHaveLength(0);
    expect(s.forced).toEqual([false]);
  });
  it("a revoked access token is renewed once, and only once", async () => {
    const ok = setup([new CjError("invalid_credentials", {})]);
    expect(await ok.run("waiting_capacity")).toBe(true);
    expect(ok.probes).toEqual(["cached", "fresh"]);
    const bad = setup([new CjError("invalid_credentials", {}), new CjError("invalid_credentials", {})]);
    await expect(bad.run("waiting_capacity")).rejects.toBeInstanceOf(CjError);
    expect(bad.forced).toEqual([false, true]);
    expect(bad.db.of("reopen")).toHaveLength(0);
  });
});
