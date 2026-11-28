import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CjClient } from "../../src/cj/client.js";
import { EnvelopeSchema, PRODUCT_QUERY_POINTS, ShapeError, mapProductDetail } from "../../src/cj/schemas.js";
import { TokenManager } from "../../src/cj/token-manager.js";
import { HydrateParams, makeHydrate } from "../../src/jobs/hydrate.js";
import { CjLimiter } from "../../src/limits/rate-limiter.js";
import type { ClaimedJob } from "../../src/db.js";
import type { HandlerCtx, Outcome } from "../../src/runner.js";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import { FakeClock, FakeDb, JOB, captureLogger, cjOnly } from "./helpers.js";

const env = (data: unknown) => EnvelopeSchema.parse({ code: 200, result: true, data, pointsInfo: { usedToday: 1010, remaining: 48990, total: 50000 } });
const variant = (over: Record<string, unknown> = {}) => ({
  vid: "V1", variantSku: "S-1", variantKey: "Blue-S", variantSellPrice: "2.50", variantWeight: 100, variantLength: 120, variantWidth: 80, variantHeight: 20,
  inventories: [{ countryCode: "us", totalInventory: "100", cjInventory: 60, factoryInventory: 40 }, { countryCode: "CN", totalInventory: 5 }], ...over,
});

