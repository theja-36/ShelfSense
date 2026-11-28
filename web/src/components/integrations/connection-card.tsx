import { Clock3, KeyRound, ShieldCheck } from "lucide-react";
import type { Database } from "@/lib/supabase/database.types";
import { providerName, renewalWarning, statusGuide } from "@/lib/integrations/lifecycle";
import { SUPPLIERS, supplierByKey, type Supplier } from "@/lib/suppliers/registry";
import { StatusChip, type ConnectionStatus } from "./status-chip";
import { CheckAgainButton, ConnectAnthropicDialog, ConnectSupplierDialog, DisconnectDialog, RotateKeyDialog } from "./connection-actions";

export type ConnectionRow = Database["public"]["Tables"]["connections"]["Row"];
export interface ActivityRow { id: number; kind: string; severity: string; message: string | null; created_at: string; meta?: unknown }

const AI = {
  name: "Anthropic (Claude)",
  blurb: "Your own Anthropic account, for Claude-written copy billed to you by Anthropic. You ask for each listing draft yourself, on a pipeline product’s page.",
  empty: {
    title: "No Anthropic key connected yet",
    admin: "Add your own Anthropic API key. It is stored encrypted on the server and never shown again. It is used only when you press “Write with Claude” on a pipeline product from your supplier.",
    other: "Only workspace admins can connect integrations. Ask an admin to connect your Anthropic account.",
  },
};
const supplierCard = (s: Supplier) => ({
  name: s.title,
  blurb: s.blurb,
  empty: {
    title: `No ${s.name} account connected yet`,
    admin: `Connect your own ${s.name} API key. It is stored encrypted on the server and never shown again.`,
    other: `Only workspace admins can connect integrations. Ask an admin to connect your ${s.name} account.`,
  },
});
/** Every provider the screen can show: the registry's suppliers, then the AI service. */
export const CARD_PROVIDERS = [...SUPPLIERS.map((s) => s.key), "anthropic"];

// Deterministic (server-rendered, UTC) so there is no hydration mismatch.
const fmt = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(iso)) + " UTC" : "—");

const KIND_LABEL: Record<string, string> = {
  connect_requested: "Connection created", secret_stored: "Key saved", secret_rotated: "Key replaced", secret_read: "Key read by the sync engine",
  status_changed: "Status changed", disconnect_requested: "Disconnect requested", disconnected: "Disconnected", validation_requested: "Check requested",
  connection_conflict: "Account conflict", job_succeeded: "Check finished", job_cancelled: "Check superseded", copy_written: "Draft written",
  refresh_schedule_set: "Update schedule changed", refresh_paused: "Scheduled updates stopped", refresh_waiting: "Updates waiting",
  connection_recovered: "Access restored", token_renewal_failing: "Access renewal failing",
  webhook_enable_requested: "Alerts requested", webhook_enabled: "Alerts on", webhook_disable_requested: "Alerts being turned off", webhook_disabled: "Alerts off",
  webhook_rejected: "Alert rejected", subscribe_refused: "Some alerts refused",
};

