import Link from "next/link";
import { ArrowRight, Plug } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/page-header";
import { ConveyorArt, DockArt, SpilledCratesArt } from "@/components/art/scenes";
import { SkuTag } from "@/components/sku-tag";
import { buttonVariants } from "@/components/ui/button";
import { StatusPoller } from "@/components/integrations/connection-actions";
import { CancelRunButton, RetryFailedButton, RunForm } from "@/components/sync/sync-controls";
import { UpdatesCard } from "@/components/sync/updates-card";
import { SavedSearchRow, type SavedSearchView } from "@/components/sync/saved-searches";
import { FailedGroupList } from "@/components/sync/failed-items";
import { groupFailures, type FailedRow } from "@/lib/failures/failures";
import { SCHEDULED_SHARE_PCT, MAX_SAVED, savedParams, scheduledShare, scheduleLine, searchPointsPerDay, searchSummary } from "@/lib/searches/searches";
import { waitingText } from "@/lib/updates/updates";
import { budgetPct, itemLabel, itemText, jobLine, LIVE_JOB, type RunKind } from "@/lib/sync/sync";
import { BudgetBanner } from "@/components/budget/budget-banner";
import type { BudgetStatus } from "@/lib/budget/budget";
import { DEFAULT_SUPPLIER } from "@/lib/suppliers/registry";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/workspace";

export const metadata = { title: "Supplier sync" };

const seenWithin = (iso: string | null, ms: number) => !!iso && Date.now() - new Date(iso).getTime() < ms;
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "—");
const TONE: Record<string, string> = { live: "var(--primary)", good: "var(--score-great)", warn: "var(--score-mid)", bad: "var(--score-low)", idle: "var(--steel)" };

interface JobRow { id: string; kind: string; status: string; cancel_requested: boolean; error_code: string | null; title: string | null; pages_planned: number | null; points_used: number; created_at: string; started_at: string | null; finished_at: string | null }
interface ItemRow { job_id: string; item_key: string; status: string; last_error_code: string | null; attempts: number; seen_count: number; new_count: number }
interface CatalogRow { supplier_product_id: string; title: string; category_path: string | null; sell_price_min: number | null; sell_price_max: number | null; currency: string; supplier_name: string | null; list_synced_at: string }

// refresh and webhook_refresh re-read products exactly like a hydrate run, so they are counted and labelled the same way
const kindOf = (j: JobRow): RunKind => (j.kind === "discovery" || j.kind === "saved_search" ? "discovery" : "hydrate");
const nameOf = (j: JobRow) => j.title ?? (kindOf(j) === "discovery" ? "Discovery" : "Product details");
const startedByPerson = (j: JobRow) => j.kind === "discovery" || j.kind === "hydrate";

const price = (r: CatalogRow) => {
  if (r.sell_price_min == null) return "—";
  const a = Number(r.sell_price_min).toFixed(2), b = r.sell_price_max == null ? a : Number(r.sell_price_max).toFixed(2);
  return `${r.currency} ${a === b ? a : `${a}–${b}`}`;
};

