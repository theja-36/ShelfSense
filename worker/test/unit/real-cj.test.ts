/**
 * S9a: what real CJ answered (recorded 2026-11-27 with the owner's account, trimmed, account details replaced; image links
 * have their query strings removed). Each test is one thing the engine now relies on, or one thing CJ turned out not to send.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CjClient } from "../../src/cj/client.js";
import type { CjError } from "../../src/cj/errors.js";
import { EnvelopeSchema, TokenDataSchema, extractPoints, mapListV2, mapProductDetail, parseExpiry } from "../../src/cj/schemas.js";
import { CjLimiter } from "../../src/limits/rate-limiter.js";
import { FakeClock, captureLogger } from "./helpers.js";

const recorded = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/cj/${name}.json`, import.meta.url), "utf8")) as { httpStatus: number; body: unknown };
const envelope = (name: string) => EnvelopeSchema.parse(recorded(name).body);

function client(name: string) {
  const seen: string[] = [];
  const f = (async (url: string) => {
    seen.push(url);
    const r = recorded(name);
    return new Response(JSON.stringify(r.body), { status: r.httpStatus, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const cj = new CjClient({ baseUrl: "http://127.0.0.1:1/api2.0/v1", limiter: new CjLimiter({ nodeRps: 10, authRps: 1, connRps: 1 }, new FakeClock()), timeoutMs: 1000, log: captureLogger().log, fetch: f });
  return { cj, seen };
}

describe("sign-in and renewal", () => {
  it.each(["sign-in", "renew"])("%s: openId is a number and is read as its digits; both tokens last 180 days", (name) => {
    const data = TokenDataSchema.parse(envelope(name).data);
    expect(data.openId).toBe("1000000001");
    const at = Date.parse("2026-11-27T14:13:18Z");
    for (const until of [data.accessTokenExpiryDate, data.refreshTokenExpiryDate]) expect(Math.round((parseExpiry(until, at)!.getTime() - at) / 86_400_000)).toBe(180);
    expect(extractPoints(envelope(name))).toBeDefined();
  });
});

describe("product search", () => {
  it("the engine asks for category names, which CJ otherwise sends as null", async () => {
    const { cj, seen } = client("search-with-category-names");
    await cj.listProducts("c1", "TOKEN-aaaaaaaaaaaaaaaa", { page: 1, pageSize: 20, orderBy: 3 });
    expect(new URL(seen[0]!).searchParams.get("features")).toBe("enable_category");
    expect(mapListV2(envelope("search-without-category-names")).rows.every((r) => r.categoryPath === undefined)).toBe(true);
  });
  it("reads rows, price ranges, totals and category names", () => {
    const page = mapListV2(envelope("search-with-category-names"));
    expect(page).toMatchObject({ rejected: 0, total: 5, points: { total: 50_000 } });
    expect(page.rows[0]).toMatchObject({ pid: "2027654017032966146", sku: "CJSN2770563", categoryPath: "Home Improvement > Indoor Lighting > Night Lights", sellPriceMin: 19.5, sellPriceMax: 30.5, listedCount: 400, isVideo: true, cjStatus: "3" });
  });
  it("CJ sends no supplier name, delivery time or SPU, so none is invented", () => {
    for (const row of mapListV2(envelope("search-without-category-names")).rows) {
      expect(row.title).toBeTruthy();
      expect([row.supplier, row.deliveryCycle, row.spu, row.nowPrice, row.discountRate]).toEqual([undefined, undefined, undefined, undefined, undefined]);
    }
  });
});

describe("product details", () => {
  it("reads variants, weights, sizes and images", () => {
    const { detail, rejected } = mapProductDetail(envelope("product"), "2027654017032966146");
    expect(rejected).toBe(0);
    expect(detail).toMatchObject({ weightG: 500, packageWeightG: 500 });                      // "500-1000": the low end
    expect(detail.images).toHaveLength(8);
    expect(detail.variants[0]).toMatchObject({ vid: "2027654017188155394", sku: "CJSN277056301AZ", key: "1pcs", sellPrice: 19.5, weightG: 500, lengthMm: 150, widthMm: 150, heightMm: 400 });
  });
  it("carries NO stock: the product is saved with stock unknown", () => {
    const { detail } = mapProductDetail(envelope("product"), "2027654017032966146");
    expect(detail.variants.map((v) => v.inventories)).toEqual([[], []]);
  });
  it("a missing product is 'not_found', and the answer still reports points", async () => {
    const { cj } = client("product-not-found");
    const error = await cj.getProductDetail("c1", "TOKEN-aaaaaaaaaaaaaaaa", "00000000-0000-0000-0000-000000000000").then(() => null, (e: CjError) => e);
    expect(error).toMatchObject({ action: "not_found", info: { code: "1602001", points: { used: 240 } } });
  });
});
