import Link from "next/link";
import { DisableAlertsButton, EnableAlertsDialog, ScheduleForm } from "@/components/sync/updates-controls";
import { MAX_TRACKED } from "@/lib/catalog/catalog";
import { alertsFailureText, alertsView, pausedText, waitingText } from "@/lib/updates/updates";
import { DEFAULT_SUPPLIER } from "@/lib/suppliers/registry";

const TONE = { live: "var(--primary)", good: "var(--score-great)", warn: "var(--score-mid)", idle: "var(--steel)" } as const;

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
  const blocked = !canManage ? "Only workspace admins can change this" : !active ? `Your ${DEFAULT_SUPPLIER.name} connection isn’t active` : undefined;
  return (
    <section className="surface overflow-hidden" aria-labelledby="upd-h">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-5 py-4">
        <div>
          <h2 id="upd-h" className="text-[16px] font-medium">Automatic updates</h2>
          <p className="mt-1 text-[13px] leading-5 text-muted-foreground">Both are off until you turn them on. They only cover tracked products, which you choose in the <Link href="/app/catalog" className="font-medium text-foreground underline-offset-4 hover:underline">Catalog</Link></p>
        </div>
        <p className="text-[13px] text-muted-foreground"><Link href="/app/catalog?tracked=yes" className="tabular font-mono text-foreground underline-offset-4 hover:underline">{tracked} of {MAX_TRACKED}</Link> tracked</p>
      </div>

      {waiting && <p role="status" className="mx-5 mt-4 rounded-[10px] border border-dashed p-3 text-[13px] text-[var(--score-mid)]">{waiting}</p>}

      <div className="grid md:grid-cols-2 md:divide-x">
        <div className="p-5">
          {c.refresh_paused_reason && <p role="alert" className="mb-3 text-[13px] text-[var(--score-low)]">{pausedText(c.refresh_paused_reason)}</p>}
          <ScheduleForm connectionId={c.id} hours={c.refresh_every_hours} tracked={tracked} dailyLimit={dailyLimit} disabledReason={blocked} />
        </div>
        <div className="grid content-start gap-3 border-t p-5 md:border-t-0">
          <div className="flex items-center gap-2">
            <h3 className="text-[14px] font-medium">{DEFAULT_SUPPLIER.name} change alerts</h3>
            <span role="status" className="inline-flex h-6 items-center gap-1.5 rounded-[6px] bg-raised px-2 text-[12px] text-secondary-foreground"><span aria-hidden className="size-1.5 rounded-full" style={{ background: tone }} />{view.label}</span>
          </div>
          <p className="text-[13px] leading-5 text-muted-foreground">{view.body}{c.webhook_state === "on" ? ` ${subscribed} of ${tracked} tracked products are subscribed.` : ""}</p>
          {failed && <p role="alert" className="text-[13px] text-[var(--score-low)]">Last attempt: {failed}{c.webhook_state === "off" ? "" : " We’ll try again."}</p>}
          {canManage && active ? (
            <div className="flex flex-wrap gap-2">
              {view.canEnable && <EnableAlertsDialog connectionId={c.id} />}
              {view.canDisable && <DisableAlertsButton connectionId={c.id} />}
            </div>
          ) : <p className="text-[13px] text-muted-foreground">{blocked}</p>}
        </div>
      </div>
    </section>
  );
}
