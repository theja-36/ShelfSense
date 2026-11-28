/**
 * Mock CJ API 2.0 for local development and tests. NOT a real service: no real credentials are ever needed.
 *
 * Where its behaviour comes from. Only the "recorded" part counts as seen from real CJ.
 * @data recorded: the shapes of sign-in, wrong key (1600005), the product list (with and without category names), product
 *   details (stock null) and "product not found" (charged), from the S9a recordings; see test/fixtures/cj/.
 * @data documented: CJ's docs only, never seen for real: stock by country (mockstock), the stock lookup, webhooks and
 *   signing, product subscriptions, points, and every other error code.
 * @data invented: all products, ids, tokens, and the failure markers below.
 *
 * Behaviour is chosen by a marker inside the (fake) API key, e.g.  CJUser7@api@mockinvalid-abc123  :
 *   (default)       valid key; the same key gets the same token within a day (as CJ documents)
 *   mockinvalid     code 1600005            mocksuspended   code 1600014
 *   mockiplimit     "one ip limit 3 users, Your Ip is 203.0.113.7" (note: echoes an IP, like the real thing)
 *   mockratelimit   code 1600200 twice, then OK      mock429   HTTP 429 + pointsInfo twice, then OK
 *   mock503         HTTP 503 always          mockflaky  HTTP 503 twice, then OK
 *   mockslow        2 s delay                mockhang   never answers (until the control endpoint releases it)
 *   mockbadshape    200 OK but no accessToken
 * Markers that act on product/listV2 (the key's marker follows the token it issued):
 *   mocklistN       (e.g. mocklist503) -> see below          mocklist503   HTTP 503 on every list call
 *   mocklistflaky   HTTP 503 for the first 2 list calls      mocklistslow  each list call takes 400 ms   mocklistsnail  2.5 s (for kill -9 tests)
 *   mockquotaN      HTTP 429 "insufficient points" ONCE, on list call number N+1     mockbadpageN  page N answers 200 with an unreadable body
 *   mocktokexpire   the first list call with the issued token answers 1600001 (token invalid); a refreshed/re-issued token works
 *   mocklistempty   every list call returns zero rows         mocklistbad400  list calls answer HTTP 400 (a request CJ rejects)
 * Markers that act on product/query (hydrate), 10 points per answered call:
 *   mockdetail503    HTTP 503 on every detail call     mockdetailflaky  HTTP 503 for the first 2 detail calls
 *   mockdetailslow   400 ms per call                   mockdetailsnail  2.5 s per call (for kill -9 tests)
 *   mockgone         products numbered a multiple of 13 answer 1602001 "not found" (charged, as real CJ does)
 *   mockbaddetail    products numbered a multiple of 11 answer 200 with an unreadable body (charged)
 *   mockstock        variants carry stock by country (the shape in CJ's docs). WITHOUT it stock is null, as real CJ answered
 *   mockdetailmutate (includes stock) stock changes on every call for the same product (content hash changes)
 *   mockdetailbad400 detail calls answer HTTP 400 (a request CJ rejects)
 *   mocktokexpire    (also) the first detail call with the issued token answers 1600001
 * Address-limit faults on a connection that already works (the marker names the call that is refused):
 *   mocklistip1      the first list call answers "one ip limit 3 users" (not charged), later ones work
 *   mockdetailip1    the same for the first detail call
 *   mockipauth2      getAccessToken is refused that way twice, then OK
 *   mockcatip1       the SECOND getCategory call is refused that way (the first one validates the key)
 * product/stock/getInventoryByPid (10 points) answers in the shape of CJ's documentation; NOT yet seen for real, and the engine
 * does not call it. Only the recording script does.
 * Markers that act on webhooks and product subscriptions (webhook/set is free; subscribe / unsubscribe cost 10 per call):
 *   mockwebhookbad   webhook/set answers 1607001 (address refused)     mockwebhook503   webhook/set answers HTTP 503
 *   mocksubrefuse    products numbered a multiple of 13 land in failProductIds
 *   mocksublimit     subscribe answers 1606012 (limit reached)
 *   mocksubsnail     each subscribe call takes 2.5 s (for kill -9 tests)
 * POST /__emit {"user":"CJUser7","type":"PRODUCT","params":{...},"badSign":false} signs a message with that account's openId
 * (as CJ does) and posts it to the registered callback; answers {"status":<http status of the receiver>}.
 * The fake catalog has 250 products (MOCK-0001..MOCK-0250; every 7th is a "watch", every 5th has a video); each successful list call
 * costs 50 points and pointsInfo.usedToday grows accordingly (HTTP 429 when the points would run out).
 * Matched to real CJ (S9a): category names only with features=enable_category; createAt, supplierName, deliveryCycle, spu,
 * nowPrice and discountPriceRate are null; orderBy=3 promises no order; product/query charges a "not found".
 * Still different from real CJ, on purpose: openId is a string (real: a number); renewing gives a new access token (real
 * gave the same one while it was still valid); getCategory is empty; a keyword matches the whole title exactly.
 * Account identity (openId) is derived from the user number before "@api@", so two keys with the same number are
 * "the same CJ account". POST /__control {"reset":true} clears counters; GET /__stats shows counters (never secrets).
 */