export default async function SyncPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  // the run a Usage ledger line points at; only compared with the ids of this workspace's own runs
  const run = (await searchParams).run;
  const session = await getSession();
  if (session.mode !== "cloud") {
    return (
      <>
        <PageHeader eyebrow="Bring in" title="Supplier sync" description="Pull products from the suppliers you connect, with your own keys." />
        <EmptyState
          art={<ConveyorArt />}
          title="Sign in to start the belt"
          body={<>Demo mode stores nothing on a server. Create an account and connect a supplier such as {DEFAULT_SUPPLIER.title} to sync its products.</>}
          action={<Link href="/login?next=/app/sync" className={buttonVariants({ size: "sm" })}>Sign in or create an account</Link>}
        />
      </>
    );
  }

  const supabase = await createClient();
  const ws = session.workspace.id;
  const supplier = DEFAULT_SUPPLIER;
  const canRun = session.role !== "viewer";
  const [conn, nodes, budget, jobsRes, catCount, preview, trackedCount, subscribedCount, alertJob, searchesRes, failedRes] = await Promise.all([
    supabase.from("connections").select("id, status, label, webhook_state, refresh_every_hours, refresh_paused_reason, refresh_wait_until, refresh_wait_reason").eq("workspace_id", ws).eq("provider", supplier.key).neq("status", "disconnected").limit(1).maybeSingle(),
    supabase.from("worker_nodes").select("status, last_seen_at"),
    supabase.rpc("budget_status", { p_workspace: ws, p_provider: supplier.key }),
    supabase.from("sync_jobs").select("id, kind, status, cancel_requested, error_code, title, pages_planned, points_used, created_at, started_at, finished_at").eq("workspace_id", ws).in("kind", ["discovery", "saved_search", "hydrate", "refresh", "webhook_refresh"]).order("created_at", { ascending: false }).limit(20),
    supabase.from("catalog_products").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("provider", supplier.key),
    supabase.from("catalog_products").select("supplier_product_id, title, category_path, sell_price_min, sell_price_max, currency, supplier_name, list_synced_at").eq("workspace_id", ws).eq("provider", supplier.key).order("list_synced_at", { ascending: false }).order("supplier_product_id").limit(25),
    supabase.from("catalog_tracked").select("supplier_product_id", { count: "exact", head: true }).eq("workspace_id", ws).eq("provider", supplier.key).eq("active", true),
    supabase.from("catalog_tracked").select("supplier_product_id", { count: "exact", head: true }).eq("workspace_id", ws).eq("provider", supplier.key).eq("active", true).eq("subscribed", true),
    supabase.from("sync_jobs").select("status, error_code").eq("workspace_id", ws).eq("kind", "webhook_sync").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("saved_searches").select("id, name, params, every_hours, next_run_at, skipped_at, paused_reason").eq("workspace_id", ws).eq("provider", supplier.key).order("created_at").order("name"),
    supabase.rpc("failed_items", { p_workspace: ws }),
  ]);
  const jobs = (jobsRes.data ?? []) as JobRow[];
  const jobIds = jobs.map((j) => j.id);
  const items = jobIds.length ? (((await supabase.from("sync_job_items").select("job_id, item_key, status, last_error_code, attempts, seen_count, new_count").in("job_id", jobIds)).data ?? []) as ItemRow[]) : [];
  const byJob = new Map<string, ItemRow[]>();
  for (const i of items) byJob.set(i.job_id, [...(byJob.get(i.job_id) ?? []), i]);

  const b = budget.data?.[0];
  const searches = searchesRes.data ?? [];
  // the latest runs of each saved search, whether scheduled or started by hand (at most 5 searches, so a small read)
  const searchRuns = (await Promise.all(searches.map((s) => supabase.from("sync_jobs").select("id, status, cancel_requested, error_code, created_at, pages_planned, kind").eq("workspace_id", ws).eq("search_id", s.id).order("created_at", { ascending: false }).limit(1).maybeSingle().then((r) => [s.id, r.data] as const))));
  const lastRunOf = new Map(searchRuns);
  const lastIds = searchRuns.flatMap(([, j]) => (j ? [j.id] : []));
  const lastItems = lastIds.length ? ((await supabase.from("sync_job_items").select("job_id, status, new_count").in("job_id", lastIds)).data ?? []) : [];
  const failedRows = (failedRes.data ?? []) as FailedRow[];
  const cj = conn.data;
  const active = cj?.status === "active";
  const live = jobs.filter((j) => LIVE_JOB.has(j.status));
  // automatic updates never block a new sync (a person's run has priority in the queue); they only show as current work
  const mine = live.find(startedByPerson) ?? null;
  const current = mine ?? live[0] ?? null;
  const alertsChanging = cj?.webhook_state === "pending" || cj?.webhook_state === "disabling";
  const engineOnline = (nodes.data ?? []).some((n) => n.status === "online" && seenWithin(n.last_seen_at, 120_000));
  const products = (preview.data ?? []) as CatalogRow[];
  const lastSynced = products[0]?.list_synced_at ?? null;
  const loadFailed = !!(jobsRes.error || catCount.error || preview.error || searchesRes.error || failedRes.error);
  const canManage = session.role === "owner" || session.role === "admin";

  const blockedReason = !canRun ? "Viewers can look at syncs but not start them"
    : !cj ? `Connect your ${supplier.name} account first`
    : cj.status === "waiting_capacity" ? `${supplier.name} isn’t allowing access from our server address right now. We retry automatically`
    : !active ? `Your ${supplier.name} connection isn’t active yet. Check it in Settings → Integrations`
    : mine ? "A sync is already running for this account" : undefined;

  const views: SavedSearchView[] = searches.map((s) => {
    const prm = savedParams(s.params);
    const last = lastRunOf.get(s.id);
    const rows = last ? lastItems.filter((i) => i.job_id === last.id) : [];
    const state = last ? jobLine(last, rows.filter((i) => i.status === "succeeded").length) : null;
    return {
      id: s.id, name: s.name, summary: searchSummary(prm), pages: prm.maxPages, everyHours: s.every_hours,
      line: scheduleLine(s, prm.maxPages),
      last: last && state ? { when: when(last.created_at), label: state.label, added: rows.reduce((n, i) => n + i.new_count, 0), jobId: last.id, finished: !LIVE_JOB.has(last.status) } : null,
    };
  });
  const scheduled = views.filter((v) => v.everyHours);
  const perDay = scheduled.reduce((n, v) => n + searchPointsPerDay(v.pages, v.everyHours!), 0);
  const share = b ? scheduledShare(b.limit) : null;
  const searchWaiting = scheduled.length ? waitingText(cj?.refresh_wait_reason, cj?.refresh_wait_until, undefined, "Scheduled searches") : null;
  const failedGroups = groupFailures(failedRows).map((g) => ({ ...g, rows: g.rows.map((r) => ({ id: r.item_id, label: r.label, reason: itemText(r.code), when: when(r.failed_at) })) }));
  const failedTotal = failedRows[0]?.total ?? 0;
  const retryBlocked = (products: boolean) => !active ? `Your ${supplier.name} connection isn’t active`
    : live.some((j) => (products ? j.kind === "hydrate" : j.kind === "discovery")) ? `Wait for the ${products ? "product details" : "search"} being fetched now` : undefined;

  const pct = b ? budgetPct(b.used, b.reserved, b.limit) : 0;

  return (
    <>
      <PageHeader
        eyebrow="Bring in"
        title="Supplier sync"
        description={<>Pull a page or two of products from your own {supplier.title} account. Only summary details are saved, and syncing changes nothing in your {supplier.name} account.</>}
        actions={
          <span className="inline-flex h-8 items-center gap-2 rounded-[8px] border bg-card px-3 text-[13px] text-muted-foreground">
            <span aria-hidden className={`size-1.5 rounded-full ${engineOnline ? "bg-[var(--score-great)]" : "bg-[var(--steel)]"}`} />
            Sync engine {engineOnline ? "online" : "not running yet"}
          </span>
        }
      />
      <StatusPoller active={!!current || alertsChanging} />
      {loadFailed ? (
        <EmptyState art={<SpilledCratesArt />} title="We couldn’t load your syncs" body="Refresh the page. If it keeps happening, contact support." action={<Link href="/app/sync" className={buttonVariants({ variant: "outline", size: "sm" })}>Try again</Link>} />
      ) : (
        <div className="grid gap-6">
          {!cj && (
            <section className="surface grid items-center gap-6 p-6 md:grid-cols-[1fr_320px]" aria-label="Connect a supplier">
              <div>
                <h2 className="text-[18px] font-medium">Connect a supplier to open the dock</h2>
                <p className="mt-2 max-w-lg text-[14px] leading-[22px] text-muted-foreground">Arcatic uses your own key for every supplier and never a shared one. {supplier.title} is the first supplier you can connect.</p>
                <Link href="/app/settings/integrations" className={buttonVariants({ size: "sm", className: "mt-4" })}><Plug /> Go to Integrations</Link>
              </div>
              <DockArt docks={[{ label: supplier.name, state: "closed" }, { label: "+", state: "empty" }]} className="max-w-[320px]" />
            </section>
          )}

          <BudgetBanner status={b as BudgetStatus | undefined} />

          <BeltCard current={current} items={current ? byJob.get(current.id) ?? [] : []} canRun={canRun} lastSynced={lastSynced} catalogCount={catCount.count ?? 0} />

          <section className="grid gap-6 lg:grid-cols-[2fr_1fr]">
            <div className="surface p-5 sm:p-6" aria-labelledby="run-h">
              <h2 id="run-h" className="mb-1 text-[16px] font-medium">New sync</h2>
              <p className="mb-5 text-[13px] text-muted-foreground">Results are {supplier.name} catalog results in the order {supplier.name} returns them</p>
              {cj ? <RunForm connectionId={cj.id} disabledReason={blockedReason} save={canManage ? { saved: searches.length, canSchedule: active } : undefined} /> : <p className="text-[13px] text-muted-foreground">{blockedReason}</p>}
            </div>
            <div className="surface flex flex-col p-5 sm:p-6" aria-labelledby="pts-h">
              <h2 id="pts-h" className="text-[13px] text-muted-foreground">{supplier.name} points today</h2>
              {b ? (
                <>
                  <p className="tabular mt-2 font-mono text-[28px] leading-none">{(b.used + b.reserved).toLocaleString("en-US")}</p>
                  <p className="tabular mt-1 text-[13px] text-muted-foreground">of {b.limit.toLocaleString("en-US")} allowed today</p>
                  <div className="mt-4 h-2 overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${supplier.name} points used today`}>
                    <div className="h-full rounded-full bg-primary transition-[width] duration-500 ease-stock" style={{ width: `${pct}%` }} />
                  </div>
                  <p className="mt-4 text-[13px] leading-5 text-muted-foreground">Resets at 00:00 UTC. Arcatic stays under a share of the daily allowance and keeps a reserve for your other tools</p>
                  <Link href="/app/usage" className="mt-auto inline-flex items-center gap-1 pt-4 text-[13px] font-medium text-foreground underline-offset-4 hover:underline">See usage <ArrowRight className="size-3.5" /></Link>
                </>
              ) : <p className="mt-2 text-[13px] text-muted-foreground">Not available right now</p>}
            </div>
          </section>

          {(views.length > 0 || canManage) && (
            <section className="surface overflow-hidden" aria-labelledby="saved-h">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-5 py-4">
                <div>
                  <h2 id="saved-h" className="text-[16px] font-medium">Saved searches</h2>
                  <p className="mt-1 text-[13px] text-muted-foreground">Each run re-reads {supplier.name} catalog results. {supplier.name} gives no reliable listing order, so a repeat run may not find newly listed products</p>
                </div>
                <p className="tabular font-mono text-[12px] text-muted-foreground">{views.length} of {MAX_SAVED}</p>
              </div>
              {searchWaiting && <p role="status" className="mx-5 mt-4 rounded-[10px] border border-dashed p-3 text-[13px] text-[var(--score-mid)]">{searchWaiting}</p>}
              {views.length === 0 ? <p className="p-5 text-[14px] text-muted-foreground">Nothing saved yet. Fill in a search above and save it to run again, by hand or on a schedule</p> : (
                <ul className="divide-y">
                  {views.map((v) => <SavedSearchRow key={`${v.id}:${v.everyHours}`} search={v} canManage={canManage} runBlocked={blockedReason} />)}
                </ul>
              )}
              {scheduled.length > 0 && (
                <p className={`border-t bg-raised/40 px-5 py-3 text-[13px] ${share !== null && perDay > share ? "text-[var(--score-mid)]" : "text-muted-foreground"}`}>
                  Scheduled searches use about <span className="tabular font-mono text-foreground">{perDay.toLocaleString("en-US")}</span> {supplier.name} points a day.
                  {share !== null ? ` Together they may use up to ${SCHEDULED_SHARE_PCT}% of your daily limit (${share.toLocaleString("en-US")} points)${perDay > share ? ", so some runs will wait" : ""}` : ""}
                </p>
              )}
            </section>
          )}

          {(failedGroups.length > 0 || cj) && (
            <section id="failed" className="surface scroll-mt-20 overflow-hidden" aria-labelledby="failed-h">
              <div className="border-b px-5 py-4">
                <h2 id="failed-h" className="text-[16px] font-medium">Failed items{failedTotal > 0 ? <span className="tabular ml-2 font-mono text-[13px] font-normal text-muted-foreground">{failedTotal.toLocaleString("en-US")}</span> : null}</h2>
                <p className="mt-1 text-[13px] text-muted-foreground">Products and search pages that failed and haven’t succeeded since. Dismissing one only removes it from this list</p>
              </div>
              {failedGroups.length === 0 ? (
                <p className="flex items-center gap-2 p-5 text-[14px] text-muted-foreground"><span aria-hidden className="size-1.5 rounded-full bg-[var(--score-great)]" />Nothing needs attention</p>
              ) : (
                <div className="divide-y">
                  {failedGroups.map((g) => <FailedGroupList key={g.key} group={g} canAct={canRun} retryBlocked={retryBlocked(g.products)} />)}
                </div>
              )}
              {failedTotal > failedRows.length && <p className="border-t px-5 py-3 text-[13px] text-muted-foreground">Showing the latest {failedRows.length}</p>}
            </section>
          )}

          {cj && (
            <UpdatesCard connection={cj} tracked={trackedCount.count ?? 0} subscribed={subscribedCount.count ?? 0} dailyLimit={b?.limit ?? null}
              lastAlertJob={alertJob.data ?? null} canManage={canManage} />
          )}

          <section className="surface overflow-hidden" aria-labelledby="hist-h">
            <h2 id="hist-h" className="border-b px-5 py-4 text-[16px] font-medium">Recent runs</h2>
            {jobs.length === 0 ? <p className="p-5 text-[14px] text-muted-foreground">No syncs yet. Start your first one above</p> : (
              <ul className="divide-y">
                {jobs.map((j) => <HistoryRow key={j.id} job={j} items={byJob.get(j.id) ?? []} canRun={canRun} marked={j.id === run} />)}
              </ul>
            )}
          </section>

          <section className="surface overflow-hidden" aria-labelledby="prev-h">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-5 py-4">
              <h2 id="prev-h" className="text-[16px] font-medium">Latest {supplier.name} catalog results <span className="ml-1 font-mono text-[12px] font-normal text-muted-foreground">first 25</span></h2>
              <Link href="/app/catalog" className="inline-flex items-center gap-1 text-[13px] font-medium text-foreground underline-offset-4 hover:underline">Open the catalog <ArrowRight className="size-3.5" /></Link>
            </div>
            {products.length === 0 ? <p className="p-5 text-[14px] text-muted-foreground">Nothing synced yet</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-[14px]">
                  <thead className="border-b bg-raised/50 text-left text-[13px] text-muted-foreground"><tr><th className="h-10 px-5 font-normal">Product</th><th className="hidden h-10 px-3 font-normal md:table-cell">Category</th><th className="h-10 px-3 text-right font-normal">Price</th><th className="hidden h-10 px-5 font-normal sm:table-cell">Supplier</th></tr></thead>
                  <tbody className="divide-y">
                    {products.map((p) => (
                      <tr key={p.supplier_product_id} className="transition-colors hover:bg-raised/40">
                        <td className="max-w-[24rem] px-5 py-2.5"><span className="block truncate" title={p.title}>{p.title}</span><SkuTag className="mt-1">{p.supplier_product_id}</SkuTag></td>
                        <td className="hidden max-w-[14rem] truncate px-3 py-2.5 text-muted-foreground md:table-cell">{p.category_path ?? "—"}</td>
                        <td className="tabular whitespace-nowrap px-3 py-2.5 text-right font-mono text-[13px]">{price(p)}</td>
                        <td className="hidden max-w-[12rem] truncate px-5 py-2.5 text-muted-foreground sm:table-cell">{p.supplier_name ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}

function Chip({ tone, label }: { tone: string; label: string }) {
  const c = TONE[tone] ?? TONE.idle;
  return (
    <span role="status" className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-[6px] bg-raised px-2 text-[12px] text-secondary-foreground">
      <span aria-hidden className={`size-1.5 rounded-full ${tone === "live" ? "anim-beacon" : ""}`} style={{ background: c }} />
      {label}
    </span>
  );
}

/** The conveyor: runs while a job is queued or running, sits still otherwise. */
function BeltCard({ current, items, canRun, lastSynced, catalogCount }: { current: JobRow | null; items: ItemRow[]; canRun: boolean; lastSynced: string | null; catalogCount: number }) {
  if (!current) {
    return (
      <section className="surface grid items-center gap-6 overflow-hidden p-5 sm:p-6 md:grid-cols-[1fr_1.4fr]" aria-label="Sync belt">
        <div>
          <p className="text-[13px] text-muted-foreground">The belt is idle</p>
          <p className="tabular mt-2 font-mono text-[28px] leading-none">{catalogCount.toLocaleString("en-US")}</p>
          <p className="mt-1 text-[13px] text-muted-foreground">products on your shelves · last updated {when(lastSynced)}</p>
        </div>
        <ConveyorArt crates={3} title="Idle conveyor belt" />
      </section>
    );
  }
  const done = items.filter((i) => i.status === "succeeded").length;
  const line = jobLine(current, done, kindOf(current));
  const pct = current.pages_planned ? Math.min(100, Math.round((done / current.pages_planned) * 100)) : 0;
  return (
    <section className="surface overflow-hidden" aria-labelledby="cur-h" aria-live="polite">
      <div className="border-b bg-raised/40 px-5 pt-5 sm:px-6">
        <ConveyorArt running crates={4} title="Conveyor belt carrying products in" className="mx-auto max-w-[720px]" />
      </div>
      <div className="grid gap-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="cur-h" className="text-[16px] font-medium">{startedByPerson(current) ? "Current sync" : current.kind === "saved_search" ? "Scheduled search" : "Updating products"}</h2>
            <Chip tone={line.tone} label={line.label} />
          </div>
          {canRun && <CancelRunButton jobId={current.id} stopping={current.cancel_requested} />}
        </div>
        <p className="text-[14px] text-muted-foreground">{nameOf(current)} · {line.detail} · <span className="tabular font-mono text-foreground">{current.points_used}</span> points used</p>
        <div className="flex items-center gap-3">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={kindOf(current) === "hydrate" ? "Products saved" : "Pages saved"}>
            <div className="h-full rounded-full bg-primary transition-[width] duration-500 ease-stock" style={{ width: `${pct}%` }} />
          </div>
          <span className="tabular w-10 text-right font-mono text-[12px] text-muted-foreground">{pct}%</span>
        </div>
      </div>
    </section>
  );
}

function HistoryRow({ job, items, canRun, marked }: { job: JobRow; items: ItemRow[]; canRun: boolean; marked: boolean }) {
  const done = items.filter((i) => i.status === "succeeded").length;
  const bad = items.filter((i) => i.status === "failed" || i.status === "dead");
  const kind = kindOf(job);
  const line = jobLine(job, done, kind);
  const added = items.reduce((n, i) => n + i.new_count, 0);
  const terminal = !LIVE_JOB.has(job.status);
  return (
    <li id={`job-${job.id}`} aria-current={marked || undefined} className="grid scroll-mt-20 gap-2 px-5 py-4 aria-current:bg-raised/70">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Chip tone={line.tone} label={line.label} />
        <span className="text-[14px] font-medium">{nameOf(job)}</span>
        <span className="font-mono text-[12px] text-muted-foreground">{when(job.created_at)}</span>
        <span className="tabular ml-auto font-mono text-[12px] text-muted-foreground">{job.points_used} points · {added} {kind === "hydrate" ? "loaded" : "new to your catalog"}</span>
      </div>
      <p className="text-[13px] text-muted-foreground">{line.detail}</p>
      {bad.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <ul className="grid gap-1 text-[13px] text-muted-foreground">
            {bad.map((i) => <li key={i.item_key}>{itemLabel(i.item_key)}: {itemText(i.last_error_code)}{i.status === "dead" ? " It was given up after 3 tries." : ""}</li>)}
          </ul>
          {terminal && canRun && <RetryFailedButton jobId={job.id} count={bad.length} noun={kind === "hydrate" ? "product" : "page"} />}
        </div>
      )}
    </li>
  );
}
