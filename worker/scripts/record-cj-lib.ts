/**
 * S9a: records what the REAL CJ API answers to a small set of read-only calls, so the engine's assumptions can be checked.
 * The user runs it on their own computer. The API key and tokens stay in memory: they are never written, printed or sent
 * anywhere except to CJ. Requests go through the engine's own CjClient, so they are the requests the engine really makes.
 *
 * Never called: logout (would sign the user's other tools out), webhooks and subscriptions (could overwrite their settings),
 * orders, or anything that changes the account.
 *
 * Two sets of calls. "first": does what the engine assumes hold? "second": what the first one left open, namely CJ's separate
 * stock call and the ways its documentation offers to find newly listed products.
 */
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CjClient } from "../src/cj/client.js";
import { CjError, SAFE_MESSAGE, type CjAction } from "../src/cj/errors.js";
import { EnvelopeSchema, LIST_V2_POINTS, PRODUCT_QUERY_POINTS, ShapeError, extractPoints, mapListV2, mapProductDetail, type ListQuery } from "../src/cj/schemas.js";
import { CjLimiter, systemClock, type Clock } from "../src/limits/rate-limiter.js";
import type { Log } from "../src/log.js";

export const POINT_CAP = 300;
export const SECOND_POINT_CAP = 200;
export const NO_SUCH_PID = "00000000-0000-0000-0000-000000000000";
/** Two public products from the first recording, both found by its "ships to US" search and both showing stock there. */
export const STOCK_PIDS = ["2027654017032966146", "1468440297624178688"] as const;
const STOCK_POINTS = 10;                                 // CJ's points table: product/stock/getInventoryByPid
const LISTED_WITHIN_DAYS = 30;
const ONE_NONSENSE_WORD = "qzxvkjwqpfzz";                // no hyphens: CJ split the first run's nonsense into words
const NO_SUCH_WORD = "zzqxv-no-such-product-91731";
const CONN = "record";                                   // only a rate-limiter bucket name

// ───────────────────────────── keeping the account out of the files ─────────────────────────────

const AUTH_FIELDS = /^(accessToken|refreshToken|openId|apiKey)$/i;
const PERSONAL_FIELDS = /token|openid|secret|password|e-?mail|phone|mobile|address$|user_?id|user_?name|account_?(id|name)|api_?key/i;
const DATE_FIELDS = /(Date|Time)$/;                      // "accessTokenExpiryDate" is a date, not a token
const BALANCE = /(used today|remaining)(\s*:\s*)\d+/gi;   // CJ's "out of points" message spells out the balance
const FLAGS_ABOUT_THIS_ACCOUNT: Record<string, unknown> = { myProduct: false, isCollect: 0, isList: 0, syncListedProductStatus: "0" };
const IP = /\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:[0-9a-fA-F]{1,4}:){4,7}[0-9a-fA-F]{1,4}/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const MAX_STRING = 4_000;

export interface Scrubbed { value: unknown; privateRowsDropped: number }

/**
 * Account values CJ sent back, read from the raw sign-in / renew answer. Does not depend on the engine having understood
 * the answer, and a long numeric id is taken from the text exactly as sent.
 */
