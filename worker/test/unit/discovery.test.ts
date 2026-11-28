import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CjClient } from "../../src/cj/client.js";
import { EnvelopeSchema, LIST_V2_POINTS, ShapeError, mapListV2 } from "../../src/cj/schemas.js";
import { TokenManager } from "../../src/cj/token-manager.js";
import { DiscoveryParams, makeDiscovery } from "../../src/jobs/discovery.js";
import { CjLimiter } from "../../src/limits/rate-limiter.js";
import type { ClaimedJob } from "../../src/db.js";
import type { HandlerCtx, Outcome } from "../../src/runner.js";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import { FakeClock, FakeDb, JOB, captureLogger, cjOnly } from "./helpers.js";

const env = (data: unknown) => EnvelopeSchema.parse({ code: 200, result: true, data, pointsInfo: { usedToday: 1050, remaining: 48950, total: 50000 } });

describe("mapListV2 (every shape assumption about product/listV2 lives in cj/schemas.ts)", () => {
  const row = { id: "P-1", nameEn: "Phone case", sku: "S1", spu: "SP1", bigImage: "https://img.example/a.jpg", sellPrice: "5.80 -- 7.20", nowPrice: "6.10", discountPriceRate: "15", deliveryCycle: "3-5", supplierName: "Acme", listedNum: 12, isVideo: 1, saleStatus: "3", categoryId: "C1", oneCategoryName: "Home", twoCategoryName: "Cases" };
  it("reads rows nested under data.content[].productList, with ranges, string numbers and 0/1 booleans", () => {
    const r = mapListV2(env({ total: "250", content: [{ productList: [row] }] }));
    expect(r.total).toBe(250); expect(r.rejected).toBe(0); expect(r.points).toEqual({ used: 1050, remaining: 48950, total: 50000 });
    expect(r.rows[0]).toMatchObject({ pid: "P-1", title: "Phone case", sellPriceMin: 5.8, sellPriceMax: 7.2, nowPrice: 6.1, discountRate: 15, isVideo: true, listedCount: 12, categoryPath: "Home > Cases", status: "3", deliveryCycle: "3-5" });
  });
  it("also accepts a flat list, `list`/`records`, and totalRecords", () => {
    expect(mapListV2(env([row])).rows).toHaveLength(1);
    expect(mapListV2(env({ list: [row], totalRecords: 9 })).total).toBe(9);
    expect(mapListV2(env({ records: [row] })).rows).toHaveLength(1);
  });
  it("an empty page is valid (the end of the results); a body without any list is a SHAPE error that still carries pointsInfo", () => {
    expect(mapListV2(env({ content: [{ productList: [] }], total: 0 })).rows).toEqual([]);
    try { mapListV2(env({ unexpected: true })); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(ShapeError); expect((e as ShapeError).points?.remaining).toBe(48950); }
  });
  it("rejects rows without a usable id or title instead of failing the page; drops non-https images and absurd values", () => {
    const r = mapListV2(env({ content: [{ productList: [{ ...row, id: "" }, { ...row, id: "ok", nameEn: "  " }, 7, { ...row, id: "bad id!" }, { ...row, id: "ok2", bigImage: "http://x/y.jpg", discountPriceRate: "9999" }] }] }));
    expect(r.rejected).toBe(4); expect(r.rows).toHaveLength(1);
    expect(r.rows[0]!.image).toBeUndefined(); expect(r.rows[0]!.discountRate).toBeUndefined();
  });
  it("strips control characters and caps text; the total is capped at CJ's 6,000", () => {
    const r = mapListV2(env({ total: 99999, content: [{ productList: [{ ...row, nameEn: "a\u0000b\tc\n" + "x".repeat(500) }] }] }));
    expect(r.rows[0]!.title.length).toBeLessThanOrEqual(300); expect(r.rows[0]!.title).not.toMatch(/[\u0000-\u001f]/); expect(r.total).toBe(6000);
  });
});

