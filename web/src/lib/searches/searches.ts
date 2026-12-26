/**
 * Pure helpers for saved searches (no I/O, unit-tested). The database is the authority for every limit and role rule
 * (saved_search_create / _set_schedule / _run, enqueue_due_saved_searches); these give typed input and fixed, user-safe text.
 */
import { z } from "zod";
import { utcWhen } from "../budget/budget";
import { failureText, POINTS_PER_PAGE } from "../sync/sync";
import { DEFAULT_SUPPLIER } from "../suppliers/registry";

/** Wording names the supplier from the registry, so it follows when another supplier is shown. */
const SUPPLIER = DEFAULT_SUPPLIER.name;

export const MAX_SAVED = 5;
export const SEARCH_HOURS = [12, 24, 48, 168] as const;
export const SEARCH_LABEL: Record<(typeof SEARCH_HOURS)[number], string> = { 12: "Every 12 hours", 24: "Once a day", 48: "Every 2 days", 168: "Once a week" };
/** The part of the daily limit all scheduled searches may use together (mirrors enqueue_due_saved_searches). */
export const SCHEDULED_SHARE_PCT = 30;

export const scheduledShare = (dailyLimit: number) => Math.floor((dailyLimit * SCHEDULED_SHARE_PCT) / 100);
/** Points a day a schedule uses if every run reads all its pages (rounded up). */
export const searchPointsPerDay = (pages: number, hours: number) => (pages > 0 && hours > 0 ? Math.ceil((pages * POINTS_PER_PAGE * 24) / hours) : 0);

const hours = z.enum(["off", ...SEARCH_HOURS.map(String)]).transform((v) => (v === "off" ? null : Number(v)));
export const SaveName = z.string().transform((s) => s.trim()).pipe(z.string().min(1, "Give the search a name.").max(60, "Use at most 60 characters for the name."));
export const SaveInput = z.object({ name: SaveName, hours });
export const ScheduleInput = z.object({ searchId: z.uuid(), hours });
export const SearchIdInput = z.object({ searchId: z.uuid() });

export interface SavedParams { keyWord?: string; countryCode?: string; minPrice?: number; maxPrice?: number; maxPages: number; pageSize?: number }

/** The stored jsonb read back defensively: only the fields we show, with the right types. */
export function savedParams(v: unknown): SavedParams {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : undefined);
  const num = (k: string) => (typeof o[k] === "number" ? (o[k] as number) : undefined);
  return { keyWord: str("keyWord"), countryCode: str("countryCode"), minPrice: num("minPrice"), maxPrice: num("maxPrice"), maxPages: num("maxPages") ?? 1, pageSize: num("pageSize") };
}

export function searchSummary(p: SavedParams): string {
  const price = p.minPrice !== undefined && p.maxPrice !== undefined ? `price ${p.minPrice}–${p.maxPrice}`
    : p.minPrice !== undefined ? `price from ${p.minPrice}` : p.maxPrice !== undefined ? `price up to ${p.maxPrice}` : null;
  return [
    p.keyWord ? `“${p.keyWord}”` : "All listings",
    p.countryCode ? `ships to ${p.countryCode}` : null,
    price,
    `${p.maxPages} ${p.maxPages === 1 ? "page" : "pages"}`,
  ].filter(Boolean).join(" · ");
}

/** Why a schedule was switched off by itself. */
export function searchPausedText(code: string): string {
  return `The schedule was turned off after 5 runs failed in a row. Last problem: ${failureText(code)} Choose a schedule to start again.`;
}

export interface ScheduleState { every_hours: number | null; next_run_at: string | null; skipped_at: string | null; paused_reason: string | null }

/** One line about when the schedule acts next. `now` is passed in so it can be tested. */
export function scheduleLine(s: ScheduleState, pages: number, now: number = Date.now()): { tone: "idle" | "warn" | "bad"; text: string } {
  if (s.paused_reason) return { tone: "bad", text: searchPausedText(s.paused_reason) };
  if (!s.every_hours || !s.next_run_at) return { tone: "idle", text: "Not scheduled. It runs when you press Run now." };
  const today = new Date(now).toISOString().slice(0, 10);
  const due = Date.parse(s.next_run_at) <= now;
  // the marker is only from today: points reset at 00:00 UTC
  if (due && s.skipped_at && new Date(s.skipped_at).toISOString().slice(0, 10) === today) {
    return { tone: "warn", text: `Waiting for ${SUPPLIER} points: a run needs ${pages * POINTS_PER_PAGE}, and scheduled searches share ${SCHEDULED_SHARE_PCT} % of your daily limit. It runs once there is room.` };
  }
  return { tone: "idle", text: due ? "Due now. The sync engine starts it shortly." : `Next run after ${utcWhen(s.next_run_at, today)}.` };
}