export function secretsIn(rawBody: string): string[] {
  return [...rawBody.matchAll(/"(?:openId|apiKey|[A-Za-z_]*[Tt]oken)"\s*:\s*(?:"([^"]+)"|(\d+))/g)].map((m) => m[1] ?? m[2]!);
}

/** The strings that must not appear in any file: the key and its halves, both tokens, the account id. */
export function secretStrings(values: (string | undefined)[]): string[] {
  const out = new Set<string>();
  for (const v of values) {
    if (!v) continue;
    if (v.length >= 6) out.add(v);
    if (v.includes("@api@")) for (const part of v.split("@api@")) if (part.length >= 6) out.add(part);
  }
  return [...out].sort((a, b) => b.length - a.length);     // longest first, so a whole value goes before its parts
}

/** Visible to this account only (for example products CJ sourced for the user). */
const isPrivateRow = (v: unknown): boolean => {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return String(r.authorityStatus ?? "") === "0" || String(r.isAut ?? "") === "1";
};

/** Replaces values but keeps their TYPE, so a recording can still stand in for CJ in a test. */
export function sanitize(body: unknown, secrets: string[], pointsSoFar: number): Scrubbed {
  let dropped = 0;
  const text = (s: string) => {
    let r = s;
    for (const v of secrets) r = r.split(v).join("[removed]");
    r = r.replace(IP, "[ip]").replace(EMAIL, "[email]").replace(BALANCE, "$1$2[removed]");
    return r.length > MAX_STRING ? r.slice(0, MAX_STRING) : r;
  };
  const walk = (v: unknown, key: string, depth: number): unknown => {
    if (depth > 12) return "[too deep]";
    if (key === "requestId" && typeof v === "string") return "recorded-request-id";
    if (AUTH_FIELDS.test(key) && (typeof v === "string" || typeof v === "number")) return typeof v === "number" ? 1000000001 : `recorded-${key}-000000000000`;
    if (PERSONAL_FIELDS.test(key) && !DATE_FIELDS.test(key) && (typeof v === "string" || typeof v === "number")) return typeof v === "number" ? 0 : "[removed]";
    if (key in FLAGS_ABOUT_THIS_ACCOUNT && v !== null && v !== undefined) return FLAGS_ABOUT_THIS_ACCOUNT[key];
    if ((key === "supplierName" || key === "supplierId") && typeof v === "string" && v !== "") return key === "supplierName" ? "Supplier" : "supplier-id";
    if (key === "pointsInfo" && v && typeof v === "object") {
      // the daily total reveals the account's order volume; keep the field names and types, not the numbers
      const o = v as Record<string, unknown>;
      const as = (orig: unknown, n: number) => (typeof orig === "string" ? String(n) : n);
      return Object.fromEntries(Object.keys(o).map((k) => [k, k === "total" ? as(o[k], 50_000) : k === "remaining" ? as(o[k], 50_000 - pointsSoFar) : k === "usedToday" ? as(o[k], pointsSoFar) : "[removed]"]));
    }
    if (typeof v === "string") return text(v);
    if (typeof v === "number" && secrets.some((x) => String(v).includes(x))) return 0;
    if (Array.isArray(v)) {
      const kept = v.filter((x) => !isPrivateRow(x));
      dropped += v.length - kept.length;
      return kept.map((x) => walk(x, key, depth + 1));
    }
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [text(k), walk(x, k, depth + 1)]));
    return v;
  };
  return { value: walk(body, "", 0), privateRowsDropped: dropped };
}