describe("DiscoveryParams", () => {
  it("fills defaults and enforces the cost caps", () => {
    expect(DiscoveryParams.parse({})).toMatchObject({ maxPages: 2, pageSize: 100, orderBy: 0 });
    expect(DiscoveryParams.safeParse({ maxPages: 6 }).success).toBe(false);
    expect(DiscoveryParams.safeParse({ pageSize: 33 }).success).toBe(false);
    expect(DiscoveryParams.safeParse({ pages: [1, 2, 3], maxPages: 5 }).success).toBe(true);
  });
});

let mock: MockCj;
beforeAll(async () => { mock = await startMockCj(0); });
afterAll(async () => { await mock.close(); });
beforeEach(() => mock.reset());

const keyFor = (marker: string, user = "CJUser9") => `${user}@api@${marker}abcdef0123456789`;
function rig(over: { params?: Record<string, unknown>; marker?: string; maxRunPoints?: number } = {}) {
  const db = new FakeDb(); const lg = captureLogger();
  db.secrets.api_key = keyFor(over.marker ?? "mockok");
  const cj = new CjClient({ baseUrl: mock.url, limiter: new CjLimiter({ nodeRps: 100, authRps: 100, connRps: 100 }, new FakeClock()), timeoutMs: 1500, log: lg.log });
  const tokens = new TokenManager(cj);
  const job: ClaimedJob = { ...JOB, kind: "discovery", params: { _provider: "cj", keyWord: "watch", maxPages: 2, pageSize: 20, ...(over.params ?? {}) } };
  const ac = new AbortController();
  const ctx = (): HandlerCtx => ({ job, signal: ac.signal, log: lg.log });
  const run = (): Promise<Outcome> => makeDiscovery({ db, suppliers: cjOnly(cj, tokens), maxRunPoints: over.maxRunPoints ?? 500 })(ctx());
  return { db, lg, job, ac, run };
}
const listCalls = () => mock.stats().calls.filter((c) => c.path === "/product/listV2").length;

