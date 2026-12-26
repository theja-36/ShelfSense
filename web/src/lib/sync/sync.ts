/**
 * Pure helpers for the Sync page (no I/O, unit-tested). The database is the authority for every limit below
 * (public._discovery_params clamps again); these only give friendly messages and typed defaults.
 */
import { z } from "zod";
import { DEFAULT_SUPPLIER } from "../suppliers/registry";

/** Wording names the supplier from the registry, so it follows when another supplier is shown. */
const SUPPLIER = DEFAULT_SUPPLIER.name;

export const MAX_PAGES = 5;
export const POINTS_PER_PAGE = DEFAULT_SUPPLIER.costs.page;   // checked against the engine and the database by a test
export const PAGE_SIZES = [20, 50, 100] as const;

const optText = (max: number) => z.string().transform((s) => s.trim()).pipe(z.string().max(max, `Use at most ${max} characters.`)).optional();
const optNum = z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : undefined), z.number("Enter a number.").min(0, "Prices can’t be negative.").max(1_000_000, "That price is too high.").optional());

export const RunInput = z.object({
  connectionId: z.uuid(),
  keyWord: optText(80),
  countryCode: z.string().transform((s) => s.trim().toUpperCase()).pipe(z.union([z.literal(""), z.string().regex(/^[A-Z]{2}$/, "Use a 2-letter country code, like US.")])).optional(),
  minPrice: optNum,
  maxPrice: optNum,
  maxPages: z.coerce.number().int().min(1, "Fetch at least 1 page.").max(MAX_PAGES, `You can fetch up to ${MAX_PAGES} pages at a time.`).default(2),
  pageSize: z.coerce.number().int().refine((n) => (PAGE_SIZES as readonly number[]).includes(n), "Choose 20, 50 or 100 products per page.").default(100),
}).refine((v) => v.minPrice === undefined || v.maxPrice === undefined || v.maxPrice >= v.minPrice, { message: "The maximum price must be at least the minimum.", path: ["maxPrice"] });
export const JobIdInput = z.object({ jobId: z.uuid() });

/** jsonb params for enqueue_discovery: only what was filled in (SQL re-validates and clamps). */
export function toParams(v: z.infer<typeof RunInput>): Record<string, unknown> {
  const p: Record<string, unknown> = { maxPages: v.maxPages, pageSize: v.pageSize };
  if (v.keyWord) p.keyWord = v.keyWord;
  if (v.countryCode) p.countryCode = v.countryCode;
  if (v.minPrice !== undefined) p.minPrice = v.minPrice;
  if (v.maxPrice !== undefined) p.maxPrice = v.maxPrice;
  return p;
}

export const maxPoints = (pages: number) => pages * POINTS_PER_PAGE;

export const LIVE_JOB = new Set(["queued", "running"]);

export interface JobLike { status: string; cancel_requested?: boolean | null; error_code?: string | null; pages_planned?: number | null; points_used?: number | null }

/** One person-readable line for a run's state. Error text is chosen from a fixed table, never taken from the job's own message. */
export type RunKind = "discovery" | "hydrate";
const UNIT: Record<RunKind, string> = { discovery: "pages", hydrate: "products" };

export function jobLine(j: JobLike, pagesDone: number, kind: RunKind = "discovery"): { tone: "live" | "good" | "warn" | "bad" | "idle"; label: string; detail: string } {
  const total = j.pages_planned ?? undefined;
  const unit = UNIT[kind];
  const counted = (total ?? pagesDone) === 1 ? unit.slice(0, -1) : unit;      // "1 of 1 product", not "1 products"
  const progress = total ? `${pagesDone} of ${total} ${counted}` : `${pagesDone} ${counted}`;
  switch (j.status) {
    case "queued": return { tone: "live", label: "Waiting to start", detail: waitingFor(j.error_code) };
    case "running": return j.cancel_requested ? { tone: "warn", label: "Stopping…", detail: `Saved ${progress} so far.` } : { tone: "live", label: "Running", detail: progress };
    case "succeeded": return { tone: "good", label: "Finished", detail: progress };
    case "partially_failed": return { tone: "warn", label: "Finished with problems", detail: `${progress}. Some ${unit} could not be read.` };
    case "cancelled": return { tone: "idle", label: "Stopped", detail: `${progress} were saved before stopping.` };
    case "dead": case "failed": return { tone: "bad", label: "Failed", detail: failureText(j.error_code) };
    default: return { tone: "idle", label: j.status, detail: "" };
  }
}

