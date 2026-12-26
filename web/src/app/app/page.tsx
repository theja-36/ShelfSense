"use client";

import Link from "next/link";
import { useMemo } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { CountUp, Funnel } from "@/components/charts";
import { ConveyorArt, ForkliftArt } from "@/components/art/scenes";
import { ProductThumb } from "@/components/product-art";
import { ScoreRing, StageBadge, SupplierBadge } from "@/components/score";
import { buttonVariants } from "@/components/ui/button";
import { isCjRow, shipsFrom, useRows, useStore } from "@/lib/store";
import { deliveryText } from "@/lib/pipeline/evaluate";
import { usd } from "@/lib/format";
import { cn } from "@/lib/utils";

const ease = [0.22, 1, 0.36, 1] as const;

export default function Overview() {
  const rows = useRows();
  const settings = useStore((s) => s.settings);
  const lastRun = useStore((s) => s.lastRun);
  const reduce = useReducedMotion();
  const approved = rows.filter((r) => r.approved).length;

  const m = useMemo(() => {
    const scored = rows.filter((r) => r.eval.stage !== "rejected");
    const rejected = rows.length - scored.length;
    const wl = scored.filter((r) => r.eval.stage === "watchlist" || r.eval.stage === "shortlisted");
    const sl = scored.filter((r) => r.eval.stage === "shortlisted");
    // supplier products have no overall score: counting them as zero would drag every average down
    const ranked = scored.filter((r) => r.eval.overall != null);
    const avg = ranked.reduce((a, r) => a + (r.eval.overall ?? 0), 0) / Math.max(1, ranked.length);
    const buckets = [40, 50, 60, 70, 80].map((lo) => ({ label: lo === 80 ? "80 and up" : `${lo}–${lo + 9}`, lo, n: ranked.filter((r) => (r.eval.overall ?? 0) >= lo && (lo === 80 || (r.eval.overall ?? 0) < lo + 10)).length }));
    buckets.unshift({ label: "Under 40", lo: 0, n: ranked.filter((r) => (r.eval.overall ?? 0) < 40).length });
    const reasons = new Map<string, number>();
    rows.forEach((r) => r.eval.rejectReasons.forEach((x) => reasons.set(x, (reasons.get(x) ?? 0) + 1)));
    const top = [...ranked].sort((a, b) => (b.eval.overall ?? 0) - (a.eval.overall ?? 0)).slice(0, 6);
    const mine = rows.filter(isCjRow);
    return { scored, rejected, wl, sl, avg, buckets, reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]), top, mine };
  }, [rows]);

  const kpis: { label: string; value: number; hint: string; decimals?: number; key?: boolean }[] = [
    { label: "In view", value: rows.length, hint: "products on the shelves" },
    { label: "Passed hard filters", value: m.scored.length, hint: `${m.rejected} rejected` },
    { label: "Shortlisted", value: m.sl.length, hint: `Overall ${settings.threshold} or more`, key: true },
    { label: "Average overall", value: m.avg, hint: "of scored products", decimals: 1 },
    { label: "Approved", value: approved, hint: "ready to export" },
  ];
  const maxBucket = Math.max(1, ...m.buckets.map((b) => b.n));
  const enter = (i: number) => ({ initial: reduce ? false : { opacity: 0, y: 8 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.4, ease, delay: reduce ? 0 : Math.min(i, 5) * 0.05 } });

  return (
    <>
      <PageHeader
        title="Overview"
        description="Demo products pass eight checks: discovery, hard filters, marketplace, competitors and demand, scoring, persona, listing copy and media. Products from your own suppliers are checked and priced."
        actions={
          <>
            <Link href="/app/scoring" className={buttonVariants({ variant: "outline" })}>Tune scoring</Link>
            <Link href="/app/pipeline" className={buttonVariants()}><Workflow /> Run pipeline</Link>
          </>
        }
      />

      {!lastRun && (
        <motion.section {...enter(0)} className="surface mb-6 flex flex-col gap-5 p-5 sm:flex-row sm:items-center sm:p-6">
          <div className="hidden w-28 shrink-0 sm:block"><ForkliftArt lift={0.5} /></div>
          <div className="min-w-0 flex-1">
            <h2 className="text-[16px] font-medium">Start here: run your first discovery</h2>
            <p className="mt-1 max-w-xl text-[14px] leading-[22px] text-muted-foreground">Pick your sources, watch each check filter and score the catalog, then review your shortlist. About 10 seconds on the demo stock</p>
          </div>
          <Link href="/app/pipeline" className={cn(buttonVariants({ size: "lg" }), "shrink-0")}>Run first pipeline <ArrowRight /></Link>
        </motion.section>
      )}

      {m.mine.length > 0 && (
        <motion.section {...enter(1)} className="surface mb-6 flex flex-col gap-3 p-4 text-[14px] sm:flex-row sm:items-center sm:justify-between">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <SupplierBadge productId={m.mine[0]!.product.id} />
            <span><span className="tabular font-mono">{m.mine.length}</span> from your suppliers:</span>
            <span><span className="tabular font-mono">{m.mine.filter((r) => r.eval.stage === "review").length}</span> need review,</span>
            <span><span className="tabular font-mono">{m.mine.filter((r) => r.eval.stage === "rejected").length}</span> rejected</span>
            <span className="text-muted-foreground">They have no overall score yet, so they stay out of the shortlist and the charts</span>
          </p>
          <Link href="/app/products?show=cj" className="shrink-0 font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:text-primary hover:decoration-primary">Review them</Link>
        </motion.section>
      )}

      <section className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {kpis.map((k, i) => (
          <motion.div key={k.label} {...enter(i)} className={cn("surface flex flex-col p-5", i === 4 && "col-span-2 md:col-span-1")}>
            <span className="text-[13px] text-muted-foreground">{k.label}</span>
            <span className={cn("mt-3 font-mono text-[30px] leading-none tracking-tight", k.key ? "text-primary" : "text-foreground")}><CountUp value={k.value} decimals={k.decimals} /></span>
            <span className="mt-2 text-[12px] text-muted-foreground">{k.hint}</span>
          </motion.div>
        ))}
      </section>

      <div className="mb-6 grid gap-6 xl:grid-cols-[1.7fr_1fr]">
        <motion.section {...enter(2)} className="surface overflow-hidden">
          <div className="flex items-baseline justify-between px-5 pt-5">
            <h2 className="text-[16px] font-medium">Pipeline funnel</h2>
            <span className="text-[12px] text-muted-foreground">Live with your scoring settings</span>
          </div>
          <div className="border-b bg-raised/50 px-5 pb-3 pt-4">
            <ConveyorArt crates={4} className="mx-auto max-w-[560px]" title="Products on the line, waiting to be checked" />
          </div>
          <div className="p-5">
            <Funnel
              steps={[
                { label: "In view", value: rows.length },
                { label: "Passed hard filters", value: m.scored.length },
                { label: `Watchlist, ${settings.watchlistFloor}+`, value: m.wl.length },
                { label: `Shortlisted, ${settings.threshold}+`, value: m.sl.length, highlight: true },
                { label: "Approved", value: approved, color: "var(--steel-dark)" },
              ]}
            />
          </div>
        </motion.section>

        <motion.section {...enter(3)} className="surface p-5">
          <h2 className="text-[16px] font-medium">Score distribution</h2>
          <p className="mb-5 mt-1 text-[13px] text-muted-foreground">Overall score of products that passed the filters</p>
          <ul className="space-y-3">
            {[...m.buckets].reverse().map((b) => {
              const isTop = b.lo === 80;
              return (
                <li key={b.label} className="grid grid-cols-[84px_1fr_32px] items-center gap-3 text-[13px]">
                  <span className="text-muted-foreground">{b.label}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-raised">
                    <span className="block h-full rounded-full transition-[width] duration-500 ease-stock" style={{ width: `${(b.n / maxBucket) * 100}%`, background: isTop ? "var(--primary)" : "var(--kraft)" }} />
                  </span>
                  <span className="tabular text-right font-mono">{b.n}</span>
                </li>
              );
            })}
          </ul>
        </motion.section>
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.7fr_1fr]">
        <motion.section {...enter(4)} className="surface p-5">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 className="text-[16px] font-medium">Top opportunities</h2>
            <Link href="/app/products" className="text-[13px] text-muted-foreground transition-colors hover:text-foreground">View all</Link>
          </div>
          <ul className="divide-y">
            {m.top.map((r) => (
              <li key={r.product.id}>
                <Link href={`/app/products/${r.product.id}`} className="group -mx-2 flex items-center gap-4 rounded-[10px] px-2 py-3 transition-colors hover:bg-raised/60">
                  <ProductThumb id={r.product.id} category={r.product.category} image={r.product.provenance === "demo" ? null : r.product.images?.[0]} alt={r.product.title} className="size-12 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14px] font-medium">{r.product.title}</p>
                    <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{r.product.category} · ships from {shipsFrom(r.product)} · {r.product.provenance === "demo" ? `${r.product.shippingDaysMin}–${r.product.shippingDaysMax} days` : deliveryText(r.product)}</p>
                  </div>
                  <div className="hidden text-right sm:block">
                    <p className="tabular font-mono text-[14px]">{usd(r.eval.profit?.unitProfit ?? 0)}</p>
                    <p className="text-[12px] text-muted-foreground">profit per unit</p>
                  </div>
                  <StageBadge stage={r.eval.stage} className="hidden md:inline-flex" />
                  <ScoreRing score={r.eval.overall} size={44} stroke={4} />
                </Link>
              </li>
            ))}
            {!m.top.length && <li className="py-6 text-[14px] text-muted-foreground">No scored products yet</li>}
          </ul>
        </motion.section>

        <motion.section {...enter(5)} className="surface p-5">
          <h2 className="text-[16px] font-medium">Why products were rejected</h2>
          <p className="mb-5 mt-1 text-[13px] text-muted-foreground">Hard filters from the first check. Nothing is dropped silently</p>
          <ul className="space-y-4">
            {m.reasons.map(([label, n]) => (
              <li key={label}>
                <div className="mb-1.5 flex justify-between gap-3 text-[13px]"><span>{label}</span><span className="tabular font-mono text-muted-foreground">{n}</span></div>
                <div className="h-1.5 overflow-hidden rounded-full bg-raised"><div className="h-full rounded-full bg-[var(--score-low)]" style={{ width: `${(n / Math.max(1, m.reasons[0]![1])) * 100}%` }} /></div>
              </li>
            ))}
            {!m.reasons.length && <li className="text-[14px] text-muted-foreground">Nothing rejected under the current rules</li>}
          </ul>
        </motion.section>
      </div>
    </>
  );
}
