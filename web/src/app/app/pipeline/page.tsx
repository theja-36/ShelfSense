"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";
import { BarChart3, Check, Filter, Globe2, Loader2, Megaphone, Play, ScanSearch, Search, TrendingUp, UserRound, Wand2 } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { ConveyorArt } from "@/components/art/scenes";
import { Button, buttonVariants } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ALL_SOURCES } from "@/lib/seed";
import { isCjRow, useRows, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { SourceId } from "@/lib/types";

const PHASES = [
  { id: 1, icon: Search, title: "Product discovery", sub: "Collect from selected sources" },
  { id: 2, icon: Filter, title: "Hard filters", sub: "Reject out of stock, slow, heavy, risky" },
  { id: 3, icon: Globe2, title: "Product intelligence", sub: "Amazon · AliExpress · TikTok Shop · Temu · eBay" },
  { id: 4, icon: Megaphone, title: "Competitor research", sub: "Ads, engagement, saturation" },
  { id: 5, icon: TrendingUp, title: "Demand analysis", sub: "Trends, volume, seasonality" },
  { id: 6, icon: BarChart3, title: "Scoring", sub: "Seven scores into one overall" },
  { id: 7, icon: UserRound, title: "Persona generation", sub: "Who buys this and why" },
  { id: 8, icon: Wand2, title: "Listing copy and media", sub: "Copy, assets, scripts" },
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
  // leaving the page mid-run must not fire the remaining phases (they would save a run nobody watched)
  useEffect(() => () => { timer.current.forEach(clearTimeout); timer.current = []; }, []);

  const [includeCj, setIncludeCj] = useState(true);
  const cjCount = useMemo(() => rows.filter(isCjRow).length, [rows]);
  const scope = useMemo(() => rows.filter((r) => (isCjRow(r) ? includeCj : r.product.sources.some((s) => sources.has(s)))), [rows, sources, includeCj]);
  const passed = scope.filter((r) => r.eval.stage !== "rejected");
  const rejected = scope.length - passed.length;
  const wl = passed.filter((r) => r.eval.stage === "shortlisted" || r.eval.stage === "watchlist");
  const sl = passed.filter((r) => r.eval.stage === "shortlisted");
  // market, ad and demand phases only ever cover demo products: nothing of that kind exists for supplier products
  const mine = passed.filter(isCjRow).length;
  const demo = passed.length - mine;

  const topReasons = useMemo(() => {
    const m = new Map<string, number>();
    scope.forEach((r) => r.eval.rejectReasons.forEach((x) => m.set(x, (m.get(x) ?? 0) + 1)));
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} (${v})`).join(", ");
  }, [scope]);

  const lines = useMemo(() => {
    const skip = mine ? ` Your ${mine} supplier product${mine === 1 ? "" : "s"}: not measured.` : "";
    return [
      `Collected ${scope.length} unique products from ${sources.size} demo source${sources.size === 1 ? "" : "s"}${includeCj && cjCount ? ` and your supplier catalog (${cjCount})` : ""}.`,
      `${rejected} rejected by hard filters: ${topReasons || "none"}.`,
      `Cross-checked ${demo} demo survivors across 5 marketplaces (modelled, not scraped).${skip}`,
      `Mapped ad density and saturation for ${demo} demo products.${skip}`,
      `Built 5-year demand curves, seasonality and regional share for demo products (${settings.targetRegion} target).${skip}`,
      `Scored ${demo} demo products. ${wl.length} at ${settings.watchlistFloor} or more, ${sl.length} at ${settings.threshold} or more.${mine ? ` ${mine} supplier product${mine === 1 ? " needs" : "s need"} your review (no overall score).` : ""}`,
      `Persona and hook analysis queued for ${sl.length + Math.min(wl.length, 5)} top candidates. Generate them from each product.`,
      `Pipeline complete. Review your shortlist.`,
    ];
  }, [scope.length, sources.size, includeCj, cjCount, rejected, topReasons, demo, mine, wl.length, sl.length, settings]);

  const run = useCallback(() => {
    timer.current.forEach(clearTimeout);
    timer.current = [];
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
  const running = state === "running";

  return (
    <>
      <PageHeader title="Pipeline" description="Choose where to look, then send the catalog down the line. Each station narrows it and says what it did"
        actions={<Button size="lg" onClick={run} disabled={running || scope.length === 0}>{running ? <Loader2 className="animate-spin" /> : <Play />}{state === "done" ? "Run again" : "Run pipeline"}</Button>} />

      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <div className="space-y-6">
          <section className="surface p-5">
            <div className="mb-3 flex items-baseline justify-between">
              <h2 className="text-[16px] font-medium">Demo sources</h2>
              <button className="text-[13px] text-muted-foreground transition-colors hover:text-foreground" onClick={() => setSources(sources.size === ALL_SOURCES.length ? new Set() : new Set(ALL_SOURCES.map((s) => s.id)))}>{sources.size === ALL_SOURCES.length ? "Clear" : "Select all"}</button>
            </div>
            <ul className="-mx-2 space-y-0.5">
              {ALL_SOURCES.map((s) => (
                <li key={s.id}>
                  <label className="flex cursor-pointer items-center gap-3 rounded-[10px] px-2 py-2 transition-colors hover:bg-raised/60">
                    <Switch checked={sources.has(s.id)} onCheckedChange={() => toggle(s.id)} aria-label={s.label} />
                    <span className="min-w-0 flex-1"><span className="block text-[14px]">{s.label}</span><span className="block truncate text-[12px] text-muted-foreground">{s.hint}</span></span>
                    <span className="tabular font-mono text-[12px] text-muted-foreground">{rows.filter((r) => !isCjRow(r) && r.product.sources.includes(s.id)).length}</span>
                  </label>
                </li>
              ))}
            </ul>
          </section>

          <section className="surface p-5">
            <h2 className="mb-2 text-[16px] font-medium">Your supplier products</h2>
            {cjCount > 0 ? (
              <label className="flex cursor-pointer items-center gap-3 py-1">
                <Switch checked={includeCj} onCheckedChange={setIncludeCj} aria-label="Include my supplier products" />
                <span className="min-w-0 flex-1 text-[14px]">Include them in this run</span>
                <span className="tabular font-mono text-[12px] text-muted-foreground">{cjCount}</span>
              </label>
            ) : (
              <>
                <p className="mb-4 text-[13px] leading-5 text-muted-foreground">Sync from your own supplier account, load a product’s details, then send it here</p>
                <Link href="/app/catalog" className={buttonVariants({ variant: "outline", size: "sm" })}>Open catalog</Link>
              </>
            )}
          </section>
        </div>

        <section className="surface overflow-hidden">
          <div className="border-b bg-raised/50 px-5 pb-3 pt-5">
            <div className="mb-2 flex items-baseline justify-between text-[13px]">
              <span className="text-muted-foreground">{running ? "On the line" : state === "done" ? "Run finished" : "Line idle"}</span>
              <span className="tabular font-mono text-muted-foreground">Station {Math.min(phase + (running ? 1 : 0), PHASES.length)} of {PHASES.length}</span>
            </div>
            <ConveyorArt running={running} crates={5} className="mx-auto max-w-[620px]" title={running ? "Products moving through the checks" : "The check line, idle"} />
            <div className="mt-3 h-1 overflow-hidden rounded-full bg-raised">
              <div className="h-full rounded-full bg-primary transition-[width] duration-500 ease-stock" style={{ width: `${(phase / PHASES.length) * 100}%` }} />
            </div>
          </div>

          <ol className="p-3 sm:p-4">
            {PHASES.map((p, i) => {
              const done = phase > i;
              const active = running && phase === i;
              return (
                <li key={p.id} className={cn("relative flex items-start gap-4 rounded-[12px] p-3 transition-colors", active && "bg-raised/70")}>
                  {i < PHASES.length - 1 && <span aria-hidden className="absolute left-[33px] top-[52px] h-[calc(100%-40px)] w-px bg-border" />}
                  <span className={cn("relative z-10 grid size-9 shrink-0 place-items-center rounded-[10px] border font-mono text-[12px] transition-colors",
                    done ? "border-transparent bg-[color-mix(in_oklab,var(--score-great),transparent_86%)] text-[var(--score-great)]" : active ? "border-primary/40 bg-card text-primary" : "bg-card text-muted-foreground")}>
                    {done ? <Check className="size-4" /> : active ? <Loader2 className="size-4 animate-spin" /> : String(p.id).padStart(2, "0")}
                  </span>
                  <div className="min-w-0 flex-1 pt-1">
                    <div className="flex items-center gap-2">
                      <p.icon className="size-4 text-muted-foreground" strokeWidth={1.75} />
                      <h3 className="text-[14px] font-medium">{p.title}</h3>
                    </div>
                    <p className="mt-0.5 text-[13px] text-muted-foreground">{p.sub}</p>
                    <AnimatePresence>
                      {done && log[i] && <motion.p initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }} className="mt-2 text-[13px] leading-5 text-foreground/85">{log[i]}</motion.p>}
                    </AnimatePresence>
                  </div>
                </li>
              );
            })}
          </ol>

          <AnimatePresence>
            {state === "done" && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }} className="mx-4 mb-4 flex flex-col gap-4 rounded-[12px] border bg-raised/60 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-[14px] font-medium"><span className="tabular font-mono text-primary">{sl.length}</span> shortlisted · <span className="tabular font-mono">{wl.length - sl.length}</span> on the watchlist · {mine > 0 && <><span className="tabular font-mono">{mine}</span> need review · </>}<span className="tabular font-mono">{rejected}</span> rejected</p>
                  <p className="mt-0.5 text-[13px] text-muted-foreground">From <span className="tabular font-mono">{scope.length}</span> discovered products</p>
                </div>
                <Link href="/app/products" className={buttonVariants()}><ScanSearch /> Review shortlist</Link>
              </motion.div>
            )}
          </AnimatePresence>
          {state === "idle" && <p className="px-5 pb-5 text-[13px] text-muted-foreground">Demo products use modelled data at stations 3 to 5. Your supplier products never get modelled data</p>}
        </section>
      </div>
    </>
  );
}
