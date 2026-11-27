import Link from "next/link";
import { ArrowLeft, Cpu } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { ConnectionCard, type ActivityRow, type ConnectionRow } from "@/components/integrations/connection-card";
import { StatusPoller } from "@/components/integrations/connection-actions";
import { LIVE_STATUSES } from "@/lib/integrations/lifecycle";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/workspace";

export const metadata = { title: "Integrations" };

// Server-side clock read lives outside the component body (render must stay pure).
const seenWithin = (iso: string | null, ms: number) => !!iso && Date.now() - new Date(iso).getTime() < ms;

const COLUMNS = "id, workspace_id, provider, label, status, status_code, status_message, key_hint, cj_level, qps_limit, max_daily_points_pct, points_total, points_remaining, points_used_today, points_seen_at, access_expires_at, refresh_expires_at, connected_by, connected_at, last_validated_at, last_success_at, last_error_at, ip_whitelisted, webhook_state, token_renewal_failures, disconnected_at, created_at, updated_at";

export default async function IntegrationsPage() {
  const session = await getSession();

  if (session.mode !== "cloud") {
    return (
      <>
        <BackLink />
        <PageHeader eyebrow="Settings" title="Integrations" description="Connect your own accounts to go beyond the demo dataset." />
        <div className="surface p-6 text-sm">
          <p className="font-medium">Sign in to manage integrations</p>
          <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted-foreground">You are in demo mode, where nothing is stored on a server. Create an account to connect your own CJ account securely.</p>
          <Link href="/login?next=/app/settings/integrations" className="mt-4 inline-block text-sm font-medium text-primary hover:underline">Sign in or create an account</Link>
        </div>
      </>
    );
  }

  const supabase = await createClient();
  const [{ data: rows, error }, { data: nodes }] = await Promise.all([
    supabase.from("connections").select(COLUMNS).eq("workspace_id", session.workspace.id).order("created_at", { ascending: false }),
    supabase.from("worker_nodes").select("id, label, status, last_seen_at"),
  ]);
  const connections = (rows ?? []) as ConnectionRow[];
  const current = (provider: "cj" | "anthropic") => connections.find((c) => c.provider === provider && c.status !== "disconnected") ?? null;
  const canManage = session.role === "owner" || session.role === "admin";
  const cj = current("cj");
  const anthropic = current("anthropic");
  const recent = async (connection: ConnectionRow | null): Promise<ActivityRow[]> => {
    if (!connection) return [];
    const { data } = await supabase.from("integration_events").select("id, kind, severity, message, created_at, meta").eq("connection_id", connection.id).order("created_at", { ascending: false }).limit(8);
    return (data ?? []) as ActivityRow[];
  };
  const [cjActivity, aiActivity] = await Promise.all([recent(cj), recent(anthropic)]);
  const polling = [cj, anthropic].some((c) => !!c && LIVE_STATUSES.has(c.status));
  const engineOnline = (nodes ?? []).some((n) => n.status === "online" && seenWithin(n.last_seen_at, 120_000));

  return (
    <>
      <BackLink />
      <PageHeader
        eyebrow="Settings"
        title="Integrations"
        description="Bring your own accounts. Arcatic never uses a shared CJ or AI key — each workspace connects its own, and credentials stay on the server."
        actions={<span className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs text-muted-foreground"><Cpu className="size-3.5" /> Sync engine: {engineOnline ? "online" : "not running yet"}</span>}
      />
      <StatusPoller active={polling} />
      {error ? (
        <div role="alert" className="surface p-5 text-sm"><p className="font-medium text-[var(--score-low)]">We couldn’t load your connections.</p><p className="mt-1 text-xs text-muted-foreground">Please refresh. If this keeps happening, contact support.</p></div>
      ) : (
        <div className="grid max-w-4xl gap-6">
          <ConnectionCard provider="cj" connection={cj} canManage={canManage} engineOnline={engineOnline} activity={cjActivity} />
          <ConnectionCard provider="anthropic" connection={anthropic} canManage={canManage} engineOnline={engineOnline} activity={aiActivity} />
        </div>
      )}
    </>
  );
}

function BackLink() {
  return <Link href="/app/settings" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Settings</Link>;
}
