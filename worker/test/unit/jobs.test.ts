import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CjClient } from "../../src/cj/client.js";
import { TokenManager } from "../../src/cj/token-manager.js";
import { makeTokenRefresh } from "../../src/jobs/token-refresh.js";
import { makeValidate } from "../../src/jobs/validate.js";
import { CjLimiter } from "../../src/limits/rate-limiter.js";
import type { HandlerCtx, Outcome } from "../../src/runner.js";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import { FakeClock, FakeDb, JOB, captureLogger, cjOnly } from "./helpers.js";

let mock: MockCj;
beforeAll(async () => { mock = await startMockCj(0); });
afterAll(async () => { await mock.close(); });
beforeEach(() => mock.reset());

const PEPPER = "p".repeat(40);
function rig() {
  const db = new FakeDb(); const lg = captureLogger();
  const cj = new CjClient({ baseUrl: mock.url, limiter: new CjLimiter({ nodeRps: 100, authRps: 100, connRps: 100 }, new FakeClock()), timeoutMs: 1500, log: lg.log });
  const tokens = new TokenManager(cj);
  const ctx = (): HandlerCtx => ({ job: JOB, signal: new AbortController().signal, log: lg.log });
  return { db, lg, cj, tokens, ctx, validate: makeValidate({ db, suppliers: cjOnly(cj, tokens), pepper: PEPPER }), refresh: makeTokenRefresh({ db, suppliers: cjOnly(cj, tokens) }) };
}
const keyFor = (marker: string, user = "CJUser7") => `${user}@api@${marker}abcdef0123456789`;
const fn = (db: FakeDb, name: string) => db.of(name);

describe("validate job against the mock CJ", () => {
  it("happy path: tokens + webhook key to Vault, points mirrored, fingerprint set, then active — in order", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("mockok");
    const out = await r.validate(r.ctx());
    expect(out).toEqual({ kind: "complete" });
    const order = r.db.calls.map((c) => c.fn).filter((f) => f !== "readSecret");
    expect(order).toEqual(["storeDerived", "storeDerived", "recordPoints", "recordPoints", "setFingerprint", "markActive"]);
    expect(fn(r.db, "storeDerived").map((c) => c.args[1])).toEqual(["tokens", "webhook_key"]);
    expect(fn(r.db, "setFingerprint")[0]!.args[1]).toMatch(/^[0-9a-f]{64}$/);
    expect(fn(r.db, "recordPoints")[0]!.args[1]).toEqual({ used: 1000, remaining: 49000, total: 50000 });
    const [, access, refresh] = fn(r.db, "markActive")[0]!.args as [unknown, Date, Date];
    expect(access).toBeInstanceOf(Date); expect(refresh).toBeInstanceOf(Date);
    expect(mock.stats().getAccessTokenByUser["CJUser7"]).toBe(1);
    expect(mock.stats().calls.every((c) => c.viaBearer === false)).toBe(true);
    expect(mock.stats().calls.find((c) => c.path === "/product/getCategory")!.viaCjHeader).toBe(true);
  });
  it("the same account yields the same fingerprint; different accounts differ; the pepper matters", async () => {
    const fp = async (key: string, pepper = PEPPER) => { const r = rig(); r.db.secrets.api_key = key; await makeValidate({ db: r.db, suppliers: cjOnly(r.cj, r.tokens), pepper })(r.ctx()); return fn(r.db, "setFingerprint")[0]!.args[1]; };
    const a = await fp(keyFor("one", "CJUser1")); expect(await fp(keyFor("two", "CJUser1"))).toBe(a);
    expect(await fp(keyFor("one", "CJUser2"))).not.toBe(a); expect(await fp(keyFor("one", "CJUser1"), "q".repeat(40))).not.toBe(a);
  });
  it("a quota failure (HTTP 429 + pointsInfo) mirrors the points CJ reported, then defers without burning an attempt", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("mock429");
    const out = await r.validate(r.ctx());
    expect(out).toMatchObject({ kind: "fail", code: "quota", retryable: true, burnAttempt: false });
    expect(fn(r.db, "recordPoints")[0]!.args[1]).toEqual({ used: 50000, remaining: 0, total: 50000 });
  });
  it("invalid key -> invalid_credentials, terminal", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("mockinvalid");
    const out = await r.validate(r.ctx());
    expect(out).toMatchObject({ kind: "fail", code: "invalid_credentials", retryable: false });
    expect(fn(r.db, "setStatus")[0]!.args.slice(1, 3)).toEqual(["invalid_credentials", "1600005"]);
    expect(fn(r.db, "markActive").length).toBe(0);
  });
  it("1600014 -> suspended with instructions, terminal", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("mocksuspended");
    const out = await r.validate(r.ctx());
    expect(out).toMatchObject({ kind: "fail", code: "suspended", retryable: false });
    expect(fn(r.db, "setStatus")[0]!.args[1]).toBe("suspended"); expect(fn(r.db, "setStatus")[0]!.args[3]).toMatch(/30 days/);
  });
  it("IP-limit -> waiting_capacity; retry later WITHOUT burning an attempt; no IP anywhere", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("mockiplimit");
    const out = await r.validate(r.ctx()) as Extract<Outcome, { kind: "fail" }>;
    expect(out).toMatchObject({ code: "ip_limit", retryable: true, burnAttempt: false, retryInSeconds: 600 });
    expect(fn(r.db, "setStatus")[0]!.args.slice(1, 3)).toEqual(["waiting_capacity", "ip_limit"]);
    expect(JSON.stringify([out, r.db.calls, r.lg.text()])).not.toContain("203.0.113.7");
  });
  it("1600200 and HTTP 429 -> deferred, attempt not burned, status untouched, honours Retry-After-less default", async () => {
    for (const marker of ["mockratelimit", "mock429"]) {
      const r = rig(); r.db.secrets.api_key = keyFor(marker, "CJUser" + marker.length);
      const out = await r.validate(r.ctx());
      expect(out).toMatchObject({ kind: "fail", retryable: true, burnAttempt: false });
      expect(fn(r.db, "setStatus").length).toBe(0);
    }
  });
  it("5xx -> transient: retried with backoff and an attempt burned", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("mock503");
    expect(await r.validate(r.ctx())).toMatchObject({ kind: "fail", code: "supplier_unavailable", retryable: true, burnAttempt: true });
  });
  it("a flaky CJ eventually validates", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("mockflaky");
    expect(await r.validate(r.ctx())).toMatchObject({ kind: "fail", retryable: true });
    expect(await r.validate(r.ctx())).toMatchObject({ kind: "fail", retryable: true });
    expect(await r.validate(r.ctx())).toEqual({ kind: "complete" });
  });
  it("an unparsable CJ response is surfaced as an error, not retried forever", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("mockbadshape");
    expect(await r.validate(r.ctx())).toMatchObject({ kind: "fail", code: "unexpected_response", retryable: false });
    expect(fn(r.db, "setStatus")[0]!.args[1]).toBe("error");
  });
  it("a CJ account already attached elsewhere -> connection_conflict, never marked active", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("mockok"); r.db.fingerprintOk = false;
    expect(await r.validate(r.ctx())).toMatchObject({ kind: "fail", code: "connection_conflict", retryable: false });
    expect(fn(r.db, "markActive").length).toBe(0);
  });
  it("a missing stored key is a terminal, user-actionable error", async () => {
    const r = rig();
    expect(await r.validate(r.ctx())).toMatchObject({ kind: "fail", code: "no_secret", retryable: false });
    expect(fn(r.db, "setStatus")[0]!.args[1]).toBe("error");
  });
  it("cancellation mid-flight propagates (the runner discards the result)", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("mockhang"); const ac = new AbortController();
    const p = r.validate({ ...r.ctx(), signal: ac.signal }); setTimeout(() => ac.abort(new Error("stop")), 30);
    await expect(p).rejects.toThrow("stop"); mock.releaseHangs();
    expect(fn(r.db, "markActive").length + fn(r.db, "setStatus").length).toBe(0);
  });
  it("neither the key nor any token reaches a log line or a status message", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("CANARYKEY");
    await r.validate(r.ctx());
    const stored = JSON.stringify(r.db.calls.filter((c) => c.fn !== "storeDerived" && c.fn !== "readSecret"));
    for (const s of [r.lg.text(), stored]) { expect(s).not.toContain("CANARYKEY"); expect(s).not.toContain("mocktok-"); expect(s).not.toContain("mockref-"); }
  });
});

