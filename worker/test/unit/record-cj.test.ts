/** S9a: the recording script, run against the mock CJ and against answers shaped like CJ's documentation. Nothing leaves this machine. */
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POINT_CAP, SECOND_POINT_CAP, STOCK_PIDS, firstCategoryId, listedAtFromId, openIdForm, orderOf, recordCj, secretsIn } from "../../scripts/record-cj-lib.js";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import { FakeClock } from "./helpers.js";

const KEY = "CJUser7@api@CANARYKEYabcdef0123456789";
let mock: MockCj;
let out: string;
beforeAll(async () => { mock = await startMockCj(0); });
afterAll(async () => { await mock.close(); });
beforeEach(async () => { mock.reset(); out = await mkdtemp(join(tmpdir(), "cj-rec-")); });
afterEach(async () => { await rm(out, { recursive: true, force: true }); });

const said: string[] = [];
const run = (over: Partial<Parameters<typeof recordCj>[0]> = {}) => recordCj({ apiKey: KEY, baseUrl: mock.url, outDir: out, say: (l) => said.push(l), clock: new FakeClock(), ...over });
const allText = async () => (await Promise.all((await readdir(out)).map((f) => readFile(join(out, f), "utf8")))).join("\n") + said.join("\n");
const file = async (name: string) => JSON.parse(await readFile(join(out, name), "utf8"));

describe("against the mock CJ", () => {
  it("records every call, saves no key, token or account id, and calls nothing that changes the account", async () => {
    const seen: string[] = [];
    const spy = (async (url: string, init?: RequestInit) => {
      const res = await fetch(url, init);
      const copy = (await res.clone().json()) as { data?: Record<string, unknown> };
      for (const k of ["accessToken", "refreshToken", "openId"]) if (typeof copy.data?.[k] === "string") seen.push(copy.data[k] as string);
      return res;
    }) as typeof fetch;
    const r = await run({ fetch: spy });

    expect(r.ok).toBe(true);
    const text = await allText();
    expect(seen.length).toBeGreaterThanOrEqual(5);
    for (const secret of [KEY, "CANARYKEY", "CJUser7", ...seen]) expect(text).not.toContain(secret);

    const paths = mock.stats().calls.map((c) => c.path);
    expect(paths.filter((p) => /logout|webhook|order|shopping/i.test(p))).toEqual([]);
    expect(mock.stats().calls.some((c) => c.viaBearer)).toBe(false);
    // 3 searches (the mock has no categories, so none by category) + 3 products + 1 missing product
    expect(r.pointsPlanned).toBe(3 * 50 + 4 * 10);
    expect(paths.filter((p) => p === "/product/listV2")).toHaveLength(3);
    expect(paths.filter((p) => p === "/product/query")).toHaveLength(4);

    // expiry dates survive: they are not secrets and the engine reads them
    const auth = await file("01-sign-in.json");
    expect(Date.parse(auth.body.data.accessTokenExpiryDate)).toBeGreaterThan(Date.now());
    expect(auth.body.data.accessToken).toBe("recorded-accessToken-000000000000");
    expect(auth.body.pointsInfo.total).toBe(50_000);

    expect(r.report).toContain("creation time present on 0/20; order: not enough rows");   // null, as real CJ sends it
    expect(r.report).toContain("skipped: no third-level category id found");
    expect(r.report).toContain("engine read 20 rows, rejected 0");
    expect(r.report).toContain('engine treats it as "not_found"');
    expect(r.report).not.toContain("ENGINE COULD NOT READ IT");   // a refusal from CJ is not a reading problem
    expect(r.report).toContain("same access token as sign-in");
  });

  it("a rejected key stops after the first call", async () => {
    const r = await run({ apiKey: "CJUser7@api@mockinvalid-CANARYKEY" });
    expect(r.ok).toBe(false);
    expect(r.pointsPlanned).toBe(0);
    expect(mock.stats().calls).toHaveLength(1);
    expect(r.report).toContain('engine treats it as "invalid_credentials"');
    expect(r.stopped).toContain("wrong or not authorized");
    expect(r.stopped).toContain("(CJ code 1600005)");
    expect(await allText()).not.toContain("CANARYKEY");
  });

  it("once CJ says the points are used up, no further paid call is made", async () => {
    const r = await run({ apiKey: "CJUser7@api@mockquota0-CANARYKEY" });
    const paths = mock.stats().calls.map((c) => c.path);
    expect(paths.filter((p) => p === "/product/listV2")).toHaveLength(1);
    expect(paths.filter((p) => p === "/product/query")).toHaveLength(0);
    expect(r.report).toContain("skipped: CJ said the points are used up");
  });
});