export function ConnectionCard({ provider, connection, canManage, engineOnline = true, activity = [] }: {
  provider: string; connection: ConnectionRow | null; canManage: boolean; engineOnline?: boolean; activity?: ActivityRow[];
}) {
  const supplier = supplierByKey(provider);
  const p = supplier ? supplierCard(supplier) : AI;
  const empty = p.empty;
  const label = (kind: string, meta?: unknown) => {
    if (kind === "validated") return `Verified with ${providerName(provider)}`;
    // the same job events serve key checks and writing
    if (kind.startsWith("job_") && (meta as { kind?: string } | null | undefined)?.kind === "ai_copy") return { job_succeeded: "Writing finished", job_failed: "Writing failed", job_cancelled: "Writing cancelled", job_retry_scheduled: "Writing will be retried" }[kind] ?? "Writing";
    return KIND_LABEL[kind] ?? kind.replaceAll("_", " ");
  };
  const live = connection && connection.status !== "disconnected";
  const guide = live ? statusGuide(connection.status, connection.status_code, provider) : null;
  const waiting = live && (connection.status === "verifying" || connection.status === "pending");
  const renewal = live ? renewalWarning(connection.status, connection.token_renewal_failures, connection.access_expires_at, undefined, provider) : null;
  return (
    <section className="surface p-5" aria-labelledby={`conn-${provider}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={`conn-${provider}`} className="text-base font-semibold">{p.name}</h2>
          <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted-foreground">{p.blurb}</p>
        </div>
        <StatusChip status={(live ? connection.status : "disconnected") as ConnectionStatus} />
      </div>

      {live && guide && (guide.headline || guide.body || connection.status_message) && (
        <div className="mt-4 rounded-xl border bg-muted/30 p-3 text-sm" role="status">
          {guide.headline && <p className="font-medium">{guide.headline}</p>}
          {guide.body && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{guide.body}</p>}
          {connection.status_message && connection.status !== "active" && connection.status !== "verifying" && <p className="mt-1 text-xs text-muted-foreground">Details: {connection.status_message}</p>}
          {waiting && !engineOnline && <p className="mt-1 text-xs text-[var(--score-mid)]">The sync engine isn’t running right now, so verification will start as soon as it is. Your key is safely stored.</p>}
        </div>
      )}

      {renewal && <p role="alert" className="mt-4 rounded-xl border bg-muted/30 p-3 text-xs text-[var(--score-mid)]">{renewal}</p>}

      {live ? (
        <dl className="mt-4 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <div><dt className="text-[11px] uppercase tracking-wider text-muted-foreground">Name</dt><dd className="truncate">{connection.label}</dd></div>
          <div><dt className="flex items-center gap-1 text-[11px] uppercase tracking-wider text-muted-foreground"><KeyRound className="size-3" /> Key</dt><dd className="font-mono text-xs">{connection.key_hint ?? "—"}</dd></div>
          <div><dt className="text-[11px] uppercase tracking-wider text-muted-foreground">Connected</dt><dd>{fmt(connection.connected_at)}</dd></div>
          <div><dt className="text-[11px] uppercase tracking-wider text-muted-foreground">Last verified</dt><dd>{fmt(provider === "anthropic" && connection.status !== "active" ? null : connection.last_validated_at)}</dd></div>
          {supplier && (
            <>
              <div><dt className="text-[11px] uppercase tracking-wider text-muted-foreground">Last successful sync</dt><dd>{fmt(connection.last_success_at)}</dd></div>
              <div><dt className="text-[11px] uppercase tracking-wider text-muted-foreground">{supplier.name} level</dt><dd>{connection.account_level} · {connection.qps_limit} req/s</dd></div>
            </>
          )}
        </dl>
      ) : (
        <div className="mt-4 rounded-xl border border-dashed p-4 text-sm">
          <p className="flex items-center gap-2 font-medium"><Clock3 className="size-4 text-primary" /> {empty.title}</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{canManage ? empty.admin : empty.other}</p>
        </div>
      )}

      {canManage && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {live && connection && guide ? (
            <>
              {guide.actions.includes("recheck") && <CheckAgainButton connectionId={connection.id} provider={provider} />}
              {guide.actions.includes("replace") && <RotateKeyDialog connectionId={connection.id} provider={provider} alertsOn={connection.webhook_state !== "off"} />}
              {guide.actions.includes("disconnect") && <DisconnectDialog connectionId={connection.id} provider={provider} alertsOn={connection.webhook_state !== "off"} />}
            </>
          ) : supplier ? <ConnectSupplierDialog provider={supplier.key} /> : <ConnectAnthropicDialog />}
        </div>
      )}

      {live && activity.length > 0 && (
        <details className="mt-4 text-xs">
          <summary className="cursor-pointer select-none text-muted-foreground hover:text-foreground">Recent activity</summary>
          <ul className="mt-2 grid gap-1">
            {activity.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-dashed py-1 last:border-0">
                <span><span className="font-medium">{label(e.kind, e.meta)}</span>{e.message && e.message !== label(e.kind, e.meta) ? <span className="text-muted-foreground"> · {e.message}</span> : null}</span>
                <time className="text-muted-foreground" dateTime={e.created_at}>{fmt(e.created_at)}</time>
              </li>
            ))}
          </ul>
        </details>
      )}

      <p className="mt-4 flex items-start gap-2 border-t pt-3 text-xs text-muted-foreground"><ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-[var(--score-great)]" /> Credentials are stored encrypted on the server. They are never sent back to your browser, and only the sync engine can decrypt them.</p>
    </section>
  );
}
