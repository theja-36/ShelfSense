"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, BadgeCheck, Film, Filter, Globe2, Megaphone, Scale, Search, ShieldCheck, TrendingUp, UserRound, Wand2, Zap } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { CountUp, Funnel } from "@/components/charts";
import { ProductArt } from "@/components/product-art";
import { ScoreBar, ScoreRing } from "@/components/score";
import { buttonVariants } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { CATALOG } from "@/lib/seed";
import { DEFAULT_SETTINGS, SCORE_META, evaluate, overallScore } from "@/lib/scoring";
import { cn } from "@/lib/utils";
import type { ScoreKey } from "@/lib/types";

const KEYS = Object.keys(SCORE_META) as ScoreKey[];
const fade = { hidden: { opacity: 0, y: 16 }, show: { opacity: 1, y: 0, transition: { duration: 0.55, ease: [0.22, 1, 0.36, 1] as const } } };

function Nav() {
  return (
    <header className="glass sticky top-0 z-40 border-b">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-5">
        <Wordmark />
        <nav className="hidden items-center gap-7 text-sm text-muted-foreground md:flex" aria-label="Sections">
          <a href="#pipeline" className="hover:text-foreground">Pipeline</a>
          <a href="#scoring" className="hover:text-foreground">Scoring</a>
          <a href="#honest" className="hover:text-foreground">What’s real</a>
          <a href="#faq" className="hover:text-foreground">FAQ</a>
        </nav>
        <Link href="/app" className={buttonVariants({ size: "sm" })}>Open the demo <ArrowRight /></Link>
      </div>
    </header>
  );
}

