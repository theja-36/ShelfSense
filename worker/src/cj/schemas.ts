/**
 * Every assumption about CJ response SHAPES lives in this file. CJ's own docs contradict themselves in places
 * (createTime/createrTime, token lifetimes), so schemas are permissive: unknown fields are allowed, numbers may arrive
 * as strings, `pointsInfo` may sit at the top level or inside `data`. Answers recorded from real CJ (S9a) are in
 * test/fixtures/cj/; where they differ from CJ's docs, the comments below say what was seen.
 */
import { z } from "zod";

const num = z.union([z.number(), z.string()]).transform((v) => Number(v)).pipe(z.number().finite().nonnegative());
const optStr = z.union([z.string(), z.number()]).nullish().transform((v) => (v == null ? undefined : String(v)));

export const PointsInfoSchema = z.object({ usedToday: num.optional(), remaining: num.optional(), total: num.optional() }).loose();

/** webhook/product/subscribe answers with the ids it accepted and refused. */
export const SubscribeDataSchema = z.object({
  successProductIds: z.array(z.string()).max(200).nullish().transform((v) => v ?? []),
  failProductIds: z.array(z.string()).max(200).nullish().transform((v) => v ?? []),
}).loose();

export const EnvelopeSchema = z.object({
  code: z.union([z.number(), z.string()]).optional(),
  result: z.boolean().optional(),
  success: z.boolean().optional(),
  message: z.string().nullish(),
  data: z.unknown().optional(),
  requestId: z.string().nullish(),
  pointsInfo: z.unknown().optional(),   // validated separately by extractPoints: a malformed block must not reject the whole response
}).loose();
export type Envelope = z.infer<typeof EnvelopeSchema>;

export const TokenDataSchema = z.object({
  openId: optStr,
  accessToken: z.string().min(10).max(4096),
  accessTokenExpiryDate: optStr,
  refreshToken: z.string().min(10).max(4096).optional(),
  refreshTokenExpiryDate: optStr,
}).loose();

export interface Points { total: number; remaining: number; used: number }

/** pointsInfo is on every response (including errors); read it from the top level or from `data`. */
export function extractPoints(env: Envelope): Points | undefined {
  const fromData = env.data && typeof env.data === "object" ? (env.data as { pointsInfo?: unknown }).pointsInfo : undefined;
  for (const cand of [env.pointsInfo, fromData]) {
    const p = PointsInfoSchema.safeParse(cand);
    if (p.success && p.data.total !== undefined && p.data.remaining !== undefined && p.data.usedToday !== undefined) {
      return { total: p.data.total, remaining: p.data.remaining, used: p.data.usedToday };
    }
  }
  return undefined;
}

/** Parses a CJ timestamp; rejects anything implausible (before yesterday, or more than 5 years out). */
export function parseExpiry(v: string | undefined, nowMs = Date.now()): Date | undefined {
  if (!v) return undefined;
  const d = new Date(v);
  const t = d.getTime();
  if (!Number.isFinite(t) || t < nowMs - 86_400_000 || t > nowMs + 5 * 365 * 86_400_000) return undefined;
  return d;
}

// ───────────────────────────── product/listV2 (discovery) ─────────────────────────────
// SEEN (S9a): rows are under data.content[].productList; totalRecords/pageNumber are numbers; sellPrice is "7.13" or a range
// "19.50 -- 30.50"; saleStatus "3". Category names are null unless features=enable_category is sent. createAt, supplierName,
// deliveryCycle, spu and discountPriceRate were null on every row, nowPrice on all but one. orderBy=3 did NOT return the
// newest products first. A flat list, `total`, and the other names below are still accepted in case CJ varies.

/** Points CJ charges per product/listV2 call (CJ docs, verified). */
export const LIST_V2_POINTS = 50;

export interface ListQuery {
  page: number;
  pageSize: number;
  keyWord?: string | undefined;
  categoryId?: string | undefined;
  countryCode?: string | undefined;
  minPrice?: number | undefined;
  maxPrice?: number | undefined;
  orderBy?: number | undefined;
}

/** One summary row in exactly the shape the database function discovery_commit_page expects. */
export interface CatalogRow {
  pid: string;
  title: string;
  sku?: string | undefined;
  spu?: string | undefined;
  categoryId?: string | undefined;
  categoryPath?: string | undefined;
  image?: string | undefined;
  sellPriceMin?: number | undefined;
  sellPriceMax?: number | undefined;
  nowPrice?: number | undefined;
  discountRate?: number | undefined;
  supplier?: string | undefined;
  listedCount?: number | undefined;
  deliveryCycle?: string | undefined;
  isVideo?: boolean | undefined;
  cjStatus?: string | undefined;
}

