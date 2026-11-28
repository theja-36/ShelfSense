/**
 * Pure helpers for the failed items list (no I/O, unit-tested). The database decides what is on the list and what may be
 * retried together (failed_items / request_retry_items / dismiss_failed_items).
 */
import { z } from "zod";
import { HYDRATE_POINTS, MAX_HYDRATE } from "../catalog/catalog";
import { POINTS_PER_PAGE } from "../sync/sync";

export const MAX_RETRY_PAGES = 20;

export interface FailedRow { item_id: number; item_key: string; code: string | null; failed_at: string; label: string; group_key: string; group_label: string; job_id: string; total: number }
export interface FailedGroup { key: string; label: string; products: boolean; rows: FailedRow[] }

/** Entries that can be retried together, in the order the newest failure of each appears. */
export function groupFailures(rows: FailedRow[]): FailedGroup[] {
  const by = new Map<string, FailedGroup>();
  for (const r of rows) {
    const g = by.get(r.group_key) ?? { key: r.group_key, label: r.group_label, products: r.group_key.startsWith("products:"), rows: [] };
    g.rows.push(r);
    by.set(r.group_key, g);
  }
  return [...by.values()];
}

export const retryLimit = (products: boolean) => (products ? MAX_HYDRATE : MAX_RETRY_PAGES);
export const retryCost = (products: boolean, count: number) => count * (products ? HYDRATE_POINTS : POINTS_PER_PAGE);

/** Checkbox values from the form: item ids, as positive whole numbers. */
export const ItemsInput = z.object({ items: z.array(z.coerce.number().int().positive()).min(1, "Choose at least one entry.").max(500, "Choose fewer entries.") });
