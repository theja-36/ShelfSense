"use client";

import Link from "next/link";
import { useCallback, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";
import { BadgeCheck, BarChart3, Check, Cloud, Film, Filter, Globe2, Loader2, Megaphone, Play, ScanSearch, Search, TrendingUp, UserRound, Wand2 } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ALL_SOURCES } from "@/lib/seed";
import { isCjRow, useRows, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { SourceId } from "@/lib/types";

const PHASES = [
  { id: 1, icon: Search, title: "Product discovery", sub: "Collect from selected sources" },
  { id: 2, icon: Filter, title: "Hard filters", sub: "Reject out-of-stock, slow, heavy, risky" },
  { id: 3, icon: Globe2, title: "Product intelligence", sub: "Amazon · AliExpress · TikTok Shop · Temu · eBay" },
  { id: 4, icon: Megaphone, title: "Competitor research", sub: "Ads, engagement, saturation" },
  { id: 5, icon: TrendingUp, title: "Demand analysis", sub: "Trends, volume, seasonality" },
  { id: 6, icon: BarChart3, title: "AI evaluation", sub: "Seven scores → overall" },
  { id: 7, icon: UserRound, title: "Persona generation", sub: "Who buys this and why" },
  { id: 8, icon: Wand2, title: "SEO + media", sub: "Listing copy, assets, scripts" },
] as const;

export default function PipelinePage() {
  const rows = useRows();
  const settings = useStore((s) => s.settings);
  const setLastRun = useStore((s) => s.setLastRun);
  const [sources, setSources] = useState<Set<SourceId>>(new Set(ALL_SOURCES.map((s) => s.id)));
  const [state, setState] = useState<"idle" | "running" | "done">("idle");
  const [phase, setPhase] = useState(0);
  const [log, setLog] = useState<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout>[]>([]);

  const [includeCj, setIncludeCj] = useState(true);
  const cjCount = useMemo(() => rows.filter(isCjRow).length, [rows]);
  const scope = useMemo(() => rows.filter((r) => (isCjRow(r) ? includeCj : r.product.sources.some((s) => sources.has(s)))), [rows, sources, includeCj]);
  const passed = scope.filter((r) => r.eval.stage !== "rejected");
  const rejected = scope.length - passed.length;
  const wl = passed.filter((r) => r.eval.stage === "shortlisted" || r.eval.stage === "watchlist");
  const sl = passed.filter((r) => r.eval.stage === "shortlisted");
  // market, ad and demand phases only ever cover demo products: nothing of that kind exists for CJ products
  const mine = passed.filter(isCjRow).length;
  const demo = passed.length - mine;

  const topReasons = useMemo(() => {
    const m = new Map<string, number>();
    scope.forEach((r) => r.eval.rejectReasons.forEach((x) => m.set(x, (m.get(x) ?? 0) + 1)));
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} (${v})`).join(", ");
  }, [scope]);

  const lines = useMemo(() => {
    const skip = mine ? ` Your ${mine} CJ product${mine === 1 ? "" : "s"}: not measured.` : "";
    return [
      `Collected ${scope.length} unique products from ${sources.size} demo source${sources.size === 1 ? "" : "s"}${includeCj && cjCount ? ` and your CJ catalog (${cjCount})` : ""}.`,
      `${rejected} rejected by hard filters — ${topReasons || "none"}.`,
      `Cross-checked ${demo} demo survivors across 5 marketplaces (modelled, not scraped).${skip}`,
      `Mapped ad density and saturation for ${demo} demo products.${skip}`,
      `Built 5-year demand curves, seasonality and regional share for demo products (${settings.targetRegion} target).${skip}`,
      `Scored ${demo} demo products. ${wl.length} at ≥ ${settings.watchlistFloor}, ${sl.length} at ≥ ${settings.threshold}.${mine ? ` ${mine} CJ product${mine === 1 ? " needs" : "s need"} your review (no overall score).` : ""}`,
      `Persona and hook analysis queued for ${sl.length + Math.min(wl.length, 5)} top candidates — generate on demand from each product.`,
      `Pipeline complete. Review your shortlist.`,
    ];
  }, [scope.length, sources.size, includeCj, cjCount, rejected, topReasons, demo, mine, wl.length, sl.length, settings]);

  const run = useCallback(() => {
    timer.current.forEach(clearTimeout);
    setState("running");
    setLog([]);
    setPhase(0);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const step = reduce ? 80 : 750;
    PHASES.forEach((_, i) => {
      timer.current.push(setTimeout(() => {
        setPhase(i + 1);
        setLog((l) => [...l, lines[i]]);
        if (i === PHASES.length - 1) {
          setState("done");
          setLastRun({ at: new Date().toISOString(), sources: [...sources], discovered: scope.length, rejected, shortlisted: sl.length });
          toast.success(`${sl.length} shortlisted, ${wl.length - sl.length} on the watchlist`);
        }
      }, step * (i + 1)));
    });
  }, [lines, sources, scope.length, rejected, sl.length, wl.length, setLastRun]);

  const toggle = (id: SourceId) => setSources((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <>
      <PageHeader eyebrow="Pipeline" title="Discovery to listing-ready" description="Choose where to look, then run the eight-phase pipeline. Each phase narrows the catalog and tells you what it did."
        actions={<Button size="lg" onClick={run} disabled={state === "running" || scope.length === 0}>{state === "running" ? <Loader2 className="animate-spin" /> : <Play />}{state === "done" ? "Run again" : "Run pipeline"}</Button>} />

      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <div className="space-y-6">
          <section className="surface p-4">
            <div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-semibold">Demo sources</h2><button className="text-xs text-primary hover:underline" onClick={() => setSources(sources.size === ALL_SOURCES.length ? new Set() : new Set(ALL_SOURCES.map((s) => s.id)))}>{sources.size === ALL_SOURCES.length ? "Clear" : "Select all"}</button></div>
            <ul className="space-y-1">
              {ALL_SOURCES.map((s) => (
                <li key={s.id}>
                  <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/60">
                    <Switch checked={sources.has(s.id)} onCheckedChange={() => toggle(s.id)} aria-label={s.label} />
                    <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{s.label}</span><span className="block truncate text-xs text-muted-foreground">{s.hint}</span></span>
                    <span className="tabular text-xs text-muted-foreground">{rows.filter((r) => !isCjRow(r) && r.product.sources.includes(s.id)).length}</span>
                  </label>
                </li>
              ))}
            </ul>
          </section>

          <section className="surface p-4">
            <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold"><Cloud className="size-4 text-primary" /> Your CJ products</h2>
            {cjCount > 0 ? (
              <label className="flex cursor-pointer items-center gap-3 rounded-lg py-1">
                <Switch checked={includeCj} onCheckedChange={setIncludeCj} aria-label="Include my CJ products" />
                <span className="min-w-0 flex-1 text-sm font-medium">Include my CJ products</span>
                <span className="tabular text-xs text-muted-foreground">{cjCount}</span>
              </label>
            ) : (
              <>
                <p className="mb-3 text-xs leading-relaxed text-muted-foreground">Sync from <strong>your own</strong> CJ account, load a product’s details, then send it here.</p>
                <Link href="/app/catalog" className={buttonVariants({ variant: "outline", size: "sm" })}>Open catalog</Link>
              </>
            )}
          </section>
        </div>

        <section className="surface p-5">
          <ol className="relative space-y-1">
            {PHASES.map((p, i) => {
              const done = phase > i;
              const active = state === "running" && phase === i;
              return (
                <li key={p.id} className={cn("relative flex items-start gap-4 rounded-xl p-3 transition-colors", active && "bg-primary/5")}>
                  {i < PHASES.length - 1 && <span aria-hidden className="absolute left-[29px] top-12 h-[calc(100%-18px)] w-px bg-border" />}
                  <span className={cn("relative z-10 grid size-9 shrink-0 place-items-center rounded-full border transition-colors", done ? "border-[var(--score-great)] bg-[var(--score-great)]/15 text-[var(--score-great)]" : active ? "border-primary bg-primary/15 text-primary" : "bg-card text-muted-foreground")}>
                    {done ? <Check className="size-4" /> : active ? <Loader2 className="size-4 animate-spin" /> : <p.icon className="size-4" />}
                  </span>
                  <div className="min-w-0 flex-1 pt-0.5">
                    <div className="flex items-baseline gap-2"><span className="text-xs text-muted-foreground">Phase {p.id}</span><h3 className="text-sm font-semibold">{p.title}</h3></div>
                    <p className="text-xs text-muted-foreground">{p.sub}</p>
                    <AnimatePresence>
                      {done && log[i] && <motion.p initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="mt-1.5 text-xs text-foreground/80">{log[i]}</motion.p>}
                    </AnimatePresence>
                  </div>
                </li>
              );
            })}
          </ol>

          <AnimatePresence>
            {state === "done" && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="mt-4 flex flex-col gap-3 rounded-xl border border-[var(--score-great)]/30 bg-[var(--score-great)]/8 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3"><BadgeCheck className="size-6 text-[var(--score-great)]" /><div><p className="text-sm font-semibold">{sl.length} shortlisted · {wl.length - sl.length} on watchlist · {mine > 0 && <>{mine} need review · </>}{rejected} rejected</p><p className="text-xs text-muted-foreground">From {scope.length} discovered products.</p></div></div>
                <Link href="/app/products" className={buttonVariants()}><ScanSearch /> Review shortlist</Link>
              </motion.div>
            )}
          </AnimatePresence>
          {state === "idle" && <p className="mt-4 flex items-center gap-2 text-xs text-muted-foreground"><Film className="size-3.5" /> Demo products: phases 3–5 use modelled data. Your CJ products are never given modelled data.</p>}
        </section>
      </div>
    </>
  );
}