export interface ListPage { rows: CatalogRow[]; rejected: number; total: number | undefined; points: Points | undefined }

/** The call succeeded (and was charged) but the body is not a product list we understand. */
export class ShapeError extends Error {
  constructor(readonly points: Points | undefined, readonly detail: string) { super("unexpected list response"); this.name = "ShapeError"; }
}

const clean = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const s = String(v).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return s === "" ? undefined : s;
};
const numbers = (v: unknown): number[] => {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? [v] : [];
  if (typeof v !== "string") return [];
  if (/^\s*-/.test(v)) return [];                                  // "-3" is a negative number, not the range "3"
  return (v.match(/\d+(?:\.\d+)?/g) ?? []).map(Number).filter((n) => Number.isFinite(n) && n >= 0 && n < 1e8);
};
const firstNumber = (v: unknown): number | undefined => numbers(v)[0];
const asBool = (v: unknown): boolean | undefined => (v === true || v === 1 || v === "1" ? true : v === false || v === 0 || v === "0" ? false : undefined);

/** Finds the product array wherever CJ put it. Returns undefined when there is none (a shape problem, not an empty page). */
function findList(data: unknown): unknown[] | undefined {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return undefined;
  const d = data as Record<string, unknown>;
  if (Array.isArray(d.content)) {
    const lists = d.content.map((c) => (c && typeof c === "object" ? (c as Record<string, unknown>).productList : undefined));
    if (lists.some(Array.isArray)) return lists.filter(Array.isArray).flat();
    if (d.content.length === 0 || d.content.every((c) => c && typeof c === "object" && "id" in (c as object))) return d.content;
  }
  for (const k of ["productList", "list", "records", "products"]) if (Array.isArray(d[k])) return d[k] as unknown[];
  return undefined;
}

export function mapListV2(env: Envelope): ListPage {
  const points = extractPoints(env);
  const raw = findList(env.data);
  if (!raw) throw new ShapeError(points, "no product list");
  const d = (env.data && typeof env.data === "object" ? env.data : {}) as Record<string, unknown>;
  const totalRaw = firstNumber(d.totalRecords ?? d.total);
  const rows: CatalogRow[] = []; let rejected = 0;
  for (const item of raw.slice(0, 200)) {
    if (!item || typeof item !== "object") { rejected++; continue; }
    const r = item as Record<string, unknown>;
    const pid = clean(r.id ?? r.pid, 64);
    const title = clean(r.nameEn ?? r.productNameEn ?? r.name, 300);
    if (!pid || !/^[A-Za-z0-9_-]{1,64}$/.test(pid) || !title) { rejected++; continue; }
    const sell = numbers(r.sellPrice);
    const image = clean(r.bigImage ?? r.productImage, 500);
    const rate = firstNumber(r.discountPriceRate ?? r.discountRate);
    const status = clean(r.saleStatus ?? r.status, 8);
    const path = [r.oneCategoryName, r.twoCategoryName, r.threeCategoryName].map((x) => clean(x, 80)).filter(Boolean).join(" > ");
    rows.push({
      pid, title, sku: clean(r.sku, 64), spu: clean(r.spu, 64), categoryId: clean(r.categoryId, 64), categoryPath: path || clean(r.categoryName, 300),
      image: image && /^https:\/\/\S+$/.test(image) ? image : undefined,
      sellPriceMin: sell.length ? Math.min(...sell) : undefined, sellPriceMax: sell.length ? Math.max(...sell) : undefined,
      nowPrice: firstNumber(r.nowPrice), discountRate: rate !== undefined && rate <= 100 ? rate : undefined, supplier: clean(r.supplierName, 120),
      listedCount: (() => { const n = firstNumber(r.listedNum); return n === undefined ? undefined : Math.round(n); })(),
      deliveryCycle: clean(r.deliveryCycle, 20), isVideo: asBool(r.isVideo), cjStatus: status,
    });
  }
  return { rows, rejected, total: totalRaw === undefined ? undefined : Math.min(Math.round(totalRaw), 6000), points };
}


// ───────────────────────────── product/query (hydrate) ─────────────────────────────
/** Points CJ charges per product/query call (CJ docs, verified). CJ charges it even when the product is not found (seen S9a). */
export const PRODUCT_QUERY_POINTS = 10;

