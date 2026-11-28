import { productIdFor } from "../suppliers/registry";
import type { Category, CategoryOrOther, CjProduct, CjVariant } from "../types";

/**
 * Catalog rows (the `pipeline_products` database function) -> CjProduct. Pure. Supplier data is untrusted: every field is type
 * checked here, and anything missing or odd becomes "unknown" (null) rather than a default that looks like a fact.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
/** zero is not a believable price, weight or size: treat it as not given */
const positive = (v: unknown): number | null => { const n = num(v); return n !== null && n > 0 ? n : null; };
const sum = (xs: (number | null)[]): number | null => { const k = xs.filter((x): x is number => x !== null); return k.length ? k.reduce((a, b) => a + b, 0) : null; };
/** A total of 0 is only a total when every part reported: otherwise "0 in stock" could hide an unreported part. */
const stockTotal = (xs: (number | null)[]): number | null => { const n = sum(xs); return n === 0 && xs.includes(null) ? null : n; };
const PID = /^[A-Za-z0-9_-]{1,64}$/;
const PROVIDER = /^[a-z][a-z0-9_]{1,19}$/;

// First match wins, so the narrower ideas come first. Anything else is honestly "Other".
const CATEGORY_RULES: [RegExp, CategoryOrOther][] = [
  [/clothing|apparel|jewel|watch|shoes|fashion/i, "Other"],
  [/\bpets?\b/i, "Pet Supplies"],
  [/\bbaby|babies|\bkids?\b|\btoys?\b|maternity/i, "Baby & Kids"],
  [/automobile|automotive|motorcycle|\bcar\b|vehicle/i, "Car Accessories"],
  [/kitchen|dining|barware|cookware/i, "Kitchen Gadgets"],
  [/beauty|\bhair\b|makeup|skin ?care|\bnails?\b|personal care/i, "Beauty & Personal Care"],
  [/fitness|wellness|massage|yoga|health/i, "Fitness & Wellness"],
  [/phone|computer|electronic|office/i, "Tech Accessories"],
  [/outdoor|travel|camping|sports|luggage|\bbags?\b/i, "Outdoor & Travel"],
  [/lights?\b|lighting|lamps?\b|decor|furniture/i, "Home Decor & Lighting"],
  [/home|clean|storage|garden|bath/i, "Home & Cleaning"],
];
export function mapCategory(path: string): CategoryOrOther {
  return CATEGORY_RULES.find(([re]) => re.test(path))?.[1] ?? ("Other" satisfies Category | "Other");
}

function variantFrom(v: unknown): (CjVariant & { stockByCountry: Record<string, number | null>; dims: [number, number, number] | null }) | null {
  if (!isObj(v)) return null;
  const vid = str(v.vid);
  if (!PID.test(vid)) return null;
  const stockByCountry: Record<string, number | null> = {};
  if (isObj(v.stock)) for (const [cc, n] of Object.entries(v.stock)) if (/^[A-Z]{2}$/.test(cc)) stockByCountry[cc] = num(n);
  const l = positive(v.lengthMm), w = positive(v.widthMm), h = positive(v.heightMm);
  const g = positive(v.weightG);
  return {
    vid,
    sku: str(v.sku) || vid,
    label: str(v.key) || str(v.sku) || vid,
    cost: positive(v.price),
    stock: stockTotal(Object.values(stockByCountry)),
    weightKg: g === null ? null : g / 1000,
    stockByCountry,
    dims: l && w && h ? [l / 10, w / 10, h / 10] : null,
  };
}

/** One row of `pipeline_products`. Returns null for a row that cannot be a product (it is then left out, never guessed at). */
export function catalogToProduct(row: unknown): CjProduct | null {
  if (!isObj(row)) return null;
  const provider = str(row.provider), pid = str(row.supplier_product_id), title = str(row.title);
  if (!PROVIDER.test(provider) || !PID.test(pid) || !title) return null;
  const variants = (Array.isArray(row.variants) ? row.variants : []).map(variantFrom).filter((v) => v !== null);
  const stockByCountry: Record<string, number | null> = {};
  for (const cc of new Set(variants.flatMap((v) => Object.keys(v.stockByCountry)))) stockByCountry[cc] = stockTotal(variants.filter((v) => cc in v.stockByCountry).map((v) => v.stockByCountry[cc]));
  const costs = variants.map((v) => v.cost).filter((c): c is number => c !== null);
  const inventory = stockTotal(variants.map((v) => v.stock));
  const categoryPath = str(row.category_path);
  const productG = positive(row.weight_g);
  const variantKg = variants.map((v) => v.weightKg).filter((w): w is number => w !== null);
  const availability = str(row.availability);
  return {
    provenance: "cj-live",
    id: productIdFor(provider, pid),
    provider,
    pid,
    sku: str(row.sku) || pid,
    title,
    description: str(row.description_text),
    category: mapCategory(categoryPath),
    subcategory: categoryPath.split(">").map((s) => s.trim()).filter(Boolean).at(-1) ?? "",
    categoryPath,
    images: (Array.isArray(row.image_urls) ? row.image_urls : []).filter((u): u is string => typeof u === "string" && /^https:\/\/[^\s"'<>]+$/.test(u)),
    variants: variants.map(({ vid, sku, label, cost, stock, weightKg }) => ({ vid, sku, label, cost, stock, weightKg })),
    supplier: str(row.supplier_name) || null,
    stockByCountry,
    inventory,
    cost: costs.length ? Math.min(...costs) : null,
    costMax: costs.length ? Math.max(...costs) : null,
    deliveryMin: num(row.delivery_min),
    deliveryMax: num(row.delivery_max),
    weightKg: productG !== null ? productG / 1000 : variantKg.length ? Math.max(...variantKg) : null,
    dimensionsCm: variants.find((v) => v.dims)?.dims ?? null,
    listedCount: num(row.listed_count),
    // anything we do not recognise is treated as not sellable
    availability: availability === "active" || availability === "offline" || availability === "archived" ? availability : "unavailable",
    currency: str(row.currency) || "USD",
    detailsAt: str(row.hydrated_at),
  };
}

export const catalogToProducts = (rows: unknown): CjProduct[] =>
  (Array.isArray(rows) ? rows : []).map(catalogToProduct).filter((p): p is CjProduct => p !== null);
