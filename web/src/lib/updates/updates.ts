/**
 * Pure helpers for "Automatic updates" (scheduled refresh and CJ change alerts). No I/O, unit-tested.
 * The database is the authority for every rule here; these give typed input and fixed, user-safe text.
 */
import { z } from "zod";
import { utcWhen } from "../budget/budget";
import { HYDRATE_POINTS } from "../catalog/catalog";
import { DEFAULT_SUPPLIER } from "../suppliers/registry";

/** Wording names the supplier from the registry, so it follows when another supplier is shown. */
const SUPPLIER = DEFAULT_SUPPLIER.name;

export const REFRESH_HOURS = [6, 12, 24, 48, 168] as const;
export const REFRESH_LABEL: Record<(typeof REFRESH_HOURS)[number], string> = {
  6: "Every 6 hours", 12: "Every 12 hours", 24: "Once a day", 48: "Every 2 days", 168: "Once a week",
};

/** Points a day the schedule would use if every tracked product is re-read on time (rounded up). */
export const refreshPointsPerDay = (tracked: number, hours: number) => (tracked > 0 && hours > 0 ? Math.ceil((tracked * HYDRATE_POINTS * 24) / hours) : 0);

export const RefreshInput = z.object({
  connectionId: z.uuid(),
  hours: z.enum(["off", "6", "12", "24", "48", "168"]).transform((v) => (v === "off" ? null : Number(v))),
});
export const AlertsInput = z.object({ connectionId: z.uuid(), enabled: z.enum(["true", "false"]).transform((v) => v === "true") });

export interface AlertsView { tone: "good" | "live" | "warn" | "idle"; label: string; body: string; canEnable: boolean; canDisable: boolean }

export function alertsView(state: string | null | undefined): AlertsView {
  switch (state) {
    case "pending": return { tone: "live", label: "Turning on…", body: `The sync engine is registering the alert address with ${SUPPLIER}.`, canEnable: false, canDisable: true };
    case "on": return { tone: "good", label: "On", body: `${SUPPLIER} tells us when a tracked product or its stock changes, and we re-read it.`, canEnable: false, canDisable: true };
    case "disabling": return { tone: "live", label: "Turning off…", body: `The sync engine is removing the alert address and product subscriptions at ${SUPPLIER}.`, canEnable: false, canDisable: false };
    case "closed": return { tone: "warn", label: `Closed by ${SUPPLIER}`, body: `${SUPPLIER} stopped sending alerts. Turn them on again, or turn them off.`, canEnable: true, canDisable: true };
    default: return { tone: "idle", label: "Off", body: `${SUPPLIER} does not send us anything about your products.`, canEnable: true, canDisable: false };
  }
}

/** Why the last attempt to change alerts at CJ failed. Chosen by code from this table; the stored message is never shown. */
export function alertsFailureText(code: string | null | undefined): string {
  switch (code) {
    case "webhook_url_missing": return `The sync engine has no public web address configured, so ${SUPPLIER} has nowhere to send alerts.`;
    case "supplier_rejected_webhook": return `${SUPPLIER} did not accept the alert address.`;
    case "budget_exceeded": return `Today’s ${SUPPLIER} points limit was reached. It resets at 00:00 UTC.`;
    case "invalid_credentials": return `${SUPPLIER} rejected your key. Replace it in Settings → Integrations.`;
    case "connection_not_active": return `Your ${SUPPLIER} connection isn’t active. Check it in Settings → Integrations.`;
    case "supplier_unavailable": case "network": return `${SUPPLIER} couldn’t be reached.`;
    case "supplier_unreadable": return `${SUPPLIER} answered in a format we couldn’t read.`;
    case "supplier_rejected": return `${SUPPLIER} rejected the request.`;
    default: return "The change didn’t finish.";
  }
}

const WAIT_REASON: Record<string, string> = {
  supplier_unavailable: `${SUPPLIER} couldn’t be reached`,
  ip_limit: `${SUPPLIER} didn’t allow access from our server address`,
  rate_limit: `${SUPPLIER} asked us to slow down`,
  quota: `your ${SUPPLIER} points had run out`,
};

/** Shown while scheduled work waits out a problem on CJ's side. Null when there is no wait left. */
export function waitingText(reason: string | null | undefined, until: string | null | undefined, now: number = Date.now(), what: string = "Automatic updates"): string | null {
  const at = until ? Date.parse(until) : NaN;
  if (!until || !Number.isFinite(at) || at <= now) return null;
  const why = (reason && WAIT_REASON[reason]) || `${SUPPLIER} had a problem`;
  return `${what} are waiting because ${why}. They stay on and try again after ${utcWhen(until, new Date(now).toISOString().slice(0, 10))}.`;
}

/** Shown when the schedule was switched off by itself. */
export function pausedText(code: string | null | undefined): string {
  const why = code === "invalid_credentials" || code === "connection_not_active" || code === "supplier_unavailable" || code === "network" ? ` ${alertsFailureText(code)}` : "";
  return `Scheduled updates were turned off after 5 runs failed in a row.${why} Choose a schedule to start again.`;
}
