import { KeyRound, ShieldCheck } from "lucide-react";
import { SkuTag } from "@/components/sku-tag";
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

function Item({ term, children, mono }: { term: React.ReactNode; children: React.ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] text-muted-foreground">{term}</dt>
      <dd className={mono ? "mt-1 truncate font-mono text-[13px]" : "mt-1 truncate text-[14px]"}>{children}</dd>
    </div>
  );
}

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
    <section className="surface overflow-hidden" aria-labelledby={`conn-${provider}`}>
      <div className="flex flex-wrap items-start justify-between gap-4 p-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id={`conn-${provider}`} className="text-[16px] font-medium">{p.name}</h3>
            <SkuTag title="Provider key">{provider}</SkuTag>
          </div>
          <p className="mt-1.5 max-w-xl text-[13px] leading-5 text-muted-foreground">{p.blurb}</p>
        </div>
        <StatusChip status={(live ? connection.status : "disconnected") as ConnectionStatus} />
      </div>

      {live && guide && (guide.headline || guide.body || connection.status_message) && (
        <div className="mx-5 mb-4 rounded-[10px] bg-raised p-3 text-[14px]" role="status">
          {guide.headline && <p className="font-medium">{guide.headline}</p>}
          {guide.body && <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">{guide.body}</p>}
          {connection.status_message && connection.status !== "active" && connection.status !== "verifying" && <p className="mt-1 text-[13px] text-muted-foreground">Details: {connection.status_message}</p>}
          {waiting && !engineOnline && <p className="mt-1 text-[13px] text-[var(--score-mid)]">The sync engine isn’t running right now, so verification starts as soon as it is. Your key is stored safely.</p>}
        </div>
      )}

      {renewal && <p role="alert" className="mx-5 mb-4 rounded-[10px] border border-[color-mix(in_oklab,var(--score-mid),transparent_60%)] p-3 text-[13px] text-[var(--score-mid)]">{renewal}</p>}

      {live ? (
        <dl className="grid gap-x-6 gap-y-4 border-t px-5 py-4 sm:grid-cols-2 lg:grid-cols-3">
          <Item term="Name">{connection.label}</Item>
          <Item term={<span className="inline-flex items-center gap-1"><KeyRound className="size-3" /> Key</span>} mono>{connection.key_hint ?? "—"}</Item>
          <Item term="Connected">{fmt(connection.connected_at)}</Item>
          <Item term="Last verified">{fmt(provider === "anthropic" && connection.status !== "active" ? null : connection.last_validated_at)}</Item>
          {supplier && (
            <>
              <Item term="Last successful sync">{fmt(connection.last_success_at)}</Item>
              <Item term={`${supplier.name} account level`}><span className="font-mono text-[13px]">{connection.account_level} · {connection.qps_limit} req/s</span></Item>
            </>
          )}
        </dl>
      ) : (
        <div className="mx-5 mb-4 rounded-[10px] border border-dashed p-4">
          <p className="text-[14px] font-medium">{empty.title}</p>
          <p className="mt-1 text-[13px] leading-5 text-muted-foreground">{canManage ? empty.admin : empty.other}</p>
        </div>
      )}

      {canManage && (
        <div className="flex flex-wrap items-center gap-2 px-5 pb-4">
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
        <details className="group border-t px-5 py-3 text-[13px]">
          <summary className="cursor-pointer select-none text-muted-foreground transition-colors hover:text-foreground">Recent activity <span className="font-mono text-[12px]">{activity.length}</span></summary>
          <ul className="mt-2 grid">
            {activity.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-dashed py-2 last:border-0">
                <span><span className="text-foreground">{label(e.kind, e.meta)}</span>{e.message && e.message !== label(e.kind, e.meta) ? <span className="text-muted-foreground"> · {e.message}</span> : null}</span>
                <time className="font-mono text-[12px] text-muted-foreground" dateTime={e.created_at}>{fmt(e.created_at)}</time>
              </li>
            ))}
          </ul>
        </details>
      )}

      <p className="flex items-start gap-2 border-t bg-raised/50 px-5 py-3 text-[12px] leading-[18px] text-muted-foreground"><ShieldCheck className="mt-px size-3.5 shrink-0" /> Stored encrypted on the server. Never sent back to your browser; only the sync engine can decrypt it</p>
    </section>
  );
}