import { createHash, createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";

export interface MockStats {
  calls: { path: string; at: number; viaBearer: boolean; viaCjHeader: boolean }[];
  getAccessTokenByUser: Record<string, number>;
  maxConcurrent: number;
}

export interface MockCj {
  url: string;
  port: number;
  stats(): MockStats;
  reset(): void;
  releaseHangs(): void;
  /** What an account has registered / subscribed (for assertions; contains the callback URL, so never served over HTTP). */
  account(user: string): MockAccount;
  /** Signs a message as CJ does and posts it to the account's registered callback. */
  emit(user: string, type: string, params: unknown, opts?: { badSign?: boolean }): Promise<number>;
  close(): Promise<void>;
}

export interface MockAccount {
  /** every webhook/set body received, in order */
  sets: Record<string, { type: string; callbackUrls: string[] }>[];
  callback: string | null;
  subscribed: string[];
  subscribeCalls: string[][];
  unsubscribeCalls: string[][];
}

const TOTAL_POINTS = 50000;
const BASE_USED = 1000;
const CATALOG_SIZE = 250;
const product = (i: number) => {
  const n = String(i).padStart(4, "0");
  const kind = i % 7 === 0 ? "Watch" : i % 3 === 0 ? "Phone case" : "Desk lamp";
  return {
    id: `MOCK-${n}`, nameEn: `${kind} model ${n}`, sku: `CJ-SKU-${n}`, spu: null, bigImage: `https://cc-west-usa.oss-us-west-1.aliyuncs.com/mock/${n}.jpg`,
    sellPrice: i % 4 === 0 ? `${(1 + (i % 9)).toFixed(2)} -- ${(3 + (i % 9)).toFixed(2)}` : (1 + (i % 9) + 0.5).toFixed(2), nowPrice: null,
    discountPriceRate: null, deliveryCycle: null, warehouseInventoryNum: 100 + i, supplierName: null,
    listedNum: i * 3, isVideo: i % 5 === 0 ? 1 : 0, saleStatus: "3", createAt: null, categoryId: `CAT-${i % 4}`,
    oneCategoryName: "Home" as string | null, twoCategoryName: (kind === "Watch" ? "Watches" : "Lighting") as string | null, threeCategoryName: "Mock" as string | null,
  };
};
const detail = (i: number, withStock: boolean, mutate: number) => {
  const n = String(i).padStart(4, "0");
  const variants = Array.from({ length: 2 + (i % 3) }, (_, k) => ({
    vid: `V-${n}-${k + 1}`, variantSku: `CJ-SKU-${n}-${k + 1}`, variantKey: ["Blue-S", "Red-M", "Green\tL", "Black-XL"][k], variantSellPrice: (1.5 + k + (i % 5)).toFixed(2),
    variantWeight: 100 + k * 10, variantLength: 120, variantWidth: 80, variantHeight: 20 + k, inventoryNum: null,
    inventories: withStock ? [
      { countryCode: "US", totalInventory: 100 + i + mutate, cjInventory: 60, factoryInventory: 40 + i },
      { countryCode: "CN", totalInventory: 500 + k, cjInventory: 300, factoryInventory: 200 + k },
    ] : null,
  }));
  return {
    pid: `MOCK-${n}`, productNameEn: `Product ${n}`, productSku: `CJ-SKU-${n}`, createrTime: "2026-01-15T00:00:00+08:00",
    productImage: JSON.stringify([1, 2, 3].map((x) => `https://cc-west-usa.oss-us-west-1.aliyuncs.com/mock/${n}-${x}.jpg`)),
    productWeight: "120.00-150.00", packingWeight: "180", description: `<p>Mock <b>product</b> ${n} &amp; more</p><script>alert(1)</script>`, variants,
  };
};
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function startMockCj(port = 0): Promise<MockCj> {
  let calls: MockStats["calls"] = [];
  let byUser: Record<string, number> = {};
  const counters = new Map<string, number>();
  const issued = new Set<string>();
  let inflight = 0;
  let maxConcurrent = 0;
  const hanging = new Set<ServerResponse>();
  let listCalls = 0;
  let listCharged = 0;
  let detailCalls = 0;
  const detailPerPid = new Map<string, number>();
  const expiredDetail = new Set<string>();
  const tokenMarker = new Map<string, string>();      // access token -> marker of the key that was issued it
  const refreshMarker = new Map<string, string>();    // refresh token -> marker
  const tokenKey = new Map<string, string>();         // access token -> api key (for once-only faults)
  const expiredOnce = new Set<string>();
  const points = () => ({ usedToday: BASE_USED + listCharged, remaining: TOTAL_POINTS - BASE_USED - listCharged, total: TOTAL_POINTS });
  let hangsReleased = false;
  const accounts = new Map<string, MockAccount>();    // by openId
  const account = (openId: string): MockAccount => {
    let a = accounts.get(openId);
    if (!a) { a = { sets: [], callback: null, subscribed: [], subscribeCalls: [], unsubscribeCalls: [] }; accounts.set(openId, a); }
    return a;
  };
  const openIdOfToken = (t: string) => { const k = tokenKey.get(t); return k ? "open-" + k.split("@api@")[0] : null; };
  let messageSeq = 0;
  const emit = async (user: string, type: string, params: unknown, opts: { badSign?: boolean } = {}): Promise<number> => {
    const openId = "open-" + user;
    const a = account(openId);
    if (!a.callback) return 0;
    const body = JSON.stringify({ messageId: `mock-${Date.now()}-${++messageSeq}`, type, messageType: "UPDATE", params });
    const sign = createHmac("sha256", opts.badSign ? "someone-else" : openId).update(body).digest("base64");
    const res = await fetch(a.callback, { method: "POST", headers: { "content-type": "application/json", sign }, body, signal: AbortSignal.timeout(3000) });
    await res.arrayBuffer();
    return res.status;
  };

  const send = (res: ServerResponse, status: number, body: unknown) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
    res.end(text);
  };
  const fail = (res: ServerResponse, code: number, message: string, status = 200, extra: Record<string, unknown> = {}) =>
    send(res, status, { code, result: false, message, data: null, requestId: "mock-" + Math.random().toString(36).slice(2, 10), ...extra });
  const ok = (res: ServerResponse, data: unknown, withPoints = true) =>
    send(res, 200, { code: 200, result: true, success: true, message: "Success", data, requestId: "mock-" + Math.random().toString(36).slice(2, 10), ...(withPoints ? { pointsInfo: points() } : {}) });
  const nth = (key: string) => { const n = (counters.get(key) ?? 0) + 1; counters.set(key, n); return n; };

  const readBody = (req: IncomingMessage) => new Promise<Record<string, unknown>>((resolve) => {
    const chunks: Buffer[] = []; let size = 0;
    req.on("data", (c: Buffer) => { size += c.length; if (size < 10_000) chunks.push(c); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || "{}")); } catch { resolve({}); } });
  });

  const tokenFor = (key: string) => "mocktok-" + sha(key + new Date().toISOString().slice(0, 10)).slice(0, 40);

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const path = (req.url ?? "").split("?")[0] ?? "";
    if (path === "/__stats") return send(res, 200, { calls: calls.length, byPath: calls.reduce<Record<string, number>>((a, c) => ((a[c.path] = (a[c.path] ?? 0) + 1), a), {}), getAccessTokenByUser: byUser, maxConcurrent });
    if (path === "/__control") {
      const b = await readBody(req);
      if (b.reset) { hangsReleased = false; calls = []; byUser = {}; counters.clear(); issued.clear(); maxConcurrent = 0; accounts.clear(); listCalls = 0; listCharged = 0; detailCalls = 0; detailPerPid.clear(); expiredDetail.clear(); tokenMarker.clear(); refreshMarker.clear(); tokenKey.clear(); expiredOnce.clear(); }
      if (b.release) { hangsReleased = true; hanging.forEach((r) => { try { r.destroy(); } catch { /* */ } }); hanging.clear(); }
      return send(res, 200, { ok: true });
    }
    if (path === "/__emit") {
      const b = await readBody(req);
      const status = await emit(String(b.user ?? ""), String(b.type ?? "PRODUCT"), b.params ?? {}, { badSign: b.badSign === true }).catch(() => -1);
      return send(res, 200, { status });
    }
    const auth = String(req.headers["authorization"] ?? "");
    calls.push({ path: path.replace("/api2.0/v1", ""), at: Date.now(), viaBearer: /^bearer /i.test(auth), viaCjHeader: typeof req.headers["cj-access-token"] === "string" });
    const body = await readBody(req);

    if (path.endsWith("/authentication/getAccessToken")) {
      const key = String(body.apiKey ?? "");
      const m = /^([A-Za-z0-9_-]+)@api@(.+)$/.exec(key);
      if (!m) return fail(res, 1600005, "APIkey is wrong, please check and try again");
      const user = m[1] as string; const marker = m[2] as string;
      byUser[user] = (byUser[user] ?? 0) + 1;
      if (marker.includes("mockinvalid")) return fail(res, 1600005, "APIkey is wrong, please check and try again");
      if (marker.includes("mocksuspended")) return fail(res, 1600014, "API has been disabled");
      if (marker.includes("mockiplimit")) return fail(res, 1600100, "one ip limit 3 users, Your Ip is 203.0.113.7");
      if (marker.includes("mockipauth2") && nth("ipa:" + key) <= 2) return fail(res, 1600100, "one ip limit 3 users, Your Ip is 203.0.113.7");
      if (marker.includes("mockratelimit") && nth("rl:" + key) <= 2) return fail(res, 1600200, "Too many requests");
      if (marker.includes("mock429") && nth("429:" + key) <= 2) return fail(res, 1600201, "insufficient points", 429, { pointsInfo: { usedToday: 50000, remaining: 0, total: 50000 } });
      if (marker.includes("mock503")) return fail(res, 5000, "upstream error", 503);
      if (marker.includes("mockflaky") && nth("fl:" + key) <= 2) return fail(res, 5000, "upstream error", 503);
      if (marker.includes("mockslow")) await new Promise((r) => setTimeout(r, 2000));
      if (marker.includes("mockhang") && !hangsReleased) { hanging.add(res); return; }                      // never answers
      if (marker.includes("mockbadshape")) return ok(res, { openId: "x", somethingElse: true });
      const access = tokenFor(key); issued.add(access); tokenMarker.set(access, marker); tokenKey.set(access, key); refreshMarker.set("mockref-" + sha("r" + key).slice(0, 40), marker + "|" + key);
      return ok(res, {
        openId: "open-" + user, accessToken: access, accessTokenExpiryDate: new Date(Date.now() + 180 * 86400e3).toISOString(),
        refreshToken: "mockref-" + sha("r" + key).slice(0, 40), refreshTokenExpiryDate: new Date(Date.now() + 180 * 86400e3).toISOString(), createDate: new Date().toISOString(),
      });
    }
    if (path.endsWith("/authentication/refreshAccessToken")) {
      const rt = String(body.refreshToken ?? "");
      if (!rt.startsWith("mockref-") || rt.includes("expired")) return fail(res, 1600003, "Refresh token is invalid");
      const access = "mocktok-" + sha("n" + rt + Date.now()).slice(0, 40); issued.add(access);
      const rm = refreshMarker.get(rt); if (rm) { const [mk, ky] = rm.split("|") as [string, string]; tokenMarker.set(access, mk); tokenKey.set(access, ky); }
      const owner = openIdOfToken(access);
      return ok(res, { ...(owner ? { openId: owner } : {}), accessToken: access, accessTokenExpiryDate: new Date(Date.now() + 180 * 86400e3).toISOString(), refreshToken: rt, refreshTokenExpiryDate: new Date(Date.now() + 180 * 86400e3).toISOString() });
    }
    if (path.endsWith("/product/getCategory")) {
      const t = String(req.headers["cj-access-token"] ?? "");
      if (!issued.has(t) && !t.startsWith("mocktok-")) return fail(res, 1600001, "Access token is invalid");
      if ((tokenMarker.get(t) ?? "").includes("mockcatip1") && nth("ipc:" + (tokenKey.get(t) ?? t)) === 2) return fail(res, 1600100, "one ip limit 3 users, Your Ip is 203.0.113.7");
      return ok(res, []);
    }
    if (path.endsWith("/product/listV2")) {
      const t = String(req.headers["cj-access-token"] ?? "");
      if (!issued.has(t) && !t.startsWith("mocktok-")) return fail(res, 1600001, "Access token is invalid");
      const marker = tokenMarker.get(t) ?? ""; const key = tokenKey.get(t) ?? t;
      listCalls++;
      if (marker.includes("mocktokexpire") && !expiredOnce.has(key)) { expiredOnce.add(key); return fail(res, 1600001, "Access token is invalid"); }
      if (marker.includes("mocklistbad400")) return fail(res, 1600400, "bad request", 400);
      if (marker.includes("mocklistip1") && nth("ipl:" + key) <= 1) return fail(res, 1600100, "one ip limit 3 users, Your Ip is 203.0.113.7");
      if (marker.includes("mocklist503")) return fail(res, 5000, "upstream error", 503);
      if (marker.includes("mocklistflaky") && listCalls <= 2) return fail(res, 5000, "upstream error", 503);
      const q = new URL(req.url ?? "", "http://x").searchParams;
      const page = Number(q.get("page") ?? "1"); const size = Math.min(100, Math.max(1, Number(q.get("size") ?? "20")));
      const quota = /mockquota(\d+)/.exec(marker);
      if (quota && listCalls === Number(quota[1]) + 1) return fail(res, 1600201, "insufficient points", 429, { pointsInfo: { usedToday: TOTAL_POINTS, remaining: 0, total: TOTAL_POINTS } });
      if (listCharged + 50 > TOTAL_POINTS - BASE_USED) return fail(res, 1600201, "insufficient points", 429, { pointsInfo: { usedToday: TOTAL_POINTS, remaining: 0, total: TOTAL_POINTS } });
      if (marker.includes("mocklistslow")) await new Promise((r) => setTimeout(r, 400));
      if (marker.includes("mocklistsnail")) await new Promise((r) => setTimeout(r, 2500));
      listCharged += 50;                                                                      // CJ charges every answered call
      const bad = /mockbadpage(\d+)/.exec(marker);
      if (bad && page === Number(bad[1])) return ok(res, { unexpected: "shape" });
      let all = Array.from({ length: CATALOG_SIZE }, (_, i) => product(i + 1));
      const kw = (q.get("keyWord") ?? "").toLowerCase();
      if (kw) all = all.filter((p) => p.nameEn.toLowerCase().includes(kw));
      const lo = q.get("startSellPrice"), hi = q.get("endSellPrice");
      if (lo) all = all.filter((p) => Number(String(p.sellPrice).split(" ")[0]) >= Number(lo));
      if (hi) all = all.filter((p) => Number(String(p.sellPrice).split(" ")[0]) <= Number(hi));
      // orderBy is accepted and ignored: real CJ's orderBy=3 was not newest first (S9a), so nothing may depend on an order
      if (marker.includes("mocklistempty")) all = [];
      const named = (q.get("features") ?? "").split(",").includes("enable_category");
      const slice = all.slice((page - 1) * size, page * size).map((p) => (named ? p : { ...p, oneCategoryName: null, twoCategoryName: null, threeCategoryName: null }));
      return ok(res, { pageSize: size, pageNumber: page, totalRecords: all.length, totalPages: Math.ceil(all.length / size), content: [{ productList: slice, keyWord: kw }] });
    }
    if (path.endsWith("/product/query")) {
      const t = String(req.headers["cj-access-token"] ?? "");
      if (!issued.has(t) && !t.startsWith("mocktok-")) return fail(res, 1600001, "Access token is invalid");
      const marker = tokenMarker.get(t) ?? ""; const key = tokenKey.get(t) ?? t;
      detailCalls++;
      if (marker.includes("mocktokexpire") && !expiredDetail.has(key)) { expiredDetail.add(key); return fail(res, 1600001, "Access token is invalid"); }
      if (marker.includes("mockdetailbad400")) return fail(res, 1600400, "bad request", 400);
      if (marker.includes("mockdetailip1") && nth("ipd:" + key) <= 1) return fail(res, 1600100, "one ip limit 3 users, Your Ip is 203.0.113.7");
      if (marker.includes("mockdetail503")) return fail(res, 5000, "upstream error", 503);
      if (marker.includes("mockdetailflaky") && detailCalls <= 2) return fail(res, 5000, "upstream error", 503);
      const pid = new URL(req.url ?? "", "http://x").searchParams.get("pid") ?? "";
      const m = /^MOCK-(\d{4})$/.exec(pid); const i = m ? Number(m[1]) : 0;
      if (listCharged + 10 > TOTAL_POINTS - BASE_USED) return fail(res, 1600201, "insufficient points", 429, { pointsInfo: { usedToday: TOTAL_POINTS, remaining: 0, total: TOTAL_POINTS } });
      if (!i || i > CATALOG_SIZE || (marker.includes("mockgone") && i % 13 === 0)) {
        listCharged += 10;                                                                    // real CJ charges a "not found" too
        return fail(res, 1602001, `Product not found: pid:${pid.slice(0, 64)}`, 200, { success: false, pointsInfo: points() });
      }
      if (marker.includes("mockdetailslow")) await new Promise((r) => setTimeout(r, 400));
      if (marker.includes("mockdetailsnail")) await new Promise((r) => setTimeout(r, 2500));
      listCharged += 10;                                                                      // CJ charges every answered call
      const seen = (detailPerPid.get(pid) ?? 0) + 1; detailPerPid.set(pid, seen);
      if (marker.includes("mockbaddetail") && i % 11 === 0) return ok(res, { unexpected: "shape" });
      const mutate = marker.includes("mockdetailmutate");
      return ok(res, detail(i, mutate || marker.includes("mockstock"), mutate ? seen : 0));
    }
    if (path.endsWith("/product/stock/getInventoryByPid")) {
      const t = String(req.headers["cj-access-token"] ?? "");
      if (!issued.has(t) && !t.startsWith("mocktok-")) return fail(res, 1600001, "Access token is invalid");
      const pid = new URL(req.url ?? "", "http://x").searchParams.get("pid") ?? "";
      if (listCharged + 10 > TOTAL_POINTS - BASE_USED) return fail(res, 1600201, "insufficient points", 429, { pointsInfo: { usedToday: TOTAL_POINTS, remaining: 0, total: TOTAL_POINTS } });
      listCharged += 10;
      if (!/^(MOCK-\d{4}|\d{19})$/.test(pid)) return fail(res, 1602001, "Product not found", 200, { success: false, pointsInfo: points() });
      return ok(res, {
        inventories: [{ areaEn: "US Warehouse", areaId: 2, countryCode: "US", totalInventoryNum: 100, cjInventoryNum: 60, factoryInventoryNum: 40, countryNameEn: "US Warehouse", stock: null }],
        variantInventories: [{ vid: "V-0001-1", inventory: [{ countryCode: "US", totalInventory: 100, cjInventory: 60, factoryInventory: 40, verifiedWarehouse: 1, stock: null }] }],
      });
    }
    if (path.endsWith("/webhook/set") || path.endsWith("/webhook/product/subscribe") || path.endsWith("/webhook/product/unsubscribe")) {
      const t = String(req.headers["cj-access-token"] ?? "");
      const openId = openIdOfToken(t);
      if (!openId) return fail(res, 1600001, "Access token is invalid");
      const marker = tokenMarker.get(t) ?? "";
      const a = account(openId);
      if (path.endsWith("/webhook/set")) {
        if (marker.includes("mockwebhookbad")) return fail(res, 1607001, "callback url is not allowed");
        if (marker.includes("mockwebhook503")) return fail(res, 5000, "upstream error", 503);
        const topics = body as MockAccount["sets"][number];
        a.sets.push(topics);
        const first = Object.values(topics)[0];
        a.callback = first?.type === "ENABLE" ? (first.callbackUrls[0] ?? null) : null;
        return ok(res, true);
      }
      const ids = Array.isArray(body.productIds) ? (body.productIds as string[]) : [];
      if (!ids.length || ids.length > 100 || "subscribeAll" in body) return fail(res, 1600400, "bad request", 400);
      if (listCharged + 10 > TOTAL_POINTS - BASE_USED) return fail(res, 1600201, "insufficient points", 429, { pointsInfo: { usedToday: TOTAL_POINTS, remaining: 0, total: TOTAL_POINTS } });
      if (path.endsWith("/unsubscribe")) {
        listCharged += 10; a.unsubscribeCalls.push(ids);
        a.subscribed = a.subscribed.filter((p) => !ids.includes(p));
        return ok(res, true);
      }
      if (marker.includes("mocksublimit")) return fail(res, 1606012, "subscription limit reached");
      if (marker.includes("mocksubsnail")) await new Promise((r) => setTimeout(r, 2500));
      listCharged += 10; a.subscribeCalls.push(ids);
      const refused = marker.includes("mocksubrefuse") ? ids.filter((p) => Number(p.slice(-4)) % 13 === 0) : [];
      const accepted = ids.filter((p) => !refused.includes(p));
      a.subscribed = [...new Set([...a.subscribed, ...accepted])];
      return ok(res, { successProductIds: accepted, failProductIds: refused, subscribeAll: false });
    }
    return fail(res, 404001, "Not found", 404);
  }

  const server: Server = createServer((req, res) => {
    inflight++; maxConcurrent = Math.max(maxConcurrent, inflight);
    res.on("close", () => { inflight--; });
    handle(req, res).catch(() => { try { fail(res, 500000, "mock error", 500); } catch { /* */ } });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const actual = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${actual}/api2.0/v1`, port: actual,
    stats: () => ({ calls, getAccessTokenByUser: byUser, maxConcurrent }),
    reset: () => { hangsReleased = false; calls = []; byUser = {}; counters.clear(); issued.clear(); maxConcurrent = 0; accounts.clear(); listCalls = 0; listCharged = 0; detailCalls = 0; detailPerPid.clear(); expiredDetail.clear(); tokenMarker.clear(); refreshMarker.clear(); tokenKey.clear(); expiredOnce.clear(); },
    account: (user: string) => account("open-" + user),
    emit,
    releaseHangs: () => { hangsReleased = true; hanging.forEach((r) => { try { r.destroy(); } catch { /* */ } }); hanging.clear(); },
    close: () => new Promise<void>((resolve) => { hanging.forEach((r) => { try { r.destroy(); } catch { /* */ } }); server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

// `npm run mock-cj` -> listens on 127.0.0.1:8899
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.MOCK_CJ_PORT ?? 8899);
  startMockCj(port).then((m) => console.log(`mock CJ listening on ${m.url}  (stats: http://127.0.0.1:${m.port}/__stats)`));
}
