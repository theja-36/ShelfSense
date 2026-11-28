/**
 * Pure helpers for the catalog browser (no I/O, unit-tested). The database is the authority for every limit
 * (enqueue_hydrate / catalog_selection_set check again); these give typed query state and friendly text.
 */
import { z } from "zod";
import { DEFAULT_SUPPLIER, supplierByKey } from "../suppliers/registry";

export const PAGE_SIZE = 25;
export const HYDRATE_POINTS = DEFAULT_SUPPLIER.costs.product;   // checked against the engine and the database by a test
export const MAX_HYDRATE = 25;             // products per hydrate run
export const MAX_SELECTION = 200;
export const MAX_TRACKED = 200;           // products per workspace that updates and alerts cover
export const TRACK_CHUNK = 100;           // catalog_track_set accepts this many per call

export const SORTS = {
  newest: { label: "Recently synced", column: "list_synced_at", ascending: false },
  price_asc: { label: "Price: low to high", column: "sell_price_min", ascending: true },
  price_desc: { label: "Price: high to low", column: "sell_price_min", ascending: false },
  title: { label: "Title A–Z", column: "title", ascending: true },
} as const;
export type SortKey = keyof typeof SORTS;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const optPrice = z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : undefined), z.number().min(0).max(1_000_000).optional().catch(undefined));

const Query = z.object({
  q: z.string().transform((s) => s.trim().slice(0, 80)).catch(""),
  category: z.string().transform((s) => s.trim().slice(0, 80)).catch(""),
  min: optPrice,
  max: optPrice,
  sort: z.enum(["newest", "price_asc", "price_desc", "title"]).catch("newest"),
  hydrated: z.enum(["", "yes", "no"]).catch(""),
  tracked: z.enum(["", "yes"]).catch(""),
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
  /** only products first found by this sync run */
  run: z.uuid().optional().catch(undefined),
});
export type CatalogQuery = z.infer<typeof Query>;

/** URL search params -> a clean, bounded query. Anything unreadable falls back to a default; nothing here can throw. */
export function parseQuery(sp: Record<string, string | string[] | undefined>): CatalogQuery {
  const { run, ...q } = Query.parse({ q: one(sp.q) ?? "", category: one(sp.category) ?? "", min: one(sp.min), max: one(sp.max), sort: one(sp.sort) ?? "newest", hydrated: one(sp.hydrated) ?? "", tracked: one(sp.tracked) ?? "", page: one(sp.page) ?? 1, run: one(sp.run) });
  return run ? { ...q, run } : q;
}

/** Escapes % _ \ so a typed search is always a literal substring match, never a pattern. Also drops characters that have meaning in PostgREST filter syntax. */
export function likeTerm(s: string): string {
  return s.replace(/[\\%_]/g, (c) => "\\" + c).replace(/[,()*"]/g, " ").replace(/\s+/g, " ").trim();
}

export const rangeFor = (page: number): [number, number] => [(page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1];
export const pageCount = (total: number) => Math.max(1, Math.ceil(total / PAGE_SIZE));

/** Link to a catalog page with the current filters (only non-default values are written). */
export function hrefFor(q: CatalogQuery, patch: Partial<CatalogQuery> = {}): string {
  const n = { ...q, ...patch };
  const p = new URLSearchParams();
  if (n.q) p.set("q", n.q);
  if (n.category) p.set("category", n.category);
  if (n.min !== undefined) p.set("min", String(n.min));
  if (n.max !== undefined) p.set("max", String(n.max));
  if (n.sort !== "newest") p.set("sort", n.sort);
  if (n.hydrated) p.set("hydrated", n.hydrated);
  if (n.tracked) p.set("tracked", n.tracked);
  if (n.run) p.set("run", n.run);
  if (n.page > 1) p.set("page", String(n.page));
  const s = p.toString();
  return s ? `/app/catalog?${s}` : "/app/catalog";
}

export const PidInput = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const ProviderInput = z.string().refine((k) => !!supplierByKey(k), "Unknown supplier.");
export const SelectInput = z.object({ provider: ProviderInput, pid: PidInput, selected: z.enum(["true", "false"]).transform((v) => v === "true") });
export const TrackInput = z.object({ provider: ProviderInput, pid: PidInput, tracked: z.enum(["true", "false"]).transform((v) => v === "true") });
export const TrackSelectedInput = z.object({ provider: ProviderInput, tracked: z.enum(["true", "false"]).transform((v) => v === "true") });
export const PipelineInput = z.object({ provider: ProviderInput, pid: PidInput, on: z.enum(["true", "false"]).transform((v) => v === "true") });
export const chunks = <T>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
export const HydrateOneInput = z.object({ connectionId: z.uuid(), provider: ProviderInput, pid: PidInput });
export const HydrateSelectedInput = z.object({ connectionId: z.uuid(), provider: ProviderInput });
export const SendSelectedInput = z.object({ provider: ProviderInput });

export const hydrateCost = (n: number) => n * HYDRATE_POINTS;

export function priceText(min: number | null | undefined, max: number | null | undefined, currency = "USD"): string {
  if (min == null) return "—";
  const a = Number(min).toFixed(2), b = max == null ? a : Number(max).toFixed(2);
  return `${currency} ${a === b ? a : `${a}–${b}`}`;
}

/** Fixed text for a stock number: a bare integer, never HTML. */
export const stockText = (n: number | null | undefined) => (n == null ? "—" : Number(n).toLocaleString("en-US"));

export const mmToCm = (mm: number | null | undefined) => (mm == null ? "—" : `${(Number(mm) / 10).toFixed(1)} cm`);
export const gramsText = (g: number | null | undefined) => (g == null ? "—" : `${Number(g).toFixed(0)} g`);

/** Safe http(s) check used if images are ever rendered (S5a does not render them; this keeps the rule in one place). */
export const isHttpUrl = (u: string) => /^https?:\/\/[^\s<>"']{1,2000}$/i.test(u);