describe("discovery job against the mock CJ", () => {
  it("happy path: for every page reserve -> call -> settle -> commit, in that order, 50 points each", async () => {
    const r = rig({ params: { keyWord: "", maxPages: 2, pageSize: 20 } });
    expect(await r.run()).toEqual({ kind: "complete" });
    const order = r.db.calls.map((c) => c.fn).filter((f) => ["reserveBudget", "settleBudget", "commitPage", "releaseReservation", "failPage"].includes(f));
    expect(order).toEqual(["reserveBudget", "settleBudget", "commitPage", "reserveBudget", "settleBudget", "commitPage"]);
    expect(r.db.of("reserveBudget").map((c) => c.args[1])).toEqual([LIST_V2_POINTS, LIST_V2_POINTS]);
    expect(r.db.of("settleBudget").map((c) => c.args[2])).toEqual([LIST_V2_POINTS, LIST_V2_POINTS]);
    const commits = r.db.of("commitPage");
    expect(commits.map((c) => c.args[1])).toEqual([1, 2]);
    expect((commits[0]!.args[4] as unknown[]).length).toBe(20);
    expect(listCalls()).toBe(2);
    expect(r.db.of("recordPoints").length).toBeGreaterThan(0);
  });
  it("resumes: pages already committed are skipped and cost nothing", async () => {
    const r = rig({ params: { keyWord: "", maxPages: 3, pageSize: 20 } });
    r.db.begin = { connStatus: "active", donePages: [1, 2], pointsUsed: 100 };
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("commitPage").map((c) => c.args[1])).toEqual([3]);
    expect(listCalls()).toBe(1);
  });
  it("a retry run fetches exactly the pages it was given", async () => {
    const r = rig({ params: { keyWord: "", maxPages: 5, pageSize: 20, pages: [4, 2] } });
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("commitPage").map((c) => c.args[1])).toEqual([2, 4]);
  });
  it("stops at the end of CJ's results instead of paying for empty pages", async () => {
    const r = rig({ params: { keyWord: "watch", maxPages: 5, pageSize: 100 } });          // 35 watches fit on one page
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(listCalls()).toBe(1);
    expect(r.db.of("commitPage")[0]!.args[2]).toBe(1);                                    // pages_planned reduced to what exists
  });
  it("an empty search completes without error", async () => {
    const r = rig({ marker: "mocklistempty", params: { maxPages: 3 } });
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("commitPage")).toHaveLength(1);
  });
  it("budget exhausted: NO call is made to CJ and the run ends with a clear message", async () => {
    const r = rig(); r.db.budgetLeft = 0;
    const out = await r.run();
    expect(out).toMatchObject({ kind: "fail", code: "budget_exceeded", retryable: false });
    expect((out as { message: string }).message).toMatch(/00:00 UTC/);
    expect(listCalls()).toBe(0);
    expect(r.db.of("commitPage")).toHaveLength(0);
  });
  it("budget runs out mid-run: pages already saved stay saved", async () => {
    const r = rig({ params: { keyWord: "", maxPages: 3, pageSize: 20 } }); r.db.budgetLeft = 100;
    expect(await r.run()).toMatchObject({ kind: "fail", code: "budget_exceeded" });
    expect(r.db.of("commitPage")).toHaveLength(2); expect(listCalls()).toBe(2);
  });
  it("the per-run points cap stops the run before the next paid call", async () => {
    const r = rig({ params: { keyWord: "", maxPages: 3, pageSize: 20 }, maxRunPoints: 100 });
    expect(await r.run()).toMatchObject({ kind: "fail", code: "run_points_cap", retryable: false });
    expect(listCalls()).toBe(2);
  });
  it("a connection that is no longer active is not touched", async () => {
    const r = rig(); r.db.begin = { connStatus: "invalid_credentials", donePages: [], pointsUsed: 0 };
    expect(await r.run()).toMatchObject({ kind: "fail", code: "connection_not_active" });
    expect(listCalls()).toBe(0); expect(r.db.of("reserveBudget")).toHaveLength(0);
  });
  it("an unreadable page is CHARGED, retried, then dead-lettered; the run continues with the next page", async () => {
    const r = rig({ marker: "mockbadpage1", params: { keyWord: "", maxPages: 2, pageSize: 20 } });
    r.db.failPageResults = ["failed", "failed", "dead"];
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("failPage")).toHaveLength(3);
    expect(r.db.of("failPage")[0]!.args.slice(1, 3)).toEqual([1, "bad_shape"]);
    expect(r.db.of("settleBudget").length).toBe(4);                                      // 3 failed attempts + page 2, all charged
    expect(r.db.of("releaseReservation")).toHaveLength(0);
    expect(r.db.of("commitPage").map((c) => c.args[1])).toEqual([2]);
    expect(listCalls()).toBe(4);
  });
  it("quota (HTTP 429): the reservation is REFUNDED, points are mirrored, and the job is deferred without burning an attempt", async () => {
    const r = rig({ marker: "mockquota1", params: { keyWord: "", maxPages: 3, pageSize: 20 } });
    const out = await r.run();
    expect(out).toMatchObject({ kind: "fail", code: "quota", retryable: true, burnAttempt: false });
    expect(r.db.of("commitPage")).toHaveLength(1);                                       // page 1 was saved before the wait
    expect(r.db.of("releaseReservation")).toHaveLength(1);
    expect(r.db.of("settleBudget")).toHaveLength(1);
    expect(r.db.of("recordPoints").some((c) => (c.args[1] as { remaining: number }).remaining === 0)).toBe(true);
  });
  it("a 503 refunds the hold and retries the whole job with backoff (attempt burned)", async () => {
    const r = rig({ marker: "mocklist503" });
    expect(await r.run()).toMatchObject({ kind: "fail", code: "supplier_unavailable", retryable: true, burnAttempt: true });
    expect(r.db.of("releaseReservation")).toHaveLength(1); expect(r.db.of("settleBudget")).toHaveLength(0);
  });
  it("a request CJ rejects (HTTP 400) fails the run but does NOT mark the connection as broken", async () => {
    const r = rig({ marker: "mocklistbad400" });
    expect(await r.run()).toMatchObject({ kind: "fail", code: "supplier_rejected", retryable: false });
    expect(r.db.of("setStatus")).toHaveLength(0);
    expect(r.db.of("releaseReservation")).toHaveLength(1);
  });
  it("an access token that CJ no longer accepts is renewed once, then the page is retried (the API key is not blamed)", async () => {
    const r = rig({ marker: "mocktokexpire", params: { keyWord: "", maxPages: 1, pageSize: 20 } });
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("setStatus")).toHaveLength(0);
    expect(r.db.of("commitPage")).toHaveLength(1);
    expect(r.db.of("releaseReservation")).toHaveLength(1);                               // the refused attempt was refunded
    expect(listCalls()).toBe(2);
  });
  it("cancellation: the abort reason propagates (the runner decides what it means) and the hold is released", async () => {
    const r = rig({ marker: "mocklistslow", params: { keyWord: "", maxPages: 3, pageSize: 20 } });
    const p = r.run();
    setTimeout(() => r.ac.abort(new Error("job_cancelled")), 120);
    await expect(p).rejects.toThrow("job_cancelled");
    expect(r.db.of("releaseReservation")).toHaveLength(1);
    expect(r.db.of("commitPage")).toHaveLength(0);
  });
  it("never logs the search term, product content or credentials", async () => {
    const r = rig({ params: { keyWord: "SECRETSEARCHWORD", maxPages: 1, pageSize: 20 } });
    r.db.secrets.api_key = keyFor("mockok", "CJUserLOG");
    await r.run();
    const text = r.lg.text();
    expect(text).not.toContain("SECRETSEARCHWORD"); expect(text).not.toMatch(/Phone case|Desk lamp|Watch model/); expect(text).not.toContain("CJUserLOG@api@");
    expect(text).not.toMatch(/mocktok-/);
    expect(text).toContain("page saved");
  });
});

