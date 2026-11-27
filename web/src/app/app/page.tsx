"use client";

import Link from "next/link";
import { useMemo } from "react";
import { motion } from "motion/react";
import { Bar, BarChart, Cell, ResponsiveContainer, XAxis, Tooltip as RTooltip } from "recharts";
import { ArrowRight, CheckCheck, Filter, Gauge, Radar, Sparkles, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { CountUp, Funnel } from "@/components/charts";
import { ProductArt } from "@/components/product-art";
import { CjBadge, ScoreRing, StageBadge } from "@/components/score";
import { buttonVariants } from "@/components/ui/button";
import { isCjRow, shipsFrom, useRows, useStore } from "@/lib/store";
import { deliveryText } from "@/lib/pipeline/evaluate";
import { scoreColor, usd } from "@/lib/format";
import { cn } from "@/lib/utils";

const container = { hidden: {}, show: { transition: { staggerChildren: 0.06 } } };
const item = { hidden: { opacity: 0, y: 10 }, show: { opacity: 1, y: 0, transition: { duration: 0.4, ease: [0.22, 1, 0.36, 1] as const } } };

export default function Dashboard() {
  const rows = useRows();
  const settings = useStore((s) => s.settings);
  const lastRun = useStore((s) => s.lastRun);
  const approved = rows.filter((r) => r.approved).length;

  const m = useMemo(() => {
    const scored = rows.filter((r) => r.eval.stage !== "rejected");
    const rejected = rows.length - scored.length;
    const wl = scored.filter((r) => r.eval.stage === "watchlist" || r.eval.stage === "shortlisted");
    const sl = scored.filter((r) => r.eval.stage === "shortlisted");
    // CJ products have no overall score: counting them as zero would drag every average down
    const ranked = scored.filter((r) => r.eval.overall != null);
    const avg = ranked.reduce((a, r) => a + (r.eval.overall ?? 0), 0) / Math.max(1, ranked.length);
    const buckets = [40, 50, 60, 70, 80].map((lo) => ({ label: lo === 80 ? "80+" : `${lo}s`, lo, n: ranked.filter((r) => (r.eval.overall ?? 0) >= lo && (lo === 80 || (r.eval.overall ?? 0) < lo + 10)).length }));
    buckets.unshift({ label: "<40", lo: 0, n: ranked.filter((r) => (r.eval.overall ?? 0) < 40).length });
    const reasons = new Map<string, number>();
    rows.forEach((r) => r.eval.rejectReasons.forEach((x) => reasons.set(x, (reasons.get(x) ?? 0) + 1)));
    const top = [...ranked].sort((a, b) => (b.eval.overall ?? 0) - (a.eval.overall ?? 0)).slice(0, 6);
    const cj = rows.filter(isCjRow);
    return { scored, rejected, wl, sl, avg, buckets, reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]), top, cj };
  }, [rows]);

  const kpis = [
    { label: "Discovered", value: rows.length, icon: Radar, hint: "products in view" },
    { label: "Passed hard filters", value: m.scored.length, icon: Filter, hint: `${m.rejected} rejected` },
    { label: "Shortlisted", value: m.sl.length, icon: Sparkles, hint: `≥ ${settings.threshold} overall`, accent: true },
    { label: "Avg. overall score", value: m.avg, icon: Gauge, hint: "of scored products", decimals: 1 },
    { label: "Approved for listing", value: approved, icon: CheckCheck, hint: "ready to export" },
  ];

  return (
    <>
      <PageHeader
        eyebrow="Overview"
        title={<>What’s worth selling <span className="italic text-muted-foreground">right now</span></>}
        description="Demo products pass through eight phases: discovery, hard filters, market intelligence, competitor and demand research, AI scoring, persona, SEO and media. Your own CJ products are only checked and priced."
        actions={
          <>
            <Link href="/app/scoring" className={buttonVariants({ variant: "outline" })}>Tune scoring</Link>
            <Link href="/app/pipeline" className={buttonVariants()}><Workflow /> Run pipeline</Link>
          </>
        }
      />

      {!lastRun && (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="surface relative mb-6 overflow-hidden p-5 sm:p-6">
          <div className="aurora-blob pointer-events-none absolute -right-10 -top-16 size-56 rounded-full bg-aurora opacity-25 blur-3xl" />
          <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold">Start here: run your first discovery</h2>
              <p className="mt-1 max-w-xl text-sm text-muted-foreground">Pick your sources, watch each phase filter and score the catalog, then review your shortlist. Takes about 10 seconds on the demo dataset.</p>
            </div>
            <Link href="/app/pipeline" className={buttonVariants({ size: "lg" })}>Run first pipeline <ArrowRight /></Link>
          </div>
        </motion.div>
      )}

      {m.cj.length > 0 && (
        <div className="surface mb-6 flex flex-col gap-2 p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
          <p><CjBadge className="mr-2" /><span className="tabular font-semibold">{m.cj.length}</span> from your CJ catalog: <span className="tabular">{m.cj.filter((r) => r.eval.stage === "review").length}</span> need review, <span className="tabular">{m.cj.filter((r) => r.eval.stage === "rejected").length}</span> rejected. <span className="text-muted-foreground">They have no overall score, so they are not in the shortlist or the charts.</span></p>
          <Link href="/app/products?show=cj" className="shrink-0 font-medium text-primary hover:underline">Review them</Link>
        </div>
      )}

      <motion.div variants={container} initial="hidden" animate="show" className="space-y-6">
        <motion.section variants={item} className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {kpis.map((k) => (
            <div key={k.label} className={cn("surface p-4", k.accent && "ring-1 ring-primary/30")}>
              <div className="flex items-center justify-between text-muted-foreground"><span className="text-xs font-medium">{k.label}</span><k.icon className="size-4" /></div>
              <div className="mt-2 font-display text-4xl"><CountUp value={k.value} decimals={k.decimals} /></div>
              <p className="mt-1 text-xs text-muted-foreground">{k.hint}</p>
            </div>
          ))}
        </motion.section>

        <div className="grid gap-6 xl:grid-cols-[1.25fr_1fr]">
          <motion.section variants={item} className="surface p-5">
            <div className="mb-4 flex items-center justify-between"><h2 className="text-sm font-semibold">Pipeline funnel</h2><span className="text-xs text-muted-foreground">Live with your scoring settings</span></div>
            <Funnel
              steps={[
                { label: "Discovered", value: rows.length },
                { label: "Passed hard filters", value: m.scored.length },
                { label: `Watchlist ≥ ${settings.watchlistFloor}`, value: m.wl.length, color: "var(--score-good)" },
                { label: `Shortlisted ≥ ${settings.threshold}`, value: m.sl.length, color: "var(--score-great)" },
                { label: "Approved", value: approved, color: "var(--chart-3)" },
              ]}
            />
          </motion.section>

          <motion.section variants={item} className="surface p-5">
            <h2 className="mb-1 text-sm font-semibold">Score distribution</h2>
            <p className="mb-3 text-xs text-muted-foreground">Overall score of scored products that passed the filters</p>
            <div className="h-[170px]">
              <ResponsiveContainer>
                <BarChart data={m.buckets} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} />
                  <RTooltip cursor={{ fill: "var(--muted)", opacity: 0.4 }} contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }} formatter={(v) => [`${v} products`, ""]} labelFormatter={(l) => `Score ${l}`} />
                  <Bar dataKey="n" radius={[5, 5, 0, 0]}>
                    {m.buckets.map((b) => <Cell key={b.label} fill={scoreColor(b.lo + 5)} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </motion.section>
        </div>

        <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
          <motion.section variants={item} className="surface p-5">
            <div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-semibold">Top opportunities</h2><Link href="/app/products" className="text-xs text-primary hover:underline">View all</Link></div>
            <ul className="divide-y">
              {m.top.map((r) => (
                <li key={r.product.id}>
                  <Link href={`/app/products/${r.product.id}`} className="group flex items-center gap-3 py-3">
                    <ProductArt id={r.product.id} category={r.product.category} className="size-12 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium group-hover:text-primary">{r.product.title}</p>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">{r.product.category} · {shipsFrom(r.product)} warehouse · {r.product.provenance === "demo" ? `${r.product.shippingDaysMin}–${r.product.shippingDaysMax}d` : deliveryText(r.product)}</p>
                    </div>
                    <div className="hidden text-right sm:block">
                      <p className="tabular text-sm font-semibold">{usd(r.eval.profit?.unitProfit ?? 0)}</p>
                      <p className="text-[11px] text-muted-foreground">profit / unit</p>
                    </div>
                    <StageBadge stage={r.eval.stage} className="hidden md:inline-flex" />
                    <ScoreRing score={r.eval.overall} size={44} stroke={4} />
                  </Link>
                </li>
              ))}
            </ul>
          </motion.section>

          <motion.section variants={item} className="surface p-5">
            <h2 className="mb-1 text-sm font-semibold">Why products were rejected</h2>
            <p className="mb-4 text-xs text-muted-foreground">Hard filters from Phase 1 — nothing is silently dropped</p>
            <ul className="space-y-3">
              {m.reasons.map(([label, n]) => (
                <li key={label}>
                  <div className="mb-1 flex justify-between text-xs"><span>{label}</span><span className="tabular text-muted-foreground">{n}</span></div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-[var(--score-low)]" style={{ width: `${(n / Math.max(1, m.reasons[0][1])) * 100}%` }} /></div>
                </li>
              ))}
              {!m.reasons.length && <li className="text-sm text-muted-foreground">Nothing rejected under the current rules.</li>}
            </ul>
          </motion.section>
        </div>
      </motion.div>
    </>
  );
}