// SEEN (S9a): variants[].inventories and variants[].inventoryNum were null on every variant, so a real product is saved with no
// stock. The inventories shape below comes from CJ's docs only. productImage is a JSON string; weights can be "500-1000";
// the creation date is createrTime.
export interface DetailInventory { country: string; total?: number | undefined; cj?: number | undefined; factory?: number | undefined }
export interface DetailVariant {
  vid: string; sku?: string | undefined; key?: string | undefined; sellPrice?: number | undefined; weightG?: number | undefined;
  lengthMm?: number | undefined; widthMm?: number | undefined; heightMm?: number | undefined; inventories: DetailInventory[];
}
/** In exactly the shape the database function hydrate_commit_product expects. */
export interface ProductDetail {
  description?: string | undefined; weightG?: number | undefined; packageWeightG?: number | undefined; images: string[]; variants: DetailVariant[];
}
export interface DetailResult { detail: ProductDetail; rejected: number; points: Points | undefined }

const MAX_VARIANTS_READ = 300;
const MAX_INVENTORIES_READ = 60;

function imageList(v: unknown): string[] {
  let items: unknown[] = [];
  if (Array.isArray(v)) items = v;
  else if (typeof v === "string") {
    const t = v.trim();
    if (t.startsWith("[")) { try { const j: unknown = JSON.parse(t); if (Array.isArray(j)) items = j; } catch { /* not JSON */ } }
    else items = t.split(",");
  }
  const out: string[] = [];
  for (const i of items) {
    const u = clean(i, 500);
    if (u && /^https:\/\/\S+$/.test(u) && !out.includes(u)) out.push(u);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * product/query -> detail. `wantPid` guards against a response about a different product. A body that is not a product we can read
 * is a ShapeError (the call was charged; the handler counts a failed attempt). A product with no variants is valid.
 */
export function mapProductDetail(env: Envelope, wantPid: string): DetailResult {
  const points = extractPoints(env);
  const d = env.data;
  if (!d || typeof d !== "object" || Array.isArray(d)) throw new ShapeError(points, "no product");
  const r = d as Record<string, unknown>;
  const gotPid = clean(r.pid ?? r.id, 64);
  if (gotPid !== undefined && gotPid !== wantPid) throw new ShapeError(points, "different product");
  if (gotPid === undefined && !Array.isArray(r.variants)) throw new ShapeError(points, "no product");
  const rawVariants = Array.isArray(r.variants) ? r.variants : [];
  const variants: DetailVariant[] = []; let rejected = 0;
  for (const item of rawVariants.slice(0, MAX_VARIANTS_READ)) {
    if (!item || typeof item !== "object") { rejected++; continue; }
    const v = item as Record<string, unknown>;
    const vid = clean(v.vid ?? v.id, 64);
    if (!vid || !/^[A-Za-z0-9_-]{1,64}$/.test(vid)) { rejected++; continue; }
    const inventories: DetailInventory[] = [];
    for (const invItem of (Array.isArray(v.inventories) ? v.inventories : []).slice(0, MAX_INVENTORIES_READ)) {
      if (!invItem || typeof invItem !== "object") continue;
      const i = invItem as Record<string, unknown>;
      const country = clean(i.countryCode ?? i.country, 8)?.toUpperCase();     // longer than 2 is invalid, never truncated into a valid code
      if (!country || !/^[A-Z]{2}$/.test(country)) continue;
      inventories.push({ country, total: firstNumber(i.totalInventory), cj: firstNumber(i.cjInventory), factory: firstNumber(i.factoryInventory) });
    }
    inventories.sort((a, b) => (a.country < b.country ? -1 : a.country > b.country ? 1 : 0));   // stable order keeps the content hash stable
    variants.push({
      vid, sku: clean(v.variantSku ?? v.sku, 64), key: clean(v.variantKey ?? v.variantNameEn, 200), sellPrice: firstNumber(v.variantSellPrice ?? v.sellPrice),
      weightG: firstNumber(v.variantWeight), lengthMm: firstNumber(v.variantLength), widthMm: firstNumber(v.variantWidth), heightMm: firstNumber(v.variantHeight), inventories,
    });
  }
  variants.sort((a, b) => (a.vid < b.vid ? -1 : a.vid > b.vid ? 1 : 0));
  const desc = typeof r.description === "string" ? r.description.slice(0, 100_000) : undefined;
  return {
    detail: { description: desc, weightG: firstNumber(r.productWeight), packageWeightG: firstNumber(r.packingWeight), images: imageList(r.productImage ?? r.productImageSet ?? r.bigImage), variants },
    rejected, points,
  };
}