describe("scheduled searches (kind saved_search)", () => {
  const scheduled = (over: Parameters<typeof rig>[0] = {}) => {
    const r = rig({ ...over, params: { keyWord: "", maxPages: 3, pageSize: 20, orderBy: 3, ...(over.params ?? {}) } });
    r.job.kind = "saved_search";
    return r;
  };

  it("runs like any search and asks between pages whether to give way", async () => {
    const r = scheduled();
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("commitPage").map((c) => c.args[1])).toEqual([1, 2, 3]);
    expect(r.db.of("shouldYield")).toHaveLength(2);                       // not before the first page
  });

  it("gives way after the page it is on: nothing more is reserved or fetched", async () => {
    const r = scheduled();
    r.db.yields = [true];
    expect(await r.run()).toEqual({ kind: "yield" });
    expect(r.db.of("commitPage").map((c) => c.args[1])).toEqual([1]);
    expect(r.db.of("reserveBudget")).toHaveLength(1);
    expect(listCalls()).toBe(1);
  });

  it("picked up again it always does at least one page before it can give way again", async () => {
    const r = scheduled();
    r.db.begin = { connStatus: "active", donePages: [1], pointsUsed: 50 };
    r.db.yields = [true, true, true];
    expect(await r.run()).toEqual({ kind: "yield" });
    expect(r.db.of("commitPage").map((c) => c.args[1])).toEqual([2]);
    r.db.begin = { connStatus: "active", donePages: [1, 2], pointsUsed: 100 };
    expect(await r.run()).toEqual({ kind: "complete" });
  });

  it("a search a person started never asks and never gives way", async () => {
    const r = rig({ params: { keyWord: "", maxPages: 3, pageSize: 20 } });
    r.db.yields = [true, true, true];
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("shouldYield")).toHaveLength(0);
  });
});
