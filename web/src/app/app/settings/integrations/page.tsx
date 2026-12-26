import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { DockArt, type Dock } from "@/components/art/scenes";
import { SUPPLIERS, supplierByKey } from "@/lib/suppliers/registry";
import { CARD_PROVIDERS, ConnectionCard, type ActivityRow, type ConnectionRow } from "@/components/integrations/connection-card";
import { StatusPoller } from "@/components/integrations/connection-actions";
import { LIVE_STATUSES } from "@/lib/integrations/lifecycle";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/workspace";

export const metadata = { title: "Integrations" };

// Server-side clock read lives outside the component body (render must stay pure).
const seenWithin = (iso: string | null, ms: number) => !!iso && Date.now() - new Date(iso).getTime() < ms;

const COLUMNS = "id, workspace_id, provider, label, status, status_code, status_message, key_hint, account_level, qps_limit, max_daily_points_pct, points_total, points_remaining, points_used_today, points_seen_at, access_expires_at, refresh_expires_at, connected_by, connected_at, last_validated_at, last_success_at, last_error_at, ip_whitelisted, webhook_state, token_renewal_failures, disconnected_at, created_at, updated_at";

export default async function IntegrationsPage() {
  const session = await getSession();

  if (session.mode !== "cloud") {
    return (
      <>
        <BackLink />
        <PageHeader title="Integrations" description="Each supplier and AI account you connect gets its own dock. Sign in to open one" />
        <div className="surface overflow-hidden">
          <div className="border-b bg-raised/40 px-6 pt-6"><DockArt docks={[...SUPPLIERS.map((s) => ({ label: s.name, state: "closed" as const })), { label: "Claude", state: "closed" }, { label: "More", state: "empty" }]} className="mx-auto max-w-2xl" title="Loading docks, all closed" /></div>
          <div className="p-6">
            <p className="text-[16px] font-medium">Sign in to connect your accounts</p>
            <p className="mt-1 max-w-xl text-[14px] leading-[22px] text-muted-foreground">Demo mode stores nothing on a server. With an account, you connect your own supplier and AI keys and they stay encrypted on the server.</p>
            <Link href="/login?next=/app/settings/integrations" className="mt-4 inline-flex h-9 items-center rounded-[10px] bg-primary px-3.5 text-[14px] font-medium text-primary-foreground transition-colors hover:bg-[color-mix(in_oklch,var(--primary),black_10%)]">Sign in or create an account</Link>
          </div>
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
  const current = (provider: string) => connections.find((c) => c.provider === provider && c.status !== "disconnected") ?? null;
  const canManage = session.role === "owner" || session.role === "admin";
  const shown = CARD_PROVIDERS.map((provider) => ({ provider, connection: current(provider) }));
  const recent = async (connection: ConnectionRow | null): Promise<ActivityRow[]> => {
    if (!connection) return [];
    const { data } = await supabase.from("integration_events").select("id, kind, severity, message, created_at, meta").eq("connection_id", connection.id).order("created_at", { ascending: false }).limit(8);
    return (data ?? []) as ActivityRow[];
  };
  const activity = await Promise.all(shown.map((c) => recent(c.connection)));
  const polling = shown.some(({ connection: c }) => !!c && LIVE_STATUSES.has(c.status));
  const engineOnline = (nodes ?? []).some((n) => n.status === "online" && seenWithin(n.last_seen_at, 120_000));

  const doorState = (c: ConnectionRow | null): Dock["state"] => (c && c.status === "active" ? "open" : "closed");
  const docks: Dock[] = [
    ...shown.map(({ provider, connection }) => ({ label: supplierByKey(provider)?.name ?? "Claude", state: doorState(connection) })),
    { label: "More", state: "empty" },
  ];
  const supplierCards = shown.map((c, i) => ({ ...c, activity: activity[i] })).filter((c) => !!supplierByKey(c.provider));
  const aiCards = shown.map((c, i) => ({ ...c, activity: activity[i] })).filter((c) => !supplierByKey(c.provider));
  const openCount = docks.filter((d) => d.state === "open").length;

  return (
    <>
      <BackLink />
      <PageHeader
        title="Integrations"
        description="Every workspace brings its own accounts. No shared supplier or AI key exists; each one you connect is stored encrypted and used only for your workspace"
        actions={
          <span className="inline-flex h-8 items-center gap-2 rounded-[8px] border bg-card px-3 text-[13px] text-muted-foreground">
            <span aria-hidden className={engineOnline ? "size-2 rounded-full bg-[var(--score-great)] anim-beacon" : "size-2 rounded-full bg-[var(--steel)]"} />
            Sync engine {engineOnline ? "online" : "not running yet"}
          </span>
        }
      />
      <StatusPoller active={polling} />

      <section className="surface mb-10 overflow-hidden" aria-label="Loading docks">
        <div className="border-b bg-raised/40 px-4 pt-6 sm:px-8">
          <DockArt docks={docks} className="mx-auto max-w-3xl" title={`${openCount} of ${docks.length - 1} docks open`} />
        </div>
        <div className="grid gap-4 p-5 sm:grid-cols-[1fr_auto] sm:items-center">
          <div>
            <p className="text-[16px] font-medium"><span className="tabular font-mono">{openCount}</span> of <span className="tabular font-mono">{docks.length - 1}</span> docks open</p>
            <p className="mt-1 max-w-2xl text-[14px] leading-[22px] text-muted-foreground">One door per account. A door opens once its key is verified. The empty door is where further suppliers plug in: each new supplier is added through the same supplier contract, with no change to your catalog or pipeline</p>
          </div>
          <ul className="flex flex-wrap gap-2 text-[13px] text-muted-foreground">
            <li className="inline-flex items-center gap-1.5"><span aria-hidden className="h-2 w-4 rounded-[2px] bg-[var(--hivis)]" /> Open</li>
            <li className="inline-flex items-center gap-1.5"><span aria-hidden className="h-2 w-4 rounded-[2px] bg-[var(--steel-light)]" /> Closed</li>
            <li className="inline-flex items-center gap-1.5"><span aria-hidden className="h-2 w-4 rounded-[2px] border border-dashed border-[var(--steel)]" /> Free</li>
          </ul>
        </div>
      </section>

      {error ? (
        <div role="alert" className="surface p-5"><p className="text-[14px] font-medium text-[var(--score-low)]">We couldn’t load your connections</p><p className="mt-1 text-[13px] text-muted-foreground">Refresh the page. If it keeps happening, contact support.</p></div>
      ) : (
        <div className="grid max-w-4xl gap-10">
          <section aria-labelledby="group-suppliers">
            <div className="mb-4 flex items-baseline justify-between gap-3">
              <h2 id="group-suppliers" className="text-[18px] font-medium">Suppliers</h2>
              <p className="text-[13px] text-muted-foreground">Where products and stock come from</p>
            </div>
            <div className="grid gap-4">
              {supplierCards.map(({ provider, connection, activity: a }) => <ConnectionCard key={provider} provider={provider} connection={connection} canManage={canManage} engineOnline={engineOnline} activity={a} />)}
            </div>
          </section>
          <section aria-labelledby="group-ai">
            <div className="mb-4 flex items-baseline justify-between gap-3">
              <h2 id="group-ai" className="text-[18px] font-medium">AI</h2>
              <p className="text-[13px] text-muted-foreground">Writes listing drafts you approve</p>
            </div>
            <div className="grid gap-4">
              {aiCards.map(({ provider, connection, activity: a }) => <ConnectionCard key={provider} provider={provider} connection={connection} canManage={canManage} engineOnline={engineOnline} activity={a} />)}
            </div>
          </section>
        </div>
      )}
    </>
  );
}

function BackLink() {
  return <Link href="/app/settings" className="mb-4 inline-flex items-center gap-1.5 text-[14px] text-muted-foreground transition-colors hover:text-foreground"><ArrowLeft className="size-4" /> Settings</Link>;
}
