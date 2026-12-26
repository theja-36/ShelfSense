/**
 * Pure helpers for the Usage page (no I/O, unit-tested). The database is the authority for every limit and role rule here
 * (budget_set_cap, budget_status, reserve_budget); these give typed input and fixed, user-safe text.
 */
import { z } from "zod";
import { DEFAULT_SUPPLIER } from "../suppliers/registry";

/** Wording names the supplier from the registry, so it follows when another supplier is shown. */
const SUPPLIER = DEFAULT_SUPPLIER.name;

/** Choices below the standard 60 % share. "standard" removes the workspace's own cap. */
export const CAP_CHOICES = [55, 50, 45, 40, 35, 30, 25, 20, 15, 10] as const;
export const CapInput = z.object({ pct: z.enum(["standard", ...CAP_CHOICES.map(String)]).transform((v) => (v === "standard" ? null : Number(v))) });

/** The row budget_status returns. */
export interface BudgetStatus {
  period_key: string; used: number; reserved: number; limit: number; remaining: number; resets_at: string;
  share_pct: number; ceiling_pct: number; cap_pct: number | null; override_until: string | null;
  supplier_total: number | null; supplier_remaining: number | null; supplier_used_today: number | null; supplier_seen_at: string | null;
  reserve_points: number | null; floor_room: number | null;
  state: string; blocked_by: string | null;
}