/** The engine reads openId from JSON. A numeric id above 2^53 would be silently rounded, and webhook signatures would fail. */
export function openIdForm(rawBody: string): { kind: "string" | "number" | "absent"; digits?: number; survivesParsing: boolean } {
  const n = /"openId"\s*:\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(rawBody);
  if (n) return { kind: "number", digits: n[1]!.replace(/\D/g, "").length, survivesParsing: String(Number(n[1])) === n[1] };
  if (/"openId"\s*:\s*"/.test(rawBody)) return { kind: "string", survivesParsing: true };
  return { kind: "absent", survivesParsing: true };
}

export function orderOf(values: number[]): "newest first" | "oldest first" | "not ordered" | "not enough rows" {
  if (values.length < 2) return "not enough rows";
  const down = values.every((v, i) => i === 0 || v <= values[i - 1]!);
  const up = values.every((v, i) => i === 0 || v >= values[i - 1]!);
  return down === up ? "not ordered" : down ? "newest first" : "oldest first";
}

// ───────────────────────────── reading an answer for the report (no values from the account) ─────────────────────────────

/**
 * When a product was listed, read from its id. CJ's search sends no creation date, but two of its id formats carry one: a
 * 19-digit "snowflake" (checked against a variant's createTime in the first recording) and a yyMMddHHmmss prefix. A UUID
 * carries none.
 */
export function listedAtFromId(id: string, now = Date.now()): number | undefined {
  if (!/^\d{19}$/.test(id)) return undefined;
  const plausible = (t: number) => t >= Date.UTC(2015, 0, 1) && t <= now + 86_400_000;
  const snowflake = Number(BigInt(id) >> 22n) + 1_288_834_974_657;
  if (plausible(snowflake)) return snowflake;
  const m = /^(\d\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])([01]\d|2[0-3])([0-5]\d)([0-5]\d)/.exec(id);
  if (!m) return undefined;
  const t = Date.UTC(2000 + Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  return plausible(t) ? t : undefined;
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const objects = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);

function describeStock(json: unknown): string[] {
  const data = (json as { data?: unknown } | undefined)?.data;
  if (!data || typeof data !== "object") return [`data: ${data === null ? "null" : typeof data}`];
  if (Array.isArray(data)) return [`data: list of ${data.length}; first entry keys: ${Object.keys(objects(data)[0] ?? {}).join(", ") || "none"}`];
  const d = data as Record<string, unknown>;
  const whole = objects(d.inventories);
  const variants = objects(d.variantInventories);
  const lines = variants.flatMap((v) => objects(v.inventory));
  return [
    `data keys: ${Object.keys(d).join(", ")}`,
    `product stock: ${whole.length} warehouse countries${whole.length ? `; fields: ${Object.keys(whole[0]!).join(", ")}` : ""}`,
    ...(whole.length ? [`by country: ${whole.slice(0, 8).map((w) => `${String(w.countryCode)} ${String(w.totalInventoryNum)}`).join(", ")}`] : []),
    `variant stock: ${variants.length} variants, ${variants.filter((v) => objects(v.inventory).length).length} with at least one country${lines.length ? `; fields: ${Object.keys(lines[0]!).join(", ")}` : ""}`,
  ];
}

function listRows(data: unknown): Record<string, unknown>[] {
  const d = data as { content?: unknown };
  const lists = Array.isArray(d?.content) ? d.content.flatMap((c) => ((c as { productList?: unknown })?.productList as unknown[]) ?? []) : [];
  const rows = lists.length ? lists : Array.isArray(data) ? data : [];
  return rows.filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
}

const filled = (rows: object[], field: string) => rows.filter((r) => (r as Record<string, unknown>)[field] != null && (r as Record<string, unknown>)[field] !== "").length;

function describeList(json: unknown, since?: number): string[] {
  const env = EnvelopeSchema.safeParse(json);
  if (!env.success) return ["The answer is not the usual CJ envelope."];
  const data = env.data.data as Record<string, unknown> | undefined;
  const out = [`data keys: ${data && typeof data === "object" ? Object.keys(data).join(", ") : typeof data}`];
  const content = (data as { content?: unknown } | undefined)?.content;
  out.push(`content: ${Array.isArray(content) ? `${content.length} entries` : typeof content}`);
  const raw = listRows(env.data.data);
  try {
    const page = mapListV2(env.data);
    out.push(`engine read ${page.rows.length} rows, rejected ${page.rejected}, total ${page.total ?? "not found"}`);
    const fields = ["sku", "spu", "categoryId", "categoryPath", "image", "sellPriceMin", "nowPrice", "discountRate", "supplier", "listedCount", "deliveryCycle", "isVideo", "cjStatus"];
    if (page.rows.length) out.push("fields filled: " + fields.map((f) => `${f} ${filled(page.rows, f)}/${page.rows.length}`).join(", "));
  } catch (e) {
    out.push(`ENGINE COULD NOT READ IT: ${e instanceof ShapeError ? e.detail : "unexpected error"}`);
  }
  if (raw.length) {
    out.push(`row keys: ${Object.keys(raw[0]!).join(", ")}`);
    const created = raw.map((r) => Number(r.createAt ?? r.createTime)).filter((n) => Number.isFinite(n) && n > 0);
    out.push(`creation time present on ${created.length}/${raw.length}; order: ${orderOf(created)}`);
    out.push(`category names present on ${filled(raw, "threeCategoryName")}/${raw.length}`);
    const cycles = [...new Set(raw.map((r) => String(r.deliveryCycle ?? "")))].filter(Boolean).slice(0, 6);
    out.push(`deliveryCycle values seen: ${cycles.join(" | ") || "none"}`);
    out.push(`productType values seen: ${[...new Set(raw.map((r) => `${typeof r.productType} ${String(r.productType)}`))].slice(0, 5).join(" | ")}`);
    const listed = raw.map((r) => listedAtFromId(String(r.id ?? r.pid ?? ""))).filter((t): t is number => t !== undefined);
    out.push(`listing dates read from ids: ${listed.length}/${raw.length}${listed.length ? `; ${day(Math.min(...listed))} to ${day(Math.max(...listed))}; order: ${orderOf(listed)}` : ""}`);
    if (since !== undefined && listed.length) out.push(`listed since ${day(since)}: ${listed.filter((t) => t >= since).length}/${listed.length}`);
  }
  return out;
}

function describeDetail(json: unknown, pid: string): string[] {
  const env = EnvelopeSchema.safeParse(json);
  if (!env.success) return ["The answer is not the usual CJ envelope."];
  const data = (env.data.data ?? {}) as Record<string, unknown>;
  const out = [`data keys: ${Object.keys(data).join(", ")}`];
  try {
    const { detail, rejected } = mapProductDetail(env.data, pid);
    const v = detail.variants;
    out.push(`engine read ${v.length} variants (rejected ${rejected}), ${detail.images.length} images, weight ${detail.weightG ?? "none"}, packed weight ${detail.packageWeightG ?? "none"}, description ${detail.description ? "yes" : "no"}`);
    if (v.length) out.push("variant fields filled: " + ["sku", "key", "sellPrice", "weightG", "lengthMm", "widthMm", "heightMm"].map((f) => `${f} ${filled(v, f)}/${v.length}`).join(", "));
    out.push(`variants with stock by country: ${v.filter((x) => x.inventories.length).length}/${v.length}`);
  } catch (e) {
    out.push(`ENGINE COULD NOT READ IT: ${e instanceof ShapeError ? e.detail : "unexpected error"}`);
  }
  const variants = Array.isArray(data.variants) ? (data.variants as Record<string, unknown>[]) : [];
  if (variants.length) out.push(`variant keys: ${Object.keys(variants[0]!).join(", ")}`);
  out.push(`createTime ${"createTime" in data ? "present" : "absent"}, createrTime ${"createrTime" in data ? "present" : "absent"}; productType ${typeof data.productType} ${String(data.productType)}`);
  return out;
}

// ───────────────────────────── the run ─────────────────────────────

export interface RecordOptions {
  apiKey: string;
  baseUrl: string;
  outDir: string;
  say: (line: string) => void;
  fetch?: typeof fetch;
  clock?: Clock;
  /** Which calls to make; "first" when left out. */
  set?: "first" | "second";
}
export interface RecordResult { ok: boolean; pointsPlanned: number; files: string[]; report: string; stopped?: string | undefined }

interface Captured { status: number; text: string }
interface Entry { name: string; asks: string; outcome: string; cost: number; charged?: number | undefined; lines: string[] }

/** Why a run stopped, in words for the person running it. The engine's own messages talk about retrying, which this does not. */
export function stopReason(error: unknown): string {
  if (!(error instanceof CjError)) return "CJ's answer was not what the engine expects. The report shows it.";
  const why: Partial<Record<CjAction, string>> = {
    invalid_credentials: "CJ says this API key is wrong or not authorized. Copy it again from your CJ account, and check there that API access is switched on.",
    suspended: SAFE_MESSAGE.suspended,
    ip_limit: "CJ limits how many accounts can call from one network address. Try again in 24 hours.",
    rate_limit: "CJ asked us to slow down. Wait a few minutes and run it again.",
    quota: "Your CJ points are used up. Run it again later.",
    transient: "CJ did not answer. Check your connection and run it again.",
  };
  return `${why[error.action] ?? "CJ gave an answer the engine does not expect. The report shows it."}${error.code ? ` (CJ code ${error.code})` : ""}`;
}

const silent = { debug() {}, info() {}, warn() {}, error() {}, trace() {}, fatal() {} } as unknown as Log;

export async function recordCj(o: RecordOptions): Promise<RecordResult> {
  const base = o.fetch ?? fetch;
  let last: Captured | undefined;
  const known = new Set<string>([o.apiKey]);
  const cap = o.set === "second" ? SECOND_POINT_CAP : POINT_CAP;
  // changes the address of the next call only, so that calls the engine does not make yet still go through its client
  let rewrite: ((url: string) => string) | undefined;
  const capture = (async (url: string, init?: RequestInit) => {
    last = undefined;
    const res = await base(rewrite ? rewrite(url) : url, init);
    const text = await res.text();
    last = { status: res.status, text };
    if (url.includes("/authentication/")) for (const v of secretsIn(text)) known.add(v);
    return new Response(text, { status: res.status, headers: res.headers });
  }) as unknown as typeof fetch;
  // one call every 2 seconds: below the lowest rate CJ allows any account
  const client = new CjClient({ baseUrl: o.baseUrl, limiter: new CjLimiter({ nodeRps: 0.5, authRps: 0.5, connRps: 0.5 }, o.clock ?? systemClock), timeoutMs: 30_000, log: silent, fetch: capture });

  await mkdir(o.outDir, { recursive: true });
  const entries: Entry[] = [];
  const files: string[] = [];
  const held: { name: string; request: string; status: number; text: string; cost: number }[] = [];
  let planned = 0;
  let usedBefore: number | undefined;
  let observed = 0;                                            // how far CJ's own counter has moved during the run
  let outOfPoints = false;

  /** One call: spends from the cap first, keeps the raw answer in memory, never retries. */
  async function step(name: string, asks: string, cost: number, run: () => Promise<unknown>, describe?: (json: unknown) => string[]): Promise<{ json: unknown; value: unknown; error?: unknown } | undefined> {
    if (cost > 0 && (outOfPoints || Math.max(planned, observed) + cost > cap)) {
      entries.push({ name, asks, outcome: outOfPoints ? "skipped: CJ said the points are used up" : "skipped: would pass the cap", cost: 0, lines: [] });
      return undefined;
    }
    planned += cost;
    o.say(`  ${name} …`);
    let value: unknown; let error: unknown;
    try { value = await run(); } catch (e) { error = e; }
    let json: unknown;
    try { json = last ? JSON.parse(last.text) : undefined; } catch { json = undefined; }
    if (last) held.push({ name, request: asks, status: last.status, text: last.text, cost });
    const env = EnvelopeSchema.safeParse(json);
    const points = env.success ? extractPoints(env.data) : undefined;
    let charged: number | undefined;
    if (points) {
      if (usedBefore !== undefined) { charged = points.used - usedBefore; observed += Math.max(0, charged); }
      usedBefore = points.used;
    }
    if (error instanceof CjError && error.action === "quota") outOfPoints = true;
    const code = env.success && env.data.code !== undefined ? ` code ${env.data.code}` : "";
    const outcome = !last ? "no answer from CJ"
      : error instanceof CjError ? `HTTP ${last.status}${code}, engine treats it as "${error.action}"`
      : error instanceof ShapeError ? `HTTP ${last.status}${code}, engine could not read it (${error.detail})`
      : error ? `HTTP ${last.status}${code}, unexpected error` : `HTTP ${last.status}${code}, ok`;
    const lines = [
      `pointsInfo: ${!env.success || !points ? "absent" : env.data.pointsInfo !== undefined ? "at the top level" : "inside data"}`,
      ...(describe && json !== undefined && !(error instanceof CjError) ? describe(json) : []),   // a refusal has no data to describe
    ];
    entries.push({ name, asks, outcome, cost, charged, lines });
    return { json, value, error };
  }

  /** `more` are parameters the engine does not send yet. */
  const list = (name: string, q: ListQuery, more?: Record<string, string>, since?: number) => {
    const asks = `GET /product/listV2 ${JSON.stringify(q)}${more ? ` + ${JSON.stringify(more)}` : ""}`;
    return step(name, asks, LIST_V2_POINTS, async () => {
      rewrite = more ? (url) => `${url}&${new URLSearchParams(more).toString()}` : undefined;
      try { return await client.listProducts(CONN, access!, q); } finally { rewrite = undefined; }
    }, (j) => describeList(j, since));
  };
  /** The engine has no stock call yet: its free category call is made, with the address swapped. */
  const stock = (name: string, pid: string) => {
    const path = `/product/stock/getInventoryByPid?pid=${pid}`;
    return step(name, `GET ${path}`, STOCK_POINTS, async () => {
      rewrite = (url) => url.replace("/product/getCategory", path);
      try { return await client.getCategory(CONN, access!); } finally { rewrite = undefined; }
    }, describeStock);
  };
  const detail = (name: string, pid: string) =>
    step(name, `GET /product/query pid=${pid}`, PRODUCT_QUERY_POINTS, () => client.getProductDetail(CONN, access!, pid), (j) => describeDetail(j, pid));

  // 1. sign in
  let access: string | undefined;
  const auth = await step("01-sign-in", "POST /authentication/getAccessToken", 0, () => client.getAccessToken(CONN, o.apiKey));
  const token = auth?.value as Awaited<ReturnType<CjClient["getAccessToken"]>> | undefined;
  if (!token) return finish(false, stopReason(auth?.error));
  access = token.accessToken;
  const days = (d: Date | undefined) => (d ? `${Math.round((d.getTime() - Date.now()) / 86_400_000)} days` : "not readable");
  const id = openIdForm(held[0]!.text);
  entries[0]!.lines.push(
    `access token lasts ${days(token.accessExpiresAt)}, refresh token ${days(token.refreshExpiresAt)}`,
    `openId: ${id.kind}${id.digits ? ` with ${id.digits} digits` : ""}; ${id.survivesParsing ? "survives JSON parsing" : "IS CHANGED BY JSON PARSING (webhook signatures would fail)"}`,
  );

  if (o.set === "second") {
    for (const [i, pid] of STOCK_PIDS.entries()) await stock(`11-stock-${i + 1}`, pid);
    const since = Date.now() - LISTED_WITHIN_DAYS * 86_400_000;
    const newest: ListQuery = { page: 1, pageSize: 20, keyWord: "lamp", orderBy: 3 };
    await list("12-search-listed-since", newest, { timeStart: String(since), sort: "desc" }, since);
    await list("13-search-new-products", newest, { productFlag: "1", sort: "desc" }, since);
    await list("14-search-one-nonsense-word", { page: 1, pageSize: 10, keyWord: ONE_NONSENSE_WORD });
    return finish(true);
  }

  // 2. renew
  if (token.refreshToken) {
    const renewed = await step("02-renew", "POST /authentication/refreshAccessToken", 0, () => client.refreshAccessToken(CONN, token.refreshToken!));
    const r = renewed?.value as Awaited<ReturnType<CjClient["refreshAccessToken"]>> | undefined;
    if (r) {
      entries.at(-1)!.lines.push(`same access token as sign-in: ${r.accessToken === token.accessToken}; same refresh token: ${r.refreshToken === token.refreshToken}; openId returned: ${r.openId !== undefined}`);
      access = r.accessToken;
    }
  }

  // 3. categories (free)
  const cats = await step("03-categories", "GET /product/getCategory", 0, () => client.getCategory(CONN, access!), (j) => {
    const d = (j as { data?: unknown }).data;
    return [`data: ${Array.isArray(d) ? `list of ${d.length}; first entry keys: ${d[0] ? Object.keys(d[0] as object).join(", ") : "none"}` : typeof d}`];
  });
  if (cats?.error) return finish(false, stopReason(cats.error));

  // 4. searches
  const newest = await list("04-search-newest", { page: 1, pageSize: 20, orderBy: 3 });
  const filteredQuery: ListQuery = { page: 1, pageSize: 20, keyWord: "lamp", countryCode: "US", minPrice: 1, maxPrice: 20, orderBy: 3 };
  const filteredRes = await list("05-search-filtered", filteredQuery);
  if (filteredRes) {
    const rows = listRows((filteredRes.json as { data?: unknown } | undefined)?.data);
    const prices = rows.map((r) => parseFloat(String(r.sellPrice))).filter(Number.isFinite);
    entries.at(-1)!.lines.push(`asked for price 1–20: ${prices.filter((p) => p >= 1 && p <= 20).length}/${prices.length} rows inside; "lamp" in ${rows.filter((r) => /lamp/i.test(String(r.nameEn))).length}/${rows.length} names`);
  }
  const categoryId = firstCategoryId((cats?.json as { data?: unknown } | undefined)?.data);
  if (categoryId) await list("06-search-by-category", { page: 2, pageSize: 10, categoryId, orderBy: 3 });
  else entries.push({ name: "06-search-by-category", asks: "GET /product/listV2 by category", outcome: "skipped: no third-level category id found in CJ's category list", cost: 0, lines: [] });
  await list("07-search-nothing-found", { page: 1, pageSize: 10, keyWord: NO_SUCH_WORD });

  // 5. product details
  const ids = (res: { json: unknown } | undefined) => listRows((res?.json as { data?: unknown } | undefined)?.data).filter((r) => !isPrivateRow(r)).map((r) => String(r.id ?? r.pid ?? "")).filter((p) => /^[A-Za-z0-9_-]{1,64}$/.test(p));
  const pids = [...new Set([...ids(filteredRes).slice(0, 2), ...ids(newest).slice(0, 3)])].slice(0, 3);
  for (const [i, pid] of pids.entries()) await detail(`08-product-${i + 1}`, pid);
  await detail("09-product-not-found", NO_SUCH_PID);

  return finish(true);

  async function finish(ok: boolean, stopped?: string): Promise<RecordResult> {
    const secrets = secretStrings([...known]);
    let dropped = 0;
    let spent = 0;
    for (const h of held) {
      spent += h.cost;
      let body: unknown;
      try { body = JSON.parse(h.text); } catch { body = { notJson: h.text.slice(0, 500) }; }
      const clean = sanitize(body, secrets, spent);
      dropped += clean.privateRowsDropped;
      const file = `${h.name}.json`;
      await writeFile(join(o.outDir, file), JSON.stringify({ source: "recorded", request: sanitize(h.request, secrets, spent).value, httpStatus: h.status, bytes: Buffer.byteLength(h.text), body: clean.value }, null, 2) + "\n");
      files.push(file);
    }
    const report = [
      o.set === "second" ? "# What CJ answered (second recording: stock and new products)" : "# What CJ answered",
      "",
      `Recorded ${new Date().toISOString().slice(0, 10)}. Points this script accounted for: ${planned} of a ${cap} cap.`,
      `Rows visible only to this account and left out of the files: ${dropped}.`,
      ...(ok ? [] : ["", "**The run stopped early.** See the last entry."]),
      ...entries.flatMap((e) => ["", `## ${e.name}`, `${e.asks}`, `- ${e.outcome}`, `- points: expected ${e.cost}${e.charged === undefined ? "" : `, CJ's counter moved by ${e.charged}`}`, ...e.lines.map((l) => `- ${l}`)]),
      "",
    ].join("\n");
    const safeReport = report.split("\n").map((line) => String(sanitize(line, secrets, 0).value)).join("\n");
    await writeFile(join(o.outDir, "report.md"), safeReport);
    files.push("report.md");
    // last line of defence: if anything secret reached a file, delete them all
    const leaked: string[] = [];
    for (const f of await readdir(o.outDir)) {
      const content = await readFile(join(o.outDir, f), "utf8");
      if (secrets.some((s) => content.includes(s))) leaked.push(f);
    }
    if (leaked.length) {
      await rm(o.outDir, { recursive: true, force: true });
      throw new Error(`A key, token or account id was about to be saved (${leaked.join(", ")}). Everything was deleted.`);
    }
    return { ok, pointsPlanned: planned, files, report: safeReport, stopped };
  }
}

/** First third-level category id in CJ's nested category list. */
export function firstCategoryId(data: unknown): string | undefined {
  for (const first of Array.isArray(data) ? data : []) {
    for (const second of (first as { categoryFirstList?: unknown[] })?.categoryFirstList ?? []) {
      for (const third of (second as { categorySecondList?: unknown[] })?.categorySecondList ?? []) {
        const id = (third as { categoryId?: unknown })?.categoryId;
        if (typeof id === "string" && id) return id;
      }
    }
  }
  return undefined;
}