describe("token_refresh job", () => {
  const soon = () => JSON.stringify({ accessToken: "OLDTOKEN-aaaaaaaaaaaa", refreshToken: "mockref-" + "a".repeat(40), accessExpiresAt: new Date(Date.now() + 3600e3).toISOString(), refreshExpiresAt: new Date(Date.now() + 90 * 86400e3).toISOString() });
  it("refreshes with the refresh token, stores new tokens, marks active", async () => {
    const r = rig(); r.db.secrets.tokens = soon(); r.db.secrets.api_key = keyFor("mockok");
    expect(await r.refresh(r.ctx())).toEqual({ kind: "complete" });
    expect(mock.stats().calls.map((c) => c.path)).toEqual(["/authentication/refreshAccessToken"]);
    expect(fn(r.db, "markActive").length).toBe(1);
    expect(fn(r.db, "storeDerived")[0]!.args[1]).toBe("tokens");
  });
  it("falls back to the API key when the refresh token is rejected", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("mockok");
    r.db.secrets.tokens = JSON.stringify({ accessToken: "OLDTOKEN-aaaaaaaaaaaa", refreshToken: "mockref-expired-" + "a".repeat(30), accessExpiresAt: new Date(Date.now() + 3600e3).toISOString() });
    expect(await r.refresh(r.ctx())).toEqual({ kind: "complete" });
    expect(mock.stats().calls.map((c) => c.path)).toEqual(["/authentication/refreshAccessToken", "/authentication/getAccessToken"]);
  });
  it("a revoked key during refresh marks the connection invalid", async () => {
    const r = rig(); r.db.secrets.api_key = keyFor("mockinvalid");
    expect(await r.refresh(r.ctx())).toMatchObject({ kind: "fail", code: "invalid_credentials", retryable: false });
    expect(fn(r.db, "setStatus")[0]!.args[1]).toBe("invalid_credentials");
  });
});