function Hero() {
  const top = useMemo(() => CATALOG.map((p) => ({ p, e: evaluate(p, DEFAULT_SETTINGS) })).filter((x) => x.e.overall != null).sort((a, b) => (b.e.overall ?? 0) - (a.e.overall ?? 0)).slice(0, 3), []);
  const reduce = useReducedMotion();
  const all = CATALOG.map((p) => evaluate(p, DEFAULT_SETTINGS));
  const passed = all.filter((e) => e.stage !== "rejected").length;
  return (
    <section className="relative overflow-hidden">
      <div className="bg-grid pointer-events-none absolute inset-0" />
      <div className="aurora-blob pointer-events-none absolute left-1/2 top-[-120px] h-[420px] w-[720px] -translate-x-1/2 rounded-full bg-aurora opacity-25 blur-3xl" />
      <div className="relative mx-auto grid max-w-6xl gap-12 px-5 pb-20 pt-16 lg:grid-cols-[1.05fr_1fr] lg:items-center lg:pt-24">
        <motion.div initial="hidden" animate="show" variants={{ show: { transition: { staggerChildren: 0.08 } } }}>
          <motion.p variants={fade} className="mb-5 inline-flex items-center gap-2 rounded-full border bg-card/60 px-3 py-1 text-xs text-muted-foreground"><span className="size-1.5 rounded-full bg-[var(--score-great)]" /> Built for CJ Dropshipping sellers</motion.p>
          <motion.h1 variants={fade} className="font-display text-5xl leading-[1.02] sm:text-6xl lg:text-7xl">Stop guessing which products <span className="italic text-aurora">deserve</span> your ad budget.</motion.h1>
          <motion.p variants={fade} className="mt-6 max-w-xl text-lg text-muted-foreground">Arcatic Inventory discovers products on CJ, filters out the risky ones, verifies real demand across marketplaces and ads, scores every candidate <em>with the reasons shown</em>, then hands you listing-ready copy and media.</motion.p>
          <motion.div variants={fade} className="mt-8 flex flex-wrap gap-3">
            <Link href="/app" className={buttonVariants({ size: "lg" })}>Explore the live demo <ArrowRight /></Link>
            <a href="#scoring" className={buttonVariants({ size: "lg", variant: "outline" })}>See how scoring works</a>
          </motion.div>
          <motion.dl variants={fade} className="mt-10 grid max-w-md grid-cols-3 gap-6">
            {[["8", "phases"], ["7", "explainable scores"], ["0", "black boxes"]].map(([n, l]) => <div key={l}><dt className="sr-only">{l}</dt><dd><span className="font-display text-4xl">{n}</span><span className="block text-xs text-muted-foreground">{l}</span></dd></div>)}
          </motion.dl>
        </motion.div>

        <motion.div initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, delay: 0.2, ease: [0.22, 1, 0.36, 1] }} className="relative">
          <div className="surface glass relative z-10 p-5 shadow-2xl">
            <div className="mb-4 flex items-center justify-between"><span className="text-sm font-semibold">Today’s funnel</span><span className="rounded-full bg-[var(--score-great)]/15 px-2 py-0.5 text-[11px] font-medium text-[var(--score-great)]">demo dataset</span></div>
            <Funnel steps={[{ label: "Discovered", value: all.length }, { label: "Passed filters", value: passed }, { label: "Watchlist ≥ 70", value: all.filter((e) => e.stage === "watchlist" || e.stage === "shortlisted").length, color: "var(--score-good)" }, { label: "Shortlisted ≥ 80", value: all.filter((e) => e.stage === "shortlisted").length, color: "var(--score-great)" }]} />
            <ul className="mt-5 space-y-2 border-t pt-4">
              {top.map(({ p, e }, i) => (
                <motion.li key={p.id} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: reduce ? 0 : 0.6 + i * 0.12 }} className="flex items-center gap-3">
                  <ProductArt id={p.id} category={p.category} className="size-10" />
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{p.title}</p><p className="text-xs text-muted-foreground">{p.category}</p></div>
                  <ScoreRing score={e.overall} size={40} stroke={4} />
                </motion.li>
              ))}
            </ul>
          </div>
          <motion.div aria-hidden animate={reduce ? undefined : { y: [0, -8, 0] }} transition={{ duration: 6, repeat: Infinity, ease: "easeInOut" }} className="surface glass absolute -bottom-6 -left-6 z-20 hidden items-center gap-3 px-4 py-3 sm:flex">
            <ShieldCheck className="size-5 text-[var(--score-low)]" /><div><p className="text-xs font-semibold">Rejected: trademark risk</p><p className="text-[11px] text-muted-foreground">“AirPods Pro Style Earbuds”</p></div>
          </motion.div>
        </motion.div>
      </div>
    </section>
  );
}

const PHASES = [
  { icon: Search, t: "Discover", d: "Eight CJ sources: new arrivals, trending, best sellers, fast shipping, local warehouses, discounts, recently updated, wishlisted.", span: "lg:col-span-2" },
  { icon: Filter, t: "Hard filters", d: "Out of stock, weak supplier, no images, slow, heavy, untracked, restricted, trademarked — rejected with the reason shown.", span: "" },
  { icon: Globe2, t: "Verify", d: "Is it really selling? Price, reviews, sellers and order estimates across Amazon, AliExpress, TikTok Shop, Temu and eBay.", span: "" },
  { icon: Megaphone, t: "Competitors", d: "Active ads, oldest ad, engagement and CTR estimates tell you if it’s a window or a crowd.", span: "" },
  { icon: TrendingUp, t: "Demand", d: "Five-year shape, seasonality, regional pull. Evergreen or a fad?", span: "" },
  { icon: Scale, t: "Score", d: "Trend, Viral, Hook, Profit, Competition, Satisfaction, Logistics — weighted by you, explained line by line.", span: "lg:col-span-2" },
  { icon: UserRound, t: "Persona", d: "Who buys it, why, and which angle opens the ad.", span: "" },
  { icon: Wand2, t: "SEO + media", d: "Titles, meta, FAQ, JSON-LD, infographics, size charts and short-video scripts.", span: "" },
];