// ───────────────────────────── answers shaped like CJ's documentation ─────────────────────────────

const OPEN_ID = "12345678901234567891";                 // 20 digits, as documented: too long for a JSON number
const ACCESS = "REALSHAPE-ACCESS-aaaaaaaaaaaaaaaa";
const REFRESH = "REALSHAPE-REFRESH-bbbbbbbbbbbbbbbb";

function documented(o: { chargePerSearch?: number; tokenField?: string } = {}) {
  const paths: string[] = [];
  let used = 700;
  const send = (data: unknown, extra: Record<string, unknown> = {}) => new Response(
    JSON.stringify({ code: 200, result: true, success: true, message: "Success", data, requestId: "REQ-SECRET-1", pointsInfo: { usedToday: used, remaining: 61_300 - used, total: 61_300 }, ...extra }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
  const row = (id: string, more: Record<string, unknown> = {}) => ({
    id, nameEn: "Desk lamp " + id, sellPrice: "11.85", createAt: 1_700_000_000_000 - Number(id.slice(-1)) * 1000, supplierName: "Real Supplier Ltd", myProduct: true, isCollect: 1, authorityStatus: "1", bigImage: "https://cf.cjdropshipping.com/a.jpg", ...more,
  });
  const f = (async (url: string) => {
    const u = new URL(url);
    paths.push(u.pathname.replace("/api2.0/v1", "") + u.search);
    if (u.pathname.endsWith("/getAccessToken")) {
      const body = JSON.stringify({ code: 200, result: true, data: { openId: 0, [o.tokenField ?? "accessToken"]: ACCESS, accessTokenExpiryDate: "2027-04-22T22:33:41+08:00", refreshToken: REFRESH, refreshTokenExpiryDate: "2027-04-22T22:33:41+08:00" } });
      return new Response(body.replace('"openId":0', `"openId":${OPEN_ID}`), { status: 200 });
    }
    if (u.pathname.endsWith("/refreshAccessToken")) return send({ accessToken: ACCESS, refreshToken: REFRESH });
    if (u.pathname.endsWith("/getCategory")) return send([{ categoryFirstName: "Home", categoryFirstList: [{ categorySecondName: "Lighting", categorySecondList: [{ categoryId: "CAT-3RD", categoryName: "Lamps" }] }] }]);
    if (u.pathname.endsWith("/listV2")) {
      used += o.chargePerSearch ?? 50;
      return send({ pageNumber: 1, totalRecords: 3, content: [{ productList: [row("P-1", { threeCategoryName: null }), row("P-2", { authorityStatus: "0", nameEn: "PRIVATE SOURCED THING" }), row("P-3", { threeCategoryName: "Lamps" })] }] });
    }
    used += 10;
    if (u.pathname.endsWith("/getInventoryByPid")) return send({
      inventories: [{ areaEn: "China Warehouse", countryCode: "CN", totalInventoryNum: 900 }, { areaEn: "US Warehouse", countryCode: "US", totalInventoryNum: 36 }],
      variantInventories: [{ vid: "V-1", inventory: [{ countryCode: "US", totalInventory: 36, cjInventory: 36, factoryInventory: 0 }] }, { vid: "V-2", inventory: [] }],
    });
    const pid = u.searchParams.get("pid")!;
    if (pid.startsWith("00000000")) return new Response(JSON.stringify({ code: 1602001, result: false, message: `Product not found. Your Ip is 203.0.113.7, mail owner@example.com, ${ACCESS}. Used today: 777, Remaining: 888` }), { status: 200 });
    return send({ pid, userName: "Jane Example", userId: 998877665, productNameEn: "Lamp", productImageSet: ["https://cf.cjdropshipping.com/a.jpg"], productWeight: "1500.0", createrTime: "2019-12-24T01:06:37+08:00", variants: [{ vid: "V-1", variantSellPrice: 58.09, inventories: [{ countryCode: "CN", totalInventory: 5 }] }] });
  }) as unknown as typeof fetch;
  return { f, paths };
}

describe("answers shaped like CJ's documentation", () => {
  const BASE = "http://127.0.0.1:1/api2.0/v1";           // never dialled: the fetch is a stand-in

  it("keeps a long numeric account id, private products and account details out of the files", async () => {
    const d = documented();
    const r = await run({ baseUrl: BASE, fetch: d.f });
    const text = await allText();
    for (const secret of [OPEN_ID, "1234567890123456", ACCESS, REFRESH, "CANARYKEY", "PRIVATE SOURCED THING", "Real Supplier Ltd", "REQ-SECRET-1", "203.0.113.7", "owner@example.com", "61300", "Used today: 777", "Remaining: 888", "Jane Example", "998877665"]) expect(text).not.toContain(secret);
    expect(r.report).toContain("openId: number with 20 digits; IS CHANGED BY JSON PARSING");
    expect(r.report).toContain("Rows visible only to this account and left out of the files: 4.");          // one in each of the 4 searches
    expect(r.report).toContain("createTime absent, createrTime present");
    expect(r.report).toContain("category names present on 1/3");                          // a null name is not a name
    const search = (await file("05-search-filtered.json")).body.data.content[0].productList;
    expect(search).toHaveLength(2);
    expect(search[0]).toMatchObject({ supplierName: "Supplier", myProduct: false, isCollect: 0, sellPrice: "11.85" });
    // the private product is never looked up either
    expect(d.paths.filter((p) => p.includes("pid=P-2"))).toEqual([]);
    // category search happens when CJ has categories; every search asks for category names, once, as the engine does
    expect(d.paths.filter((p) => p.startsWith("/product/listV2"))).toHaveLength(4);
    expect(d.paths.filter((p) => p.split("features=enable_category").length === 2)).toHaveLength(4);
    expect(r.pointsPlanned).toBe(4 * 50 + 3 * 10);       // only two public products here, plus the missing one
    expect(r.pointsPlanned).toBeLessThanOrEqual(POINT_CAP);
  });

  it("stops paying when CJ's own counter shows calls cost more than documented", async () => {
    const d = documented({ chargePerSearch: 150 });
    const r = await run({ baseUrl: BASE, fetch: d.f });
    expect(d.paths.filter((p) => p.startsWith("/product/listV2"))).toHaveLength(2);
    expect(d.paths.filter((p) => p.startsWith("/product/query"))).toHaveLength(0);
    expect(r.report).toContain("skipped: would pass the cap");
  });

  it("a sign-in answer the engine cannot read still has its tokens removed", async () => {
    const d = documented({ tokenField: "access_token" });
    const r = await run({ baseUrl: BASE, fetch: d.f });
    expect(r.ok).toBe(false);
    expect(d.paths).toHaveLength(1);
    const text = await allText();
    for (const secret of [OPEN_ID, ACCESS, REFRESH]) expect(text).not.toContain(secret);
  });
});

describe("the second recording: stock and new products", () => {
  const BASE = "http://127.0.0.1:1/api2.0/v1";           // never dialled: the fetch is a stand-in

  it("makes only these calls, and stays at 170 points", async () => {
    const r = await run({ set: "second" });
    expect(r.ok).toBe(true);
    expect(r.pointsPlanned).toBe(2 * 10 + 3 * 50);
    expect(r.pointsPlanned).toBeLessThanOrEqual(SECOND_POINT_CAP);
    expect(mock.stats().calls.map((c) => c.path)).toEqual([
      "/authentication/getAccessToken",                   // no renewal and no category call this time
      "/product/stock/getInventoryByPid", "/product/stock/getInventoryByPid",
      "/product/listV2", "/product/listV2", "/product/listV2",
    ]);
    expect(r.files.sort()).toEqual(["01-sign-in.json", "11-stock-1.json", "11-stock-2.json", "12-search-listed-since.json", "13-search-new-products.json", "14-search-one-nonsense-word.json", "report.md"]);
    expect(r.report).toContain("second recording");
    expect(r.report).toContain("of a 200 cap");
    expect(await allText()).not.toContain("CANARYKEY");
  });

  it("asks for exactly the documented parameters and reports what stock came back", async () => {
    const d = documented();
    const before = Date.now();
    const r = await run({ baseUrl: BASE, fetch: d.f, set: "second" });
    expect(d.paths.slice(1, 3)).toEqual(STOCK_PIDS.map((pid) => `/product/stock/getInventoryByPid?pid=${pid}`));
    const searches = d.paths.slice(3).map((p) => new URLSearchParams(p.split("?")[1]));
    expect(Object.fromEntries(searches[0]!)).toMatchObject({ keyWord: "lamp", orderBy: "3", sort: "desc", features: "enable_category" });
    const since = Number(searches[0]!.get("timeStart"));
    expect(before - since).toBeGreaterThan(29 * 86_400_000);
    expect(before - since).toBeLessThan(31 * 86_400_000);
    expect(searches[0]!.get("productFlag")).toBeNull();
    expect(searches[1]!.get("productFlag")).toBe("1");
    expect(searches[1]!.get("timeStart")).toBeNull();          // the extras of one call never carry into the next
    expect([...searches[2]!.keys()].sort()).toEqual(["features", "keyWord", "page", "size"]);
    expect(searches[2]!.get("keyWord")).not.toContain("-");
    expect(r.report).toContain("by country: CN 900, US 36");
    expect(r.report).toContain("variant stock: 2 variants, 1 with at least one country; fields: countryCode, totalInventory, cjInventory, factoryInventory");
    const text = await allText();
    for (const secret of [OPEN_ID, ACCESS, REFRESH, "CANARYKEY", "PRIVATE SOURCED THING", "Real Supplier Ltd"]) expect(text).not.toContain(secret);
    expect((await file("11-stock-1.json")).body.data.inventories).toHaveLength(2);
  });

  it("stops paying when CJ's own counter shows calls cost more than documented", async () => {
    const d = documented({ chargePerSearch: 150 });
    const r = await run({ baseUrl: BASE, fetch: d.f, set: "second" });
    expect(d.paths.filter((p) => p.startsWith("/product/listV2"))).toHaveLength(1);
    expect(r.report).toContain("skipped: would pass the cap");
  });
});

describe("helpers", () => {
  it("reads a listing date from the ids that carry one", () => {
    const now = Date.parse("2026-11-27T00:00:00Z");
    expect(new Date(listedAtFromId("2027654017032966146", now)!).toISOString().slice(0, 10)).toBe("2026-02-28");   // snowflake: matches createrTime
    expect(new Date(listedAtFromId("1375312273995862016", now)!).getUTCFullYear()).toBe(2021);
    expect(new Date(listedAtFromId("2505201234571617500", now)!).toISOString()).toBe("2025-05-20T12:34:57.000Z");   // date prefix
    expect(listedAtFromId("0DC4DF6F-4EC5-47DF-B20D-863ADF69319F", now)).toBeUndefined();
    expect(listedAtFromId("9999999999999999999", now)).toBeUndefined();
  });
  it("reads the form of openId from the text as sent", () => {
    expect(openIdForm('{"openId":123456789}')).toEqual({ kind: "number", digits: 9, survivesParsing: true });
    expect(openIdForm(`{"openId": ${OPEN_ID}}`)).toMatchObject({ digits: 20, survivesParsing: false });
    expect(openIdForm('{"openId":"abc"}')).toEqual({ kind: "string", survivesParsing: true });
    expect(openIdForm("{}").kind).toBe("absent");
  });
  it("finds account values but not expiry dates", () => {
    expect(secretsIn(`{"openId":${OPEN_ID},"accessToken":"a-token","accessTokenExpiryDate":"2027-01-01","refresh_token":"r-token"}`)).toEqual([OPEN_ID, "a-token", "r-token"]);
  });
  it("names the order of creation times", () => {
    expect(orderOf([3, 2, 1])).toBe("newest first");
    expect(orderOf([1, 2, 3])).toBe("oldest first");
    expect(orderOf([1, 3, 2])).toBe("not ordered");
    expect(orderOf([2, 2])).toBe("not ordered");
    expect(orderOf([1])).toBe("not enough rows");
  });
  it("takes the first third-level category", () => {
    expect(firstCategoryId([{ categoryFirstList: [{ categorySecondList: [] }, { categorySecondList: [{ categoryId: "X" }] }] }])).toBe("X");
    expect(firstCategoryId([])).toBeUndefined();
  });
});
