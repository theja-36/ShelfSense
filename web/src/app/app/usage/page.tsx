import Link from "next/link";
import { Download } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { ClaudeUsage } from "@/components/ai/claude-usage";
import { BudgetBanner } from "@/components/budget/budget-banner";
import { CapForm } from "@/components/budget/cap-form";
import { StatusPoller } from "@/components/integrations/connection-actions";
import { activityLabel, dayLabel, hasHistory, num, receiptText, recentDays, usedPct, utcWhen, type BreakdownRow, type BudgetStatus, type Receipt } from "@/lib/budget/budget";
import { refreshPointsPerDay } from "@/lib/updates/updates";
import { SCHEDULED_SHARE_PCT, SEARCH_LABEL, savedParams, scheduledShare, searchPointsPerDay } from "@/lib/searches/searches";
import { createClient } from "@/lib/supabase/server";
import { DEFAULT_SUPPLIER } from "@/lib/suppliers/registry";
import { POINTS_PER_PAGE } from "@/lib/sync/sync";
import { getSession } from "@/lib/workspace";

export const metadata = { title: "Usage" };

export default async function UsagePage() {
  const session = await getSession();
  const header = (actions?: React.ReactNode) => <PageHeader eyebrow="Budget" title="Usage" description="What Arcatic has used from your own accounts, and the most it may use: CJ points by the day (from 00:00 UTC, when CJ resets), and Claude spend by the month." actions={actions} />;
  if (session.mode !== "cloud") {
    return (
      <>
        {header()}
        <div className="surface p-6 text-sm">
          <p className="font-medium">Sign in to see usage</p>
          <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted-foreground">You are in demo mode, where no CJ points are used.</p>
          <Link href="/login?next=/app/usage" className="mt-4 inline-block text-sm font-medium text-primary hover:underline">Sign in or create an account</Link>
        </div>
      </>
    );
  }

  const supabase = await createClient();
  const ws = session.workspace.id;
  const supplier = DEFAULT_SUPPLIER;
  const canManage = session.role === "owner" || session.role === "admin";
  const [statusRes, daysRes, breakdownRes, receiptsRes, conn, trackedCount, live, searchesRes] = await Promise.all([
    supabase.rpc("budget_status", { p_workspace: ws, p_provider: supplier.key }),
    supabase.from("budget_usage").select("period_key, used, reserved, limit_snapshot").eq("workspace_id", ws).eq("pool", supplier.key).order("period_key", { ascending: false }).limit(14),
    supabase.rpc("budget_breakdown", { p_workspace: ws, p_provider: supplier.key }),
    supabase.rpc("budget_receipts", { p_workspace: ws, p_provider: supplier.key, p_limit: 100 }),
    supabase.from("connections").select("id, refresh_every_hours").eq("workspace_id", ws).eq("provider", supplier.key).neq("status", "disconnected").limit(1).maybeSingle(),
    supabase.from("catalog_tracked").select("supplier_product_id", { count: "exact", head: true }).eq("workspace_id", ws).eq("provider", supplier.key).eq("active", true),
    supabase.from("sync_jobs").select("id").eq("workspace_id", ws).in("status", ["queued", "running"]).limit(1),
    supabase.from("saved_searches").select("id, name, params, every_hours").eq("workspace_id", ws).eq("provider", supplier.key).not("every_hours", "is", null).order("created_at").order("name"),
  ]);
  const b = (statusRes.data?.[0] ?? null) as BudgetStatus | null;
  const failed = !!(statusRes.error || daysRes.error || breakdownRes.error || receiptsRes.error || searchesRes.error) || !b;
  if (failed) {
    return (
      <>
        {header()}
        <div role="alert" className="surface p-5 text-sm"><p className="font-medium text-[var(--score-low)]">We couldn’t load your usage.</p><p className="mt-1 text-xs text-muted-foreground">Please refresh. If this keeps happening, contact support.</p></div>
      </>
    );
  }

  const breakdown = (breakdownRes.data ?? []) as BreakdownRow[];
  const days = recentDays(daysRes.data ?? [], breakdown);
  const today = breakdown.filter((r) => r.period_key === b.period_key);
  const receipts = (receiptsRes.data ?? []) as Receipt[];
  const connected = !!conn.data;
  const hours = conn.data?.refresh_every_hours ?? null;
  const tracked = trackedCount.count ?? 0;
  const perDay = hours ? refreshPointsPerDay(tracked, hours) : 0;
  const pct = usedPct(b.used, b.reserved, b.limit);
  const scheduled = (searchesRes.data ?? []).map((s) => {
    const pages = savedParams(s.params).maxPages;
    return { id: s.id, name: s.name, pages, every: s.every_hours!, perDay: searchPointsPerDay(pages, s.every_hours!) };
  });
  const searchPerDay = scheduled.reduce((n, s) => n + s.perDay, 0);
  const share = scheduledShare(b.limit);
  const tighter = b.floor_room !== null && b.floor_room < Math.max(b.limit - b.used - b.reserved, 0);
  const standardLabel = b.override_until ? `No own cap (${b.ceiling_pct} % for now)` : `Standard (${b.ceiling_pct} %)`;

  return (
    <>
      {header(<a href="/app/usage/export" download className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"><Download className="size-4" aria-hidden /> Download CSV</a>)}
      <StatusPoller active={(live.data ?? []).length > 0} />
      <div className="grid max-w-5xl grid-cols-1 gap-6">
        <BudgetBanner status={b} link={false} />
        {!connected && (
          <div className="surface p-5 text-sm">
            <p className="font-medium">No CJ account is connected</p>
            <p className="mt-1 text-xs text-muted-foreground">No points can be used until you connect one. Past usage is still listed below.</p>
            <Link href="/app/settings/integrations" className="mt-3 inline-block text-sm font-medium text-primary hover:underline">Go to Integrations</Link>
          </div>
        )}

        <section className="grid gap-4 md:grid-cols-2" aria-label="Today">
          <div className="surface p-5">
            <h2 className="text-sm font-medium text-muted-foreground">Today</h2>
            <p className="tabular mt-1 text-2xl font-semibold">{num(b.used + b.reserved)} <span className="text-sm font-normal text-muted-foreground">of {num(b.limit)} points</span></p>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={connected ? pct : 0} aria-label="Share of today’s limit in use">
              <div className="h-full rounded-full bg-primary" style={{ width: `${connected ? pct : 0}%` }} />
            </div>
            <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
              <Figure label="Spent" value={num(b.used)} />
              <Figure label="Held by runs" value={num(b.reserved)} />
              <Figure label="Can still use" value={num(b.remaining)} />
            </dl>
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              {connected ? <>The limit is {b.share_pct} % of {num(b.supplier_total ?? supplier.dailyPoints)} CJ points{b.supplier_total === null ? " (assumed until CJ reports your total)" : ""}. </> : null}
              {tighter ? "Right now the reserve for your other tools is the tighter limit. " : ""}Resets at {utcWhen(b.resets_at, b.period_key)}.
            </p>
          </div>

          <div className="surface p-5">
            <h2 className="text-sm font-medium text-muted-foreground">What CJ last reported</h2>
            {b.supplier_seen_at && b.supplier_remaining !== null ? (
              <>
                <p className="tabular mt-1 text-2xl font-semibold">{num(b.supplier_remaining)} <span className="text-sm font-normal text-muted-foreground">points left{b.supplier_total !== null ? ` of ${num(b.supplier_total)}` : ""}</span></p>
                <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
                  <Figure label="Used today, all your tools" value={b.supplier_used_today === null ? "unknown" : num(b.supplier_used_today)} />
                  <Figure label="Reported" value={utcWhen(b.supplier_seen_at, b.period_key)} />
                </dl>
              </>
            ) : <p className="mt-1 text-sm">Nothing reported yet.</p>}
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              {b.reserve_points !== null ? <>Arcatic keeps {num(b.reserve_points)} points for your other CJ tools. </> : null}
              {b.floor_room === null ? "CJ has not reported a balance today, so only the daily limit applies for now." : "That reserve is checked against the balance above, minus what Arcatic has spent since."}
              {" "}These figures update only when Arcatic calls CJ.
            </p>
          </div>
        </section>

        <section className="grid gap-4 md:grid-cols-2" aria-label="Activity and schedule">
          <div className="surface p-5">
            <h2 className="text-sm font-medium text-muted-foreground">What used points today</h2>
            {today.length === 0 ? <p className="mt-1 text-sm">Nothing yet.</p> : (
              <ul className="mt-2 divide-y text-sm">
                {today.map((r) => <li key={r.kind} className="flex justify-between gap-3 py-1.5"><span>{activityLabel(r.kind)}</span><span className="tabular">{num(r.points)}</span></li>)}
              </ul>
            )}
          </div>
          <div className="surface p-5">
            <h2 className="text-sm font-medium text-muted-foreground">Scheduled updates</h2>
            {perDay > 0 ? <p className="tabular mt-1 text-2xl font-semibold">About {num(perDay)} <span className="text-sm font-normal text-muted-foreground">points a day</span></p> : <p className="mt-1 text-sm">{hours ? "On, but nothing is tracked." : "Off."}</p>}
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              {perDay > 0 ? `${tracked} tracked ${tracked === 1 ? "product" : "products"}, re-read every ${hours} hours.${perDay > b.limit ? " That is more than today’s limit, so some products would wait for the next day." : ""} ` : "Re-reading tracked products uses no points while it is off. "}
              Searches and detail loads you start yourself come on top. <Link href="/app/sync" className="font-medium text-primary hover:underline">Change on Sync</Link>
            </p>
          </div>
        </section>

        <section className="surface p-5" aria-labelledby="sched-h">
          <h2 id="sched-h" className="text-sm font-medium text-muted-foreground">Scheduled searches</h2>
          {scheduled.length === 0 ? <p className="mt-1 text-sm">None scheduled.</p> : (
            <>
              <p className="tabular mt-1 text-2xl font-semibold">About {num(searchPerDay)} <span className="text-sm font-normal text-muted-foreground">points a day</span></p>
              <ul className="mt-2 divide-y text-sm">
                {scheduled.map((s) => (
                  <li key={s.id} className="flex flex-wrap justify-between gap-x-3 py-1.5">
                    <span className="min-w-0">{s.name} <span className="text-xs text-muted-foreground">· {s.pages} {s.pages === 1 ? "page" : "pages"}, {(SEARCH_LABEL[s.every as keyof typeof SEARCH_LABEL] ?? "").toLowerCase()}</span></span>
                    <span className="tabular">about {num(s.perDay)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className={`mt-2 max-w-2xl text-xs leading-relaxed ${searchPerDay > share ? "text-[var(--score-mid)]" : "text-muted-foreground"}`}>
            These are estimates at {POINTS_PER_PAGE} points per page, per run; a search with fewer results uses less. Scheduled searches together may use up to {SCHEDULED_SHARE_PCT} % of your daily limit ({num(share)} points today){searchPerDay > share ? ", so some runs will wait" : ""}. What they actually spend is listed as “Scheduled searches” below. <Link href="/app/sync" className="font-medium text-primary hover:underline">Change on Sync</Link>
          </p>
        </section>

        <section className="surface p-5" aria-labelledby="cap-h">
          <h2 id="cap-h" className="mb-3 text-base font-semibold">Your own cap</h2>
          {canManage ? <CapForm key={b.cap_pct ?? "standard"} capPct={b.cap_pct} standardLabel={standardLabel} />
            : <p className="text-sm">{b.cap_pct === null ? `No own cap: up to ${b.ceiling_pct} % of your CJ points a day.` : `Capped at ${b.cap_pct} % of your CJ points a day.`} <span className="text-muted-foreground">Admins and owners can change it.</span></p>}
          <p className="mt-2 max-w-2xl text-xs leading-relaxed text-muted-foreground">
            A cap can only lower the {b.ceiling_pct} % share. It applies at once, including to runs in progress, and stays if you replace or reconnect your key. Points already spent today stay spent.
            {b.override_until ? ` Arcatic staff raised your share to ${b.ceiling_pct} % until ${dayLabel(b.override_until.slice(0, 10))}.` : ""}
          </p>
        </section>

        <ClaudeUsage workspaceId={ws} canManage={canManage} />

        <section className="surface overflow-hidden" aria-labelledby="days-h">
          <h2 id="days-h" className="border-b px-5 py-3 text-base font-semibold">Recent days</h2>
          {days.length === 0 ? <p className="p-5 text-sm text-muted-foreground">No points used yet.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">CJ points by day</caption>
                <thead className="text-left text-xs text-muted-foreground"><tr><th scope="col" className="px-5 py-2 font-medium">Day (UTC)</th><th scope="col" className="px-3 py-2 text-right font-medium">Points</th><th scope="col" className="px-3 py-2 text-right font-medium">Limit</th><th scope="col" className="px-5 py-2 font-medium">Used on</th></tr></thead>
                <tbody className="divide-y">
                  {days.map((d) => (
                    <tr key={d.day}>
                      <th scope="row" className="whitespace-nowrap px-5 py-2 text-left font-medium">{dayLabel(d.day)}{d.day === b.period_key ? <span className="text-xs font-normal text-muted-foreground"> · today</span> : null}</th>
                      <td className="tabular px-3 py-2 text-right">{num(d.points)}</td>
                      <td className="tabular px-3 py-2 text-right text-muted-foreground">{num(d.limit)}</td>
                      <td className="min-w-48 px-5 py-2 text-xs text-muted-foreground">{d.parts.map((p) => `${activityLabel(p.kind)} ${num(p.points)}`).join(" · ") || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="surface overflow-hidden" aria-labelledby="led-h">
          <h2 id="led-h" className="border-b px-5 py-3 text-base font-semibold">Ledger <span className="text-xs font-normal text-muted-foreground">(latest {receipts.length === 100 ? "100 lines" : "lines"}, last 30 days)</span></h2>
          {receipts.length === 0 ? <p className="p-5 text-sm text-muted-foreground">Every paid CJ call will be listed here.</p> : (
            <div className="max-h-[28rem] overflow-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Points ledger, newest first</caption>
                <thead className="text-left text-xs text-muted-foreground"><tr><th scope="col" className="px-5 py-2 font-medium">Time</th><th scope="col" className="px-3 py-2 font-medium">What</th><th scope="col" className="px-3 py-2 font-medium">Result</th><th scope="col" className="px-3 py-2 text-right font-medium">Points</th><th scope="col" className="px-5 py-2 font-medium">Run</th></tr></thead>
                <tbody className="divide-y">
                  {receipts.map((r) => {
                    const t = receiptText(r);
                    return (
                      <tr key={r.entry_id}>
                        <td className="tabular whitespace-nowrap px-5 py-2 text-muted-foreground">{utcWhen(r.at, b.period_key)}</td>
                        <td className="px-3 py-2">{t.what}</td>
                        <td className="min-w-40 px-3 py-2 text-muted-foreground">{t.outcome}</td>
                        <td className="tabular px-3 py-2 text-right">{t.points === null ? "—" : num(t.points)}</td>
                        <td className="px-5 py-2">{r.job_id && hasHistory(r.job_kind) ? <Link href={`/app/sync?run=${r.job_id}#job-${r.job_id}`} className="text-xs font-medium text-primary hover:underline">View</Link> : <span className="text-xs text-muted-foreground">—</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t px-5 py-2 text-xs text-muted-foreground">Entries can’t be edited or deleted. Sync history shows the latest 20 runs; the CSV has every entry.</p>
        </section>
      </div>
    </>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return <div><dt className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</dt><dd className="tabular">{value}</dd></div>;
}