export const num = (n: number) => n.toLocaleString("en-US");
const pad = (n: number) => String(n).padStart(2, "0");
/** "14:03 UTC", or "26 Nov, 14:03 UTC" when it is not from the day `today` (YYYY-MM-DD). */
export function utcWhen(iso: string, today?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "unknown";
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
  return today && d.toISOString().slice(0, 10) === today ? time : `${dayLabel(d.toISOString().slice(0, 10))}, ${time}`;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "27 Nov" from a YYYY-MM-DD day key (a UTC day, so no time zone conversion). */
export const dayLabel = (key: string) => `${Number(key.slice(8, 10))} ${MONTHS[Number(key.slice(5, 7)) - 1] ?? "?"}`;

/** Rounded down, so it never reads 100 % while points are still left. */
export const usedPct = (used: number, reserved: number, limit: number) => (limit > 0 ? Math.min(100, Math.floor((100 * (used + reserved)) / limit)) : 100);

export interface Notice { tone: "warn" | "bad"; title: string; body: string }

/** What the banner says: why paid work is stopped or close to stopping, and when that ends. Null when there is nothing to say. */
export function budgetNotice(b: BudgetStatus | null | undefined, supplier: string = DEFAULT_SUPPLIER.name): Notice | null {
  if (!b || b.state === "ok" || b.state === "none") return null;
  const reset = "It resets at 00:00 UTC.";
  const reserve = b.blocked_by === "reserve" && b.reserve_points !== null;
  const reported = reserve && b.supplier_remaining !== null
    ? `${supplier} last reported ${num(b.supplier_remaining)} points left${b.supplier_seen_at ? ` (${utcWhen(b.supplier_seen_at, b.period_key)})` : ""}, and ${num(b.reserve_points!)} of them are kept for your other ${supplier} tools.`
    : "";
  const cap = b.cap_pct !== null && b.cap_pct < b.ceiling_pct ? ` Your own cap is ${b.cap_pct} %.` : "";
  if (b.state === "blocked") {
    return reserve
      ? { tone: "bad", title: `Paused to keep ${supplier} points for your other tools`, body: `${reported} Searches, detail loads and updates that cost points wait until the day resets. ${reset} What was already saved is kept.` }
      : { tone: "bad", title: `Today’s ${supplier} points limit is used up`, body: `${num(b.used + b.reserved)} of ${num(b.limit)} points are spent or held.${cap} Searches, detail loads and updates that cost points wait until the day resets. ${reset} What was already saved is kept.` };
  }
  if (reserve) return { tone: "warn", title: `Only ${num(b.remaining)} ${supplier} points can be used before your reserve`, body: `${reported} ${reset}` };
  return { tone: "warn", title: `${usedPct(b.used, b.reserved, b.limit)} % of today’s ${supplier} points limit is in use`, body: `${num(b.remaining)} points are left.${cap} ${reset}` };
}

const ACTIVITY: Record<string, string> = {
  discovery: "Product searches", hydrate: "Loading product details", refresh: "Scheduled updates",
  webhook_refresh: `Updates after ${SUPPLIER} alerts`, webhook_sync: `Setting up ${SUPPLIER} alerts`, saved_search: "Scheduled searches",
};
export const activityLabel = (kind: string | null | undefined) => (kind && ACTIVITY[kind]) || "Other";
/** Runs the Sync history lists (alert set-up runs are not shown there). */
export const hasHistory = (kind: string | null | undefined) => kind === "discovery" || kind === "saved_search" || kind === "hydrate" || kind === "refresh" || kind === "webhook_refresh";

export interface Receipt { entry_id: number; at: string; period_key: string; job_id: string | null; job_kind: string | null; points: number; held: number; status: string; pct: number | null }

export function receiptText(r: Pick<Receipt, "status" | "points" | "pct" | "job_kind">): { what: string; outcome: string; points: number | null } {
  if (r.status === "cap") return { what: "Your own cap", outcome: r.pct === null ? "Removed" : `Set to ${r.pct} %`, points: null };
  if (r.status === "override") return { what: "Arcatic staff", outcome: r.pct === null ? "Raise withdrawn" : `Share raised to ${r.pct} %`, points: null };
  const what = activityLabel(r.job_kind);
  switch (r.status) {
    case "charged": return { what, outcome: r.points > 0 ? "Charged" : "Not charged", points: r.points };
    case "returned": return { what, outcome: "Not charged", points: r.points };
    case "assumed": return { what, outcome: `Counted as spent (the run stopped before ${SUPPLIER}’s answer)`, points: r.points };
    default: return { what, outcome: "Held while running", points: r.points };
  }
}

export interface UsageDay { period_key: string; used: number; reserved: number; limit_snapshot: number }
export interface BreakdownRow { period_key: string; kind: string; points: number }

/** Newest first: each day with its total and the kinds of work behind it. */
export function recentDays(days: UsageDay[], breakdown: BreakdownRow[], max = 14) {
  return [...days].sort((a, b) => b.period_key.localeCompare(a.period_key)).slice(0, max).map((d) => ({
    day: d.period_key, points: d.used + d.reserved, limit: d.limit_snapshot,
    parts: breakdown.filter((b) => b.period_key === d.period_key).sort((a, b) => b.points - a.points),
  }));
}

export interface LedgerRow { id: number; created_at: string; period_key: string; kind: string; delta: number; job_id: string | null; reservation_id: string | null; meta: unknown }

const ENTRY: Record<string, string> = { reserve: "held", settle: "settled", refund: "returned", expire: "expired_counted_as_spent", cap: "own_cap", override: "staff_override" };
/** Quote when needed, and never let a cell start like a spreadsheet formula (numbers are left as they are). */
export function csvCell(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (typeof v !== "number" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const LEDGER_HEADER = ["time_utc", "day_utc", "entry", "points_change", "activity", "run_id", "hold_id", "share_pct"];

/** The append-only ledger as CSV. Only fixed words, ids, numbers and times: no titles, search words or who did it. */
export function ledgerCsv(rows: LedgerRow[], kinds: Map<string, string>): string {
  const lines = rows.map((r) => {
    const pct = r.meta && typeof r.meta === "object" ? (r.meta as { pct?: unknown }).pct : undefined;
    return [r.created_at, r.period_key, ENTRY[r.kind] ?? r.kind, r.delta, r.job_id ? activityLabel(kinds.get(r.job_id)) : "", r.job_id, r.reservation_id, typeof pct === "number" ? pct : null].map(csvCell).join(",");
  });
  return [LEDGER_HEADER.join(","), ...lines].join("\r\n") + "\r\n";
}
