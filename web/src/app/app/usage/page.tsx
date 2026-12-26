import Link from "next/link";
import { Download } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { PalletMeterArt } from "@/components/art/scenes";
import { ClaudeUsage } from "@/components/ai/claude-usage";
import { BudgetBanner } from "@/components/budget/budget-banner";
import { CapForm } from "@/components/budget/cap-form";
import { StatusPoller } from "@/components/integrations/connection-actions";
import { activityLabel, dayLabel, hasHistory, num, receiptText, recentDays, usedPct, utcWhen, type BreakdownRow, type BudgetStatus, type Receipt } from "@/lib/budget/budget";
import { refreshPointsPerDay } from "@/lib/updates/updates";
import { SCHEDULED_SHARE_PCT, SEARCH_LABEL, savedParams, scheduledShare, searchPointsPerDay } from "@/lib/searches/searches";
import { createClient } from "@/lib/supabase/server";
import { DEFAULT_SUPPLIER } from "@/lib/suppliers/registry";
import { getSession } from "@/lib/workspace";

export const metadata = { title: "Usage" };

const TH = "px-3 py-2.5 text-[12px] font-normal text-muted-foreground";
const LINK = "font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground";

export default async function UsagePage() {
  const session = await getSession();
  const supplier = DEFAULT_SUPPLIER;
  const header = (actions?: React.ReactNode) => (
    <PageHeader
      eyebrow="Workspace"
      title="Usage"
      description={`What Arcatic has used from your own accounts, and the most it may use: ${supplier.name} points by the day (from 00:00 UTC, when ${supplier.name} resets) and Claude spend by the month`}
      actions={actions}
    />
  );
  if (session.mode !== "cloud") {
    return (
      <>
        {header()}
        <div className="surface grid items-center gap-6 p-6 sm:grid-cols-[200px_1fr]">
          <PalletMeterArt used={0} cap={1} className="mx-auto max-w-[200px]" />
          <div>
            <p className="text-[16px] font-medium">Sign in to see usage</p>
            <p className="mt-1 max-w-xl text-[14px] leading-[22px] text-muted-foreground">Demo mode uses no supplier points and no AI credit, so the pallet stays empty.</p>
            <Link href="/login?next=/app/usage" className="mt-4 inline-flex h-9 items-center rounded-[10px] bg-primary px-3.5 text-[14px] font-medium text-primary-foreground transition-colors hover:bg-[color-mix(in_oklch,var(--primary),black_10%)]">Sign in or create an account</Link>
          </div>
        </div>
      </>
    );
  }

  const supabase = await createClient();
  const ws = session.workspace.id;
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
        <div role="alert" className="surface p-5"><p className="text-[14px] font-medium text-[var(--score-low)]">We couldn’t load your usage</p><p className="mt-1 text-[13px] text-muted-foreground">Refresh the page. If it keeps happening, contact support.</p></div>
      </>
    );
  }

  const breakdown = (breakdownRes.data ?? []) as BreakdownRow[];
  const days = recentDays(daysRes.data ?? [], breakdown);
  const today = breakdown.filter((r) => r.period_key === b.period_key);
  const todayMax = Math.max(1, ...today.map((r) => r.points));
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
  const full = connected && pct >= 100;

  return (
    <>
      {header(<a href="/app/usage/export" download className="inline-flex h-9 items-center gap-2 rounded-[10px] border border-input bg-card px-3.5 text-[14px] font-medium transition-colors hover:bg-raised"><Download className="size-4" aria-hidden /> Download CSV</a>)}
      <StatusPoller active={(live.data ?? []).length > 0} />
      <div className="grid max-w-6xl grid-cols-1 gap-6">
        <BudgetBanner status={b} link={false} />
        {!connected && (
          <div className="surface flex flex-wrap items-center justify-between gap-4 p-5">
            <div>
              <p className="text-[14px] font-medium">No {supplier.name} account is connected</p>
              <p className="mt-1 text-[13px] text-muted-foreground">No points can be used until you connect one. Past usage is still listed below</p>
            </div>
            <Link href="/app/settings/integrations" className="inline-flex h-9 items-center rounded-[10px] border border-input bg-card px-3.5 text-[14px] font-medium transition-colors hover:bg-raised">Open Integrations</Link>
          </div>
        )}

        <section className="grid gap-6 lg:grid-cols-[1.55fr_1fr]" aria-label="Today">
          <div className="surface grid gap-6 p-6 sm:grid-cols-[220px_1fr] sm:items-center">
            <PalletMeterArt used={connected ? b.used + b.reserved : 0} cap={b.limit} className="mx-auto max-w-[220px]" title={`${pct} % of today’s points in use`} />
            <div className="min-w-0">
              <h2 className="text-[13px] text-muted-foreground">Today, {supplier.name} points</h2>
              <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
                <span className={`tabular font-mono text-[32px] leading-none ${full ? "text-primary" : ""}`}>{num(b.used + b.reserved)}</span>
                <span className="text-[14px] text-muted-foreground">of {num(b.limit)}</span>
              </p>
              <div className="mt-4 h-2 overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={connected ? pct : 0} aria-label="Share of today’s limit in use">
                <div className="h-full rounded-full bg-[var(--kraft)] transition-[width] duration-500 ease-stock" style={{ width: `${connected ? pct : 0}%`, background: full ? "var(--primary)" : undefined }} />
              </div>
              <dl className="mt-4 grid grid-cols-3 gap-3">
                <Figure label="Spent" value={num(b.used)} />
                <Figure label="Held by runs" value={num(b.reserved)} />
                <Figure label="Can still use" value={num(b.remaining)} />
              </dl>
              <p className="mt-4 text-[13px] leading-5 text-muted-foreground">
                {connected ? <>The limit is {b.share_pct} % of {num(b.supplier_total ?? supplier.dailyPoints)} {supplier.name} points{b.supplier_total === null ? ` (assumed until ${supplier.name} reports your total)` : ""}. </> : null}
                {tighter ? "Right now the reserve for your other tools is the tighter limit. " : ""}Resets at {utcWhen(b.resets_at, b.period_key)}
              </p>
            </div>
          </div>

          <div className="surface flex flex-col p-6">
            <h2 className="text-[13px] text-muted-foreground">What {supplier.name} last reported</h2>
            {b.supplier_seen_at && b.supplier_remaining !== null ? (
              <>
                <p className="mt-2 flex flex-wrap items-baseline gap-x-2"><span className="tabular font-mono text-[28px] leading-none">{num(b.supplier_remaining)}</span><span className="text-[14px] text-muted-foreground">points left{b.supplier_total !== null ? ` of ${num(b.supplier_total)}` : ""}</span></p>
                <dl className="mt-4 grid grid-cols-2 gap-3">
                  <Figure label="Used today, all your tools" value={b.supplier_used_today === null ? "unknown" : num(b.supplier_used_today)} />
                  <Figure label="Reported" value={utcWhen(b.supplier_seen_at, b.period_key)} />
                </dl>
              </>
            ) : <p className="mt-2 text-[14px]">Nothing reported yet</p>}
            <p className="mt-auto pt-4 text-[13px] leading-5 text-muted-foreground">
              {b.reserve_points !== null ? <>Arcatic keeps {num(b.reserve_points)} points for your other {supplier.name} tools. </> : null}
              {b.floor_room === null ? `${supplier.name} has not reported a balance today, so only the daily limit applies for now.` : "That reserve is checked against the balance above, minus what Arcatic has spent since."}
              {" "}These figures update only when Arcatic calls {supplier.name}.
            </p>
          </div>
        </section>

        <section className="grid gap-6 md:grid-cols-2" aria-label="Activity and schedule">
          <div className="surface p-6">
            <h2 className="text-[13px] text-muted-foreground">What used points today</h2>
            {today.length === 0 ? <p className="mt-2 text-[14px]">Nothing yet</p> : (
              <ul className="mt-3 grid gap-3">
                {today.map((r) => (
                  <li key={r.kind} className="grid gap-1.5">
                    <div className="flex justify-between gap-3 text-[14px]"><span>{activityLabel(r.kind)}</span><span className="tabular font-mono text-[13px]">{num(r.points)}</span></div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-raised"><div className="h-full rounded-full bg-[var(--kraft)]" style={{ width: `${Math.max(2, (r.points / todayMax) * 100)}%` }} /></div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="surface p-6">
            <h2 className="text-[13px] text-muted-foreground">Scheduled updates</h2>
            {perDay > 0 ? <p className="mt-2 flex flex-wrap items-baseline gap-x-2"><span className="text-[14px] text-muted-foreground">About</span><span className="tabular font-mono text-[28px] leading-none">{num(perDay)}</span><span className="text-[14px] text-muted-foreground">points a day</span></p> : <p className="mt-2 text-[14px]">{hours ? "On, but nothing is tracked" : "Off"}</p>}
            <p className="mt-3 text-[13px] leading-5 text-muted-foreground">
              {perDay > 0 ? `${tracked} tracked ${tracked === 1 ? "product" : "products"}, re-read every ${hours} hours.${perDay > b.limit ? " That is more than today’s limit, so some products would wait for the next day." : ""} ` : "Re-reading tracked products uses no points while it is off. "}
              Searches and detail loads you start yourself come on top. <Link href="/app/sync" className={LINK}>Change on Supplier sync</Link>
            </p>
          </div>
        </section>

        <section className="surface p-6" aria-labelledby="sched-h">
          <h2 id="sched-h" className="text-[13px] text-muted-foreground">Scheduled searches</h2>
          {scheduled.length === 0 ? <p className="mt-2 text-[14px]">None scheduled</p> : (
            <>
              <p className="mt-2 flex flex-wrap items-baseline gap-x-2"><span className="text-[14px] text-muted-foreground">About</span><span className="tabular font-mono text-[28px] leading-none">{num(searchPerDay)}</span><span className="text-[14px] text-muted-foreground">points a day</span></p>
              <ul className="mt-4 divide-y border-y">
                {scheduled.map((s) => (
                  <li key={s.id} className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 py-2 text-[14px]">
                    <span className="min-w-0">{s.name} <span className="text-[13px] text-muted-foreground">· {s.pages} {s.pages === 1 ? "page" : "pages"}, {(SEARCH_LABEL[s.every as keyof typeof SEARCH_LABEL] ?? "").toLowerCase()}</span></span>
                    <span className="tabular font-mono text-[13px]">about {num(s.perDay)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className={`mt-3 max-w-2xl text-[13px] leading-5 ${searchPerDay > share ? "text-[var(--score-mid)]" : "text-muted-foreground"}`}>
            Estimates at {supplier.costs.page} points per page, per run; a search with fewer results uses less. Scheduled searches together may use up to {SCHEDULED_SHARE_PCT} % of your daily limit ({num(share)} points today){searchPerDay > share ? ", so some runs will wait" : ""}. What they actually spend is listed as “Scheduled searches” in the ledger. <Link href="/app/sync" className={LINK}>Change on Supplier sync</Link>
          </p>
        </section>

        <section className="surface p-6" aria-labelledby="cap-h">
          <h2 id="cap-h" className="mb-4 text-[16px] font-medium">Your own cap</h2>
          {canManage ? <CapForm key={b.cap_pct ?? "standard"} capPct={b.cap_pct} standardLabel={standardLabel} supplierName={supplier.name} />
            : <p className="text-[14px]">{b.cap_pct === null ? `No own cap: up to ${b.ceiling_pct} % of your ${supplier.name} points a day.` : `Capped at ${b.cap_pct} % of your ${supplier.name} points a day.`} <span className="text-muted-foreground">Admins and owners can change it</span></p>}
          <p className="mt-3 max-w-2xl text-[13px] leading-5 text-muted-foreground">
            A cap can only lower the {b.ceiling_pct} % share. It applies at once, including to runs in progress, and stays if you replace or reconnect your key. Points already spent today stay spent.
            {b.override_until ? ` Arcatic staff raised your share to ${b.ceiling_pct} % until ${dayLabel(b.override_until.slice(0, 10))}.` : ""}
          </p>
        </section>

        <ClaudeUsage workspaceId={ws} canManage={canManage} />

        <section className="surface overflow-hidden" aria-labelledby="days-h">
          <h2 id="days-h" className="border-b px-6 py-4 text-[16px] font-medium">Recent days</h2>
          {days.length === 0 ? <p className="p-6 text-[14px] text-muted-foreground">No points used yet</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-[14px]">
                <caption className="sr-only">{supplier.name} points by day</caption>
                <thead className="border-b bg-raised/50 text-left"><tr><th scope="col" className={`${TH} pl-6`}>Day (UTC)</th><th scope="col" className={`${TH} text-right`}>Points</th><th scope="col" className={`${TH} text-right`}>Limit</th><th scope="col" className={`${TH} pr-6`}>Used on</th></tr></thead>
                <tbody className="divide-y">
                  {days.map((d) => (
                    <tr key={d.day} className="transition-colors hover:bg-raised/40">
                      <th scope="row" className="whitespace-nowrap py-2.5 pl-6 pr-3 text-left font-normal">{dayLabel(d.day)}{d.day === b.period_key ? <span className="text-[13px] text-muted-foreground"> · today</span> : null}</th>
                      <td className="tabular px-3 py-2.5 text-right font-mono text-[13px]">{num(d.points)}</td>
                      <td className="tabular px-3 py-2.5 text-right font-mono text-[13px] text-muted-foreground">{num(d.limit)}</td>
                      <td className="min-w-48 py-2.5 pl-3 pr-6 text-[13px] text-muted-foreground">{d.parts.map((p) => `${activityLabel(p.kind)} ${num(p.points)}`).join(" · ") || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="surface overflow-hidden" aria-labelledby="led-h">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-6 py-4">
            <h2 id="led-h" className="text-[16px] font-medium">Ledger</h2>
            <span className="text-[13px] text-muted-foreground">Latest {receipts.length === 100 ? "100 lines" : "lines"}, last 30 days</span>
          </div>
          {receipts.length === 0 ? <p className="p-6 text-[14px] text-muted-foreground">Every paid {supplier.name} call will be listed here</p> : (
            <div className="max-h-[28rem] overflow-auto">
              <table className="w-full text-[14px]">
                <caption className="sr-only">Points ledger, newest first</caption>
                <thead className="sticky top-0 border-b bg-card text-left"><tr><th scope="col" className={`${TH} pl-6`}>Time</th><th scope="col" className={TH}>What</th><th scope="col" className={TH}>Result</th><th scope="col" className={`${TH} text-right`}>Points</th><th scope="col" className={`${TH} pr-6`}>Run</th></tr></thead>
                <tbody className="divide-y">
                  {receipts.map((r) => {
                    const t = receiptText(r);
                    return (
                      <tr key={r.entry_id} className="transition-colors hover:bg-raised/40">
                        <td className="tabular whitespace-nowrap py-2.5 pl-6 pr-3 font-mono text-[12px] text-muted-foreground">{utcWhen(r.at, b.period_key)}</td>
                        <td className="px-3 py-2.5">{t.what}</td>
                        <td className="min-w-40 px-3 py-2.5 text-[13px] text-muted-foreground">{t.outcome}</td>
                        <td className="tabular px-3 py-2.5 text-right font-mono text-[13px]">{t.points === null ? "—" : num(t.points)}</td>
                        <td className="py-2.5 pl-3 pr-6">{r.job_id && hasHistory(r.job_kind) ? <Link href={`/app/sync?run=${r.job_id}#job-${r.job_id}`} className={`text-[13px] ${LINK}`}>View</Link> : <span className="text-[13px] text-muted-foreground">—</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t bg-raised/40 px-6 py-3 text-[12px] text-muted-foreground">Entries can’t be edited or deleted. Sync history shows the latest 20 runs; the CSV has every entry</p>
        </section>
      </div>
    </>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd className="tabular mt-1 truncate font-mono text-[14px]">{value}</dd>
    </div>
  );
}