function Pipeline() {
  return (
    <section id="pipeline" className="mx-auto max-w-6xl px-5 py-20">
      <motion.div initial="hidden" whileInView="show" viewport={{ once: true, margin: "-80px" }} variants={{ show: { transition: { staggerChildren: 0.06 } } }}>
        <motion.p variants={fade} className="mb-2 text-xs font-medium uppercase tracking-[0.14em] text-primary">The pipeline</motion.p>
        <motion.h2 variants={fade} className="font-display max-w-2xl text-4xl sm:text-5xl">Eight phases. One decision you can defend.</motion.h2>
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PHASES.map((p, i) => (
            <motion.div key={p.t} variants={fade} className={cn("surface group relative overflow-hidden p-5 transition-colors hover:border-primary/40", p.span)}>
              <span className="tabular absolute right-4 top-3 font-display text-5xl text-foreground/5">{i + 1}</span>
              <p.icon className="mb-4 size-5 text-primary" />
              <h3 className="mb-1.5 font-semibold">{p.t}</h3>
              <p className="text-sm leading-relaxed text-muted-foreground">{p.d}</p>
            </motion.div>
          ))}
        </div>
      </motion.div>
    </section>
  );
}

function ScoringDemo() {
  const sample = useMemo(() => {
    const p = CATALOG.find((x) => x.title.startsWith("Self-Cleaning Pet"))!;
    return evaluate(p, DEFAULT_SETTINGS);
  }, []);
  const [w, setW] = useState({ ...DEFAULT_SETTINGS.weights });
  const s = sample.scores!;
  const overall = overallScore(s, w);
  const total = KEYS.reduce((a, k) => a + w[k], 0) || 1;
  return (
    <section id="scoring" className="border-y bg-muted/30">
      <div className="mx-auto grid max-w-6xl gap-10 px-5 py-20 lg:grid-cols-[1fr_1.1fr] lg:items-center">
        <div>
          <p className="mb-2 text-xs font-medium uppercase tracking-[0.14em] text-primary">Explainable scoring</p>
          <h2 className="font-display text-4xl sm:text-5xl">Your weights. Your threshold. Every point traceable.</h2>
          <p className="mt-4 text-muted-foreground">Drag a weight and watch the same product re-score. Nothing is hidden: each score lists the exact signals behind it, and low-confidence data is flagged instead of presented as fact.</p>
          <ul className="mt-6 space-y-2 text-sm">
            {["Competition is inverted for you: higher always means a more open market.", "Profit includes ads, payment fees and refunds — not just gross margin.", "Hook is a transparent heuristic: you see what moved the score."].map((t) => <li key={t} className="flex gap-2"><BadgeCheck className="mt-0.5 size-4 shrink-0 text-[var(--score-great)]" />{t}</li>)}
          </ul>
        </div>
        <div className="surface p-5">
          <div className="mb-5 flex items-center justify-between">
            <div className="flex items-center gap-3"><ProductArt id="p001" category="Pet Supplies" className="size-11" /><div><p className="text-sm font-semibold">Self-Cleaning Pet Hair Remover</p><p className="text-xs text-muted-foreground">Try the weights</p></div></div>
            <ScoreRing score={overall} size={64} stroke={6} />
          </div>
          <ul className="space-y-4">
            {KEYS.map((k) => (
              <li key={k}>
                <div className="mb-1.5 flex items-center justify-between text-sm"><span className="font-medium">{SCORE_META[k].label}</span><span className="tabular text-xs text-muted-foreground">score {s[k].score} · weight {Math.round((w[k] / total) * 100)}%</span></div>
                <ScoreBar score={s[k].score} className="mb-2" />
                <Slider value={[w[k]]} min={0} max={40} onValueChange={(v) => setW((x) => ({ ...x, [k]: Array.isArray(v) ? v[0] : v }))} aria-label={`${SCORE_META[k].label} weight`} />
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

function Honest() {
  const items = [
    ["Real", "Scoring engine, hard-filter rules, profit model, template-based persona + SEO generation, canvas media studio, Shopify CSV export, CJ API 2.0 connector."],
    ["Modelled", "Marketplace, ad and trend numbers in the demo dataset are modelled — and labelled. Production connectors are specified phase by phase."],
    ["Constrained by platforms", "Meta’s Ad Library API only returns political and social-issue ads; Google Trends’ official API is invite-only alpha; CJ’s list endpoint doesn’t expose supplier rating or weight. We design around each."],
  ];
  return (
    <section id="honest" className="mx-auto max-w-6xl px-5 py-20">
      <p className="mb-2 text-xs font-medium uppercase tracking-[0.14em] text-primary">What’s real</p>
      <h2 className="font-display max-w-2xl text-4xl sm:text-5xl">No smoke. Here’s exactly what this demo does.</h2>
      <div className="mt-10 grid gap-4 md:grid-cols-3">{items.map(([t, d]) => <div key={t} className="surface p-6"><h3 className="mb-2 font-semibold">{t}</h3><p className="text-sm leading-relaxed text-muted-foreground">{d}</p></div>)}</div>
    </section>
  );
}

const FAQ = [
  ["Does it connect to CJ Dropshipping?", "Bring your own account: each workspace connects its own CJ API key (stored encrypted on the server, never in your browser) and syncs through CJ’s API 2.0. Until you connect, the app runs on a modelled demo dataset. Live syncing is rolling out in stages."],
  ["Is the AI real?", "On demo products, personas, hooks and SEO packs come from a built-in template generator and are labelled as such. On products from your own CJ catalog you can ask Claude for a listing draft. It uses your own Anthropic account, so Anthropic bills you and you set a monthly limit, and nothing is exported until you approve it."],
  ["Will it publish to my store?", "Not automatically. It exports a Shopify-importable CSV of drafts and JSON-LD. You review and publish."],
  ["Why do so few products reach 80?", "On purpose. An 80 means strong demand, healthy margin after ads, open competition and reliable shipping all at once. Lower the threshold or reweight in the Scoring lab."],
];

function Faq() {
  return (
    <section id="faq" className="mx-auto max-w-3xl px-5 pb-20">
      <h2 className="font-display mb-8 text-4xl">Questions</h2>
      <div className="divide-y rounded-2xl border">{FAQ.map(([q, a]) => <details key={q} className="group p-5 [&_summary::-webkit-details-marker]:hidden"><summary className="flex cursor-pointer items-center justify-between gap-4 font-medium">{q}<span className="text-muted-foreground transition-transform group-open:rotate-45">+</span></summary><p className="mt-3 text-sm leading-relaxed text-muted-foreground">{a}</p></details>)}</div>
    </section>
  );
}

export default function Landing() {
  return (
    <div className="min-h-screen">
      <Nav />
      <main>
        <Hero />
        <Pipeline />
        <ScoringDemo />
        <Honest />
        <Faq />
        <section className="mx-auto max-w-6xl px-5 pb-24">
          <div className="surface relative overflow-hidden p-10 text-center sm:p-16">
            <div className="aurora-blob pointer-events-none absolute left-1/2 top-0 h-64 w-[600px] -translate-x-1/2 rounded-full bg-aurora opacity-20 blur-3xl" />
            <h2 className="font-display relative text-4xl sm:text-5xl">Find your next winner in ten seconds.</h2>
            <p className="relative mx-auto mt-3 max-w-md text-muted-foreground">Run the pipeline on the demo catalog — no signup, nothing leaves your browser.</p>
            <Link href="/app/pipeline" className={cn(buttonVariants({ size: "lg" }), "relative mt-7")}><Zap /> Run the pipeline</Link>
          </div>
        </section>
      </main>
      <footer className="border-t py-8 text-center text-xs text-muted-foreground"><span className="inline-flex items-center gap-2"><Film className="size-3.5" /> Arcatic Inventory · demo build</span> · <CountUp value={CATALOG.length} /> demo products</footer>
    </div>
  );
}