describe("mapProductDetail (every shape assumption about product/query lives in cj/schemas.ts)", () => {
  const data = { pid: "P-1", productNameEn: "Phone case", productWeight: "120.00-150.00", packingWeight: "180", description: "<p>Hello</p>", productImage: JSON.stringify(["https://img.example/1.jpg", "http://insecure/2.jpg", "https://img.example/3.jpg"]), variants: [variant()] };
  it("reads weights (a range -> its lower bound), images from a JSON string, variants and per-country stock", () => {
    const r = mapProductDetail(env(data), "P-1");
    expect(r.points).toEqual({ used: 1010, remaining: 48990, total: 50000 });
    expect(r.detail).toMatchObject({ weightG: 120, packageWeightG: 180, description: "<p>Hello</p>", images: ["https://img.example/1.jpg", "https://img.example/3.jpg"] });
    expect(r.detail.variants[0]).toMatchObject({ vid: "V1", sku: "S-1", key: "Blue-S", sellPrice: 2.5, weightG: 100, lengthMm: 120, widthMm: 80, heightMm: 20 });
    expect(r.detail.variants[0]!.inventories).toEqual([{ country: "CN", total: 5, supplier: undefined, factory: undefined }, { country: "US", total: 100, supplier: 60, factory: 40 }]);
    expect(r.rejected).toBe(0);
  });
  it("images may also be a plain array or a comma list; duplicates and non-https are dropped", () => {
    expect(mapProductDetail(env({ ...data, productImage: ["https://a/1.jpg", "https://a/1.jpg", "ftp://x"] }), "P-1").detail.images).toEqual(["https://a/1.jpg"]);
    expect(mapProductDetail(env({ ...data, productImage: "https://a/1.jpg,https://a/2.jpg" }), "P-1").detail.images).toEqual(["https://a/1.jpg", "https://a/2.jpg"]);
  });
  it("a product without variants is valid", () => {
    expect(mapProductDetail(env({ pid: "P-1", variants: [] }), "P-1").detail.variants).toEqual([]);
    expect(mapProductDetail(env({ pid: "P-1" }), "P-1").detail.variants).toEqual([]);
  });
  it("a body that is not a product is a SHAPE error that still carries pointsInfo; so is a different product", () => {
    for (const bad of [{ unexpected: true }, null, [], "x"]) {
      try { mapProductDetail(env(bad), "P-1"); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(ShapeError); expect((e as ShapeError).points?.remaining).toBe(48990); }
    }
    expect(() => mapProductDetail(env({ pid: "P-2", variants: [] }), "P-1")).toThrow(ShapeError);
  });
  it("rejects variants without a usable id instead of failing the product; ignores stock rows with a bad country", () => {
    const r = mapProductDetail(env({ ...data, variants: [variant({ vid: "" }), 7, variant({ vid: "bad id!" }), variant({ vid: "OK", inventories: [{ countryCode: "USA", totalInventory: 1 }, { countryCode: "de", totalInventory: 2 }, null] })] }), "P-1");
    expect(r.rejected).toBe(3); expect(r.detail.variants).toHaveLength(1);
    expect(r.detail.variants[0]!.inventories).toEqual([{ country: "DE", total: 2, supplier: undefined, factory: undefined }]);
  });
  it("the output order does not depend on the order CJ sent (a stable content hash means unchanged products are not rewritten)", () => {
    const a = mapProductDetail(env({ ...data, variants: [variant({ vid: "B" }), variant({ vid: "A", inventories: [{ countryCode: "US", totalInventory: 1 }, { countryCode: "CN", totalInventory: 2 }] })] }), "P-1").detail;
    const b = mapProductDetail(env({ ...data, variants: [variant({ vid: "A", inventories: [{ countryCode: "CN", totalInventory: 2 }, { countryCode: "US", totalInventory: 1 }] }), variant({ vid: "B" })] }), "P-1").detail;
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
  it("caps how much is read and how long the description is", () => {
    const many = Array.from({ length: 400 }, (_, i) => variant({ vid: "V" + i }));
    expect(mapProductDetail(env({ ...data, variants: many }), "P-1").detail.variants.length).toBe(300);
    expect(mapProductDetail(env({ ...data, description: "x".repeat(500_000) }), "P-1").detail.description!.length).toBe(100_000);
  });
  it("negative or absurd numbers are dropped, not trusted", () => {
    const r = mapProductDetail(env({ ...data, variants: [variant({ variantSellPrice: "-3", variantWeight: "abc" })] }), "P-1").detail.variants[0]!;
    expect(r.sellPrice).toBeUndefined(); expect(r.weightG).toBeUndefined();
  });
});

describe("HydrateParams", () => {
  it("accepts 1..25 safe ids only", () => {
    expect(HydrateParams.safeParse({ pids: ["A-1"] }).success).toBe(true);
    expect(HydrateParams.safeParse({ pids: [] }).success).toBe(false);
    expect(HydrateParams.safeParse({ pids: Array.from({ length: 26 }, (_, i) => "P" + i) }).success).toBe(false);
    expect(HydrateParams.safeParse({ pids: ["../x"] }).success).toBe(false);
    expect(HydrateParams.safeParse({}).success).toBe(false);
  });
});

let mock: MockCj;
beforeAll(async () => { mock = await startMockCj(0); });
afterAll(async () => { await mock.close(); });
beforeEach(() => mock.reset());

const keyFor = (marker: string, user = "CJUser9") => `${user}@api@${marker}abcdef0123456789`;
const PIDS = ["MOCK-0001", "MOCK-0002", "MOCK-0003"];
function rig(over: { pids?: string[]; marker?: string; maxRunPoints?: number } = {}) {
  const db = new FakeDb(); const lg = captureLogger();
  db.secrets.api_key = keyFor(over.marker ?? "mockok");
  const cj = new CjClient({ baseUrl: mock.url, limiter: new CjLimiter({ nodeRps: 100, authRps: 100, connRps: 100 }, new FakeClock()), timeoutMs: 1500, log: lg.log });
  const tokens = new TokenManager(cj);
  const job: ClaimedJob = { ...JOB, kind: "hydrate", params: { _provider: "cj", pids: over.pids ?? PIDS } };
  const ac = new AbortController();
  const ctx = (): HandlerCtx => ({ job, signal: ac.signal, log: lg.log });
  const run = (): Promise<Outcome> => makeHydrate({ db, suppliers: cjOnly(cj, tokens), maxRunPoints: over.maxRunPoints ?? 500 })(ctx());
  return { db, lg, job, ac, run };
}
const detailCalls = () => mock.stats().calls.filter((c) => c.path === "/product/query").length;

describe("hydrate job against the mock CJ", () => {
  it("happy path: for every product reserve -> call -> settle -> commit, in that order, 10 points each", async () => {
    const r = rig();
    expect(await r.run()).toEqual({ kind: "complete" });
    const order = r.db.calls.map((c) => c.fn).filter((f) => ["reserveBudget", "settleBudget", "commitProduct", "releaseReservation", "failItem"].includes(f));
    expect(order).toEqual(["reserveBudget", "settleBudget", "commitProduct", "reserveBudget", "settleBudget", "commitProduct", "reserveBudget", "settleBudget", "commitProduct"]);
    expect(r.db.of("reserveBudget").map((c) => c.args[1])).toEqual([PRODUCT_QUERY_POINTS, PRODUCT_QUERY_POINTS, PRODUCT_QUERY_POINTS]);
    expect(r.db.of("reserveBudget").map((c) => c.args[2])).toEqual(PIDS.map((p) => "pid:" + p));
    expect(detailCalls()).toBe(3);
    const detail = r.db.of("commitProduct")[0]!.args[3] as { variants: unknown[]; images: string[]; weightG: number };
    expect(detail.variants.length).toBeGreaterThanOrEqual(2); expect(detail.images).toHaveLength(3); expect(detail.weightG).toBe(120);
  });
  it("products are processed in sorted, de-duplicated order", async () => {
    const r = rig({ pids: ["MOCK-0002", "MOCK-0001", "MOCK-0002"] });
    await r.run();
    expect(r.db.of("commitProduct").map((c) => c.args[1])).toEqual(["MOCK-0001", "MOCK-0002"]);
  });
  it("resumes: products already committed (or dead) are skipped and cost nothing", async () => {
    const r = rig(); r.db.hbegin = { connStatus: "active", donePids: ["MOCK-0001", "MOCK-0002"], pointsUsed: 20 };
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("commitProduct").map((c) => c.args[1])).toEqual(["MOCK-0003"]);
    expect(detailCalls()).toBe(1);
  });
  it("invalid params fail without touching CJ", async () => {
    const r = rig({ pids: [] });
    expect(await r.run()).toMatchObject({ kind: "fail", code: "bad_params", retryable: false });
    expect(detailCalls()).toBe(0); expect(r.db.of("hydrateBegin")).toHaveLength(0);
  });
  it("budget exhausted: NO call is made to CJ and the run ends with a clear message", async () => {
    const r = rig(); r.db.budgetLeft = 0;
    const out = await r.run();
    expect(out).toMatchObject({ kind: "fail", code: "budget_exceeded", retryable: false });
    expect((out as { message: string }).message).toMatch(/00:00 UTC/);
    expect(detailCalls()).toBe(0); expect(r.db.of("commitProduct")).toHaveLength(0);
  });
  it("budget runs out mid-run: products already saved stay saved", async () => {
    const r = rig(); r.db.budgetLeft = 20;
    expect(await r.run()).toMatchObject({ kind: "fail", code: "budget_exceeded" });
    expect(r.db.of("commitProduct")).toHaveLength(2);
  });
  it("the per-run points cap stops the run before the next paid call", async () => {
    const r = rig({ maxRunPoints: 20 });
    expect(await r.run()).toMatchObject({ kind: "fail", code: "run_points_cap" });
    expect(detailCalls()).toBe(2);
  });
  it("points already spent in earlier attempts count towards the cap", async () => {
    const r = rig({ maxRunPoints: 30 }); r.db.hbegin = { connStatus: "active", donePids: [], pointsUsed: 30 };
    expect(await r.run()).toMatchObject({ kind: "fail", code: "run_points_cap" });
    expect(detailCalls()).toBe(0);
  });
  it("a connection that is no longer active is not touched", async () => {
    const r = rig(); r.db.hbegin = { connStatus: "invalid_credentials", donePids: [], pointsUsed: 0 };
    expect(await r.run()).toMatchObject({ kind: "fail", code: "connection_not_active", retryable: false });
    expect(detailCalls()).toBe(0);
  });
  it("a product CJ no longer has: CHARGED (as real CJ does), dead at once (terminal not_found), and the run continues with the next product", async () => {
    const r = rig({ marker: "mockgone", pids: ["MOCK-0013", "MOCK-0014"] });
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("failItem")).toHaveLength(1);
    expect(r.db.of("failItem")[0]!.args.slice(1, 3)).toEqual(["MOCK-0013", "not_found"]);
    expect(r.db.of("failItem")[0]!.args[4]).toBe(PRODUCT_QUERY_POINTS); expect(r.db.of("failItem")[0]!.args[5]).toBe(true);
    expect(r.db.of("releaseReservation")).toHaveLength(0); expect(r.db.of("settleBudget")).toHaveLength(2);
    expect(r.db.of("commitProduct").map((c) => c.args[1])).toEqual(["MOCK-0014"]);
  });
  it("an unreadable product is CHARGED, retried, then dead-lettered; the run continues with the next product", async () => {
    const r = rig({ marker: "mockbaddetail", pids: ["MOCK-0011", "MOCK-0012"] }); r.db.failItemResults = ["failed", "failed", "dead"];
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("failItem")).toHaveLength(3);
    expect(r.db.of("settleBudget")).toHaveLength(4);                                    // 3 charged attempts + the good product
    expect(r.db.of("failItem").every((c) => c.args[2] === "bad_shape" && c.args[4] === PRODUCT_QUERY_POINTS)).toBe(true);
    expect(r.db.of("commitProduct").map((c) => c.args[1])).toEqual(["MOCK-0012"]);
    expect(detailCalls()).toBe(4);
  });
  it("a 503 refunds the hold and retries the whole job with backoff (attempt burned)", async () => {
    const r = rig({ marker: "mockdetail503" });
    expect(await r.run()).toMatchObject({ kind: "fail", code: "supplier_unavailable", retryable: true, burnAttempt: true });
    expect(r.db.of("releaseReservation")).toHaveLength(1); expect(r.db.of("settleBudget")).toHaveLength(0); expect(r.db.of("commitProduct")).toHaveLength(0);
  });
  it("a request CJ rejects (HTTP 400) fails the run but does NOT mark the connection as broken", async () => {
    const r = rig({ marker: "mockdetailbad400" });
    expect(await r.run()).toMatchObject({ kind: "fail", code: "supplier_rejected", retryable: false });
    expect(r.db.of("setStatus")).toHaveLength(0); expect(r.db.of("releaseReservation")).toHaveLength(1);
  });
  it("an access token CJ no longer accepts is renewed once, then the product is retried (the API key is not blamed)", async () => {
    const r = rig({ marker: "mocktokexpire", pids: ["MOCK-0001"] });
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("setStatus")).toHaveLength(0); expect(r.db.of("commitProduct")).toHaveLength(1);
    expect(r.db.of("releaseReservation")).toHaveLength(1);                              // the refused attempt was refunded
    expect(detailCalls()).toBe(2);
  });
  it("cancellation: the abort reason propagates (the runner decides what it means) and the hold is released", async () => {
    const r = rig({ marker: "mockdetailslow" });
    const p = r.run();
    setTimeout(() => r.ac.abort(new Error("job_cancelled")), 150);
    await expect(p).rejects.toThrow("job_cancelled");
    expect(r.db.of("releaseReservation").length).toBeGreaterThanOrEqual(1);
    expect(r.db.of("commitProduct").length).toBeLessThan(3);
  });
  it("never logs product content or credentials", async () => {
    const r = rig({ pids: ["MOCK-0001"] });
    r.db.secrets.api_key = keyFor("mockok", "CJUserLOG");
    await r.run();
    const text = r.lg.text();
    expect(text).not.toMatch(/Mock <b>|alert\(1\)|Blue-S|cc-west-usa/); expect(text).not.toContain("CJUserLOG@api@"); expect(text).not.toMatch(/mocktok-/);
    expect(text).toContain("product saved");
  });
});
