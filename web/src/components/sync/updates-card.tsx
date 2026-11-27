import Link from "next/link";
import { DisableAlertsButton, EnableAlertsDialog, ScheduleForm } from "@/components/sync/updates-controls";
import { MAX_TRACKED } from "@/lib/catalog/catalog";
import { alertsFailureText, alertsView, pausedText, waitingText } from "@/lib/updates/updates";

const TONE = { live: "var(--score-good)", good: "var(--score-great)", warn: "var(--score-mid)", idle: "var(--muted-foreground)" } as const;

export interface UpdatesCardProps {
  connection: { id: string; status: string; webhook_state: string; refresh_every_hours: number | null; refresh_paused_reason: string | null; refresh_wait_until: string | null; refresh_wait_reason: string | null };
  tracked: number;
  subscribed: number;
  dailyLimit: number | null;
  /** the newest attempt to change alerts at CJ, if any */
  lastAlertJob: { status: string; error_code: string | null } | null;
  canManage: boolean;
}

export function UpdatesCard({ connection: c, tracked, subscribed, dailyLimit, lastAlertJob, canManage }: UpdatesCardProps) {
  const active = c.status === "active";
  const view = alertsView(c.webhook_state);
  const waiting = c.refresh_every_hours || c.webhook_state === "on" ? waitingText(c.refresh_wait_reason, c.refresh_wait_until) : null;
  const tone = TONE[view.tone];
  const failed = lastAlertJob && (lastAlertJob.status === "failed" || lastAlertJob.status === "dead") ? alertsFailureText(lastAlertJob.error_code) : null;
  const blocked = !canManage ? "Only workspace admins can change this." : !active ? "Your CJ connection isn’t active." : undefined;
  return (
    <section className="surface p-5" aria-labelledby="upd-h">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="upd-h" className="text-base font-semibold">Automatic updates</h2>
        <p className="text-xs text-muted-foreground"><Link href="/app/catalog?tracked=yes" className="tabular font-medium text-primary hover:underline">{tracked} of {MAX_TRACKED}</Link> products tracked</p>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Both are off until you turn them on. They only cover tracked products, which you choose in the <Link href="/app/catalog" className="font-medium text-primary hover:underline">Catalog</Link>.</p>

      {waiting && <p role="status" className="mt-3 rounded-xl border bg-muted/30 p-3 text-xs text-[var(--score-mid)]">{waiting}</p>}

      <div className="mt-4 grid gap-5 md:grid-cols-2">
        <div>
          {c.refresh_paused_reason && <p role="alert" className="mb-2 text-xs text-[var(--score-low)]">{pausedText(c.refresh_paused_reason)}</p>}
          <ScheduleForm connectionId={c.id} hours={c.refresh_every_hours} tracked={tracked} dailyLimit={dailyLimit} disabledReason={blocked} />
        </div>
        <div className="grid content-start gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-medium">CJ change alerts</h3>
            <span role="status" className="inline-flex h-6 items-center rounded-full border px-2.5 text-xs font-medium" style={{ color: tone, borderColor: `color-mix(in oklch, ${tone} 30%, transparent)`, background: `color-mix(in oklch, ${tone} 10%, transparent)` }}>{view.label}</span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">{view.body}{c.webhook_state === "on" ? ` ${subscribed} of ${tracked} tracked products are subscribed.` : ""}</p>
          {failed && <p role="alert" className="text-xs text-[var(--score-low)]">Last attempt: {failed}{c.webhook_state === "off" ? "" : " We’ll try again."}</p>}
          {canManage && active ? (
            <div className="flex flex-wrap gap-2">
              {view.canEnable && <EnableAlertsDialog connectionId={c.id} />}
              {view.canDisable && <DisableAlertsButton connectionId={c.id} />}
            </div>
          ) : <p className="text-xs text-muted-foreground">{blocked}</p>}
        </div>
      </div>
    </section>
  );
}