/** Why a queued run has not started (or is being retried). */
function waitingFor(code: string | null | undefined): string {
  switch (code) {
    case "budget_exceeded": return `Waiting for ${SUPPLIER}’s points to reset.`;
    case "ip_limit": return `${SUPPLIER} hasn’t allowed access from our server address yet. We’ll try again by ourselves.`;
    case "supplier_unavailable": return `${SUPPLIER} couldn’t be reached. We’ll try again shortly.`;
    case "rate_limit": case "quota": return `${SUPPLIER} asked us to wait. We’ll try again shortly.`;
    default: return "A worker will pick this up in a moment.";
  }
}

export function failureText(code: string | null | undefined): string {
  switch (code) {
    case "budget_exceeded": return `This run stopped at today’s ${SUPPLIER} points limit. What was already saved is kept. Usage shows why; it resets at 00:00 UTC.`;
    case "run_points_cap": return "The run reached its points limit and stopped. What was already saved is kept.";
    case "supplier_rejected": return `${SUPPLIER} rejected this search. Check the filters and try again.`;
    case "invalid_credentials": return `${SUPPLIER} rejected your key. Replace it in Settings → Integrations.`;
    case "connection_not_active": return `Your ${SUPPLIER} connection isn’t active. Check it in Settings → Integrations.`;
    case "supplier_unavailable": case "network": return `${SUPPLIER} couldn’t be reached. Try again in a few minutes.`;
    case "ip_limit": return `${SUPPLIER} didn’t allow access from our server address. Try again later.`;
    case "rate_limit": case "quota": return `${SUPPLIER} kept asking us to wait. Try again later.`;
    case "cancelled": return "This run was stopped.";
    default: return "This run didn’t finish. Try again; if it keeps failing, contact support.";
  }
}

/** Page- and product-level failures: fixed table by code, the stored message is never shown. */
export function itemText(code: string | null | undefined): string {
  switch (code) {
    case "bad_shape": return `${SUPPLIER} answered in a format we couldn’t read.`;
    case "budget_exceeded": return "Stopped by the daily points limit.";
    case "not_found": return `${SUPPLIER} no longer lists this product.`;
    case "run_points_cap": return "The run reached its points limit first.";
    case "supplier_unavailable": case "network": return `${SUPPLIER} couldn’t be reached.`;
    case "ip_limit": return `${SUPPLIER} didn’t allow access from our server address.`;
    case "rate_limit": case "quota": return `${SUPPLIER} asked us to wait.`;
    case "invalid_credentials": case "token_expired": return `${SUPPLIER} rejected your key.`;
    case "connection_not_active": return `Your ${SUPPLIER} connection wasn’t active.`;
    case "supplier_rejected": return `${SUPPLIER} rejected the request.`;
    case "lease_expired": return "The sync engine stopped responding.";
    default: return "This couldn’t be fetched.";
  }
}

/** "Page 3" for discovery items, "Product MOCK-0007" for hydrate items (the key is validated in SQL as page:N or pid:<safe id>). */
export function itemLabel(key: string): string {
  if (key.startsWith("page:")) return `Page ${key.slice(5)}`;
  if (key.startsWith("pid:")) return `Product ${key.slice(4)}`;
  return "Item";
}

export const budgetPct = (used: number, reserved: number, limit: number) => (limit > 0 ? Math.min(100, Math.round(((used + reserved) / limit) * 100)) : 100);
