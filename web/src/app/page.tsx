"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowRight, Check, Plus } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { ConveyorArt, ForkliftArt, ParcelArt, ScaleArt, StockroomScene } from "@/components/art/scenes";
import { FilterArt } from "@/components/marketing/filter-art";
import { ProductArt } from "@/components/product-art";
import { ScoreBar, ScoreRing } from "@/components/score";
import { buttonVariants } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { CATALOG } from "@/lib/seed";
import { DEFAULT_SETTINGS, SCORE_META, evaluate, overallScore } from "@/lib/scoring";
import { DEFAULT_SUPPLIER } from "@/lib/suppliers/registry";
import { cn } from "@/lib/utils";
import type { ScoreKey } from "@/lib/types";

const KEYS = Object.keys(SCORE_META) as ScoreKey[];

function Nav() {
  return (
    <header className="sticky top-0 z-40 border-b bg-background/90 backdrop-blur-sm">
      <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-4 px-4 sm:px-6">
        <Link href="/" aria-label="Arcatic Inventory home"><Wordmark /></Link>
        <nav className="hidden items-center gap-8 text-[14px] text-muted-foreground md:flex" aria-label="Sections">
          <a href="#pipeline" className="transition-colors hover:text-foreground">How it works</a>
          <a href="#scoring" className="transition-colors hover:text-foreground">Scoring</a>
          <a href="#honest" className="transition-colors hover:text-foreground">What’s real</a>
          <a href="#faq" className="transition-colors hover:text-foreground">Questions</a>
        </nav>
        <div className="flex items-center gap-4">
          <Link href="/login" className="hidden text-[14px] text-muted-foreground transition-colors hover:text-foreground sm:inline">Sign in</Link>
          <Link href="/app" className={buttonVariants({ size: "sm" })}>Open the demo</Link>
        </div>
      </div>
    </header>
  );
}

function Hero() {
  const top = useMemo(
    () => CATALOG.map((p) => ({ p, e: evaluate(p, DEFAULT_SETTINGS) })).filter((x) => x.e.overall != null).sort((a, b) => (b.e.overall ?? 0) - (a.e.overall ?? 0))[0],
    [],
  );
  return (
    <section className="border-b">
      <div className="mx-auto grid min-h-[calc(100svh-64px)] max-w-[1200px] items-center gap-12 px-4 pb-20 pt-16 sm:px-6 lg:grid-cols-[1fr_1.08fr] lg:gap-16 lg:py-20">
        <div className="anim-rise max-w-[560px]">
          <h1 className="font-display text-[40px] leading-[1.06] tracking-[-0.03em] sm:text-[56px] lg:text-[64px]">Find products worth stocking before you spend on ads</h1>
          <p className="mt-6 max-w-[36rem] text-[18px] leading-[28px] text-muted-foreground">
            Arcatic connects to the suppliers you already use, sets aside risky products with the reason written on the tag, scores the rest on demand, margin after ads and shipping, and exports store-ready drafts.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href="/app" className={buttonVariants({ size: "lg" })}>Open the demo <ArrowRight /></Link>
            <a href="#scoring" className={buttonVariants({ size: "lg", variant: "outline" })}>See how scoring works</a>
          </div>
          <p className="mt-6 text-[13px] text-muted-foreground">{DEFAULT_SUPPLIER.title} is the first supplier you can connect. The demo needs no account</p>
        </div>

        <div className="relative">
          <div className="rounded-[20px] border bg-raised/60 px-4 pt-8 sm:px-8">
            <StockroomScene title="A stockroom: steel shelving full of cardboard crates, a pallet and a forklift lifting a crate" />
          </div>
          {top && (
            <div className="absolute -bottom-6 left-4 right-4 flex items-center gap-3 rounded-[14px] border bg-card p-3 shadow-[var(--shadow-float)] sm:left-auto sm:right-8 sm:w-[340px]">
              <ProductArt id={top.p.id} category={top.p.category} className="size-12 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-medium">{top.p.title}</p>
                <p className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted-foreground"><Check className="size-3.5 text-[var(--score-great)]" /> Passed every hard filter</p>
              </div>
              <ScoreRing score={top.e.overall} size={44} stroke={4} label="Overall score" />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

const FLOW = [
  { n: "01", t: "Bring in", d: `Search your supplier’s catalog by keyword, category and price. ${DEFAULT_SUPPLIER.name} first, more suppliers plug into the same catalog`, art: <ConveyorArt running crates={4} /> },
  { n: "02", t: "Filter", d: "Out of stock, slow, heavy, restricted or trademarked products are set aside, each with the rule that stopped it", art: <FilterArt /> },
  { n: "03", t: "Score", d: "Seven scores weighted by you, from trend and hook to profit after ads, fees and refunds", art: <ScaleArt value={81} /> },
  { n: "04", t: "Export", d: "Approved products leave as Shopify import drafts and JSON-LD. You review and publish", art: <ParcelArt count={2} /> },
];

const PHASES = [
  { t: "Discover", d: "Search the connected supplier’s catalog with your filters. The demo models eight sources, such as trending and local warehouses" },
  { t: "Hard filters", d: "Out of stock, weak supplier, no images, slow, heavy, untracked, restricted or trademarked, rejected with the reason shown" },
  { t: "Verify", d: "Price, reviews, sellers and order estimates across Amazon, AliExpress, TikTok Shop, Temu and eBay. Modelled in the demo" },
  { t: "Competitors", d: "Active ads, the oldest ad, engagement and click-through estimates show whether it is an opening or a crowd" },
  { t: "Demand", d: "Five-year shape, seasonality and regional pull: evergreen or a fad" },
  { t: "Score", d: "Trend, viral, hook, profit, competition, satisfaction and logistics, weighted by you and explained line by line" },
  { t: "Persona", d: "Who buys it, why, and which angle opens the ad" },
  { t: "SEO and media", d: "Titles, meta, FAQ, JSON-LD, infographics, size charts and short-video scripts" },
];

function Pipeline() {
  return (
    <section id="pipeline" className="mx-auto max-w-[1200px] scroll-mt-20 px-4 py-24 sm:px-6">
      <div className="grid gap-6 lg:grid-cols-2 lg:items-end">
        <h2 className="font-display max-w-[560px] text-[32px] leading-[1.12] sm:text-[44px]">From a supplier’s shelf to a store-ready draft</h2>
        <p className="max-w-[480px] text-[16px] leading-[26px] text-muted-foreground lg:justify-self-end">Four stations with eight checks inside them. Every product that leaves has a score you can read and a reason for every point</p>
      </div>

      <ol className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {FLOW.map((s) => (
          <li key={s.n} className="surface flex flex-col overflow-hidden">
            <div className="flex h-[168px] items-end justify-center bg-raised/60 px-6 pb-4 pt-6 [&>svg]:max-h-[140px] [&>svg]:w-auto [&>svg]:max-w-full">{s.art}</div>
            <div className="border-t p-5">
              <p className="font-mono text-[12px] text-muted-foreground">{s.n}</p>
              <h3 className="mt-1 text-[17px] font-medium">{s.t}</h3>
              <p className="mt-2 text-[14px] leading-[22px] text-muted-foreground">{s.d}</p>
            </div>
          </li>
        ))}
      </ol>

      <div className="mt-16 grid gap-x-12 sm:grid-cols-2">
        {PHASES.map((p, i) => (
          <div key={p.t} className="grid grid-cols-[40px_1fr] gap-3 border-t py-5">
            <span className="tabular font-mono text-[13px] text-muted-foreground">{String(i + 1).padStart(2, "0")}</span>
            <div>
              <h3 className="text-[15px] font-medium">{p.t}</h3>
              <p className="mt-1 text-[14px] leading-[22px] text-muted-foreground">{p.d}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function ScoringDemo() {
  const sample = useMemo(() => {
    const p = CATALOG.find((x) => x.title.startsWith("Self-Cleaning Pet"))!;
    return { p, e: evaluate(p, DEFAULT_SETTINGS) };
  }, []);
  const [w, setW] = useState({ ...DEFAULT_SETTINGS.weights });
  const s = sample.e.scores!;
  const overall = overallScore(s, w);
  const total = KEYS.reduce((a, k) => a + w[k], 0) || 1;
  return (
    <section id="scoring" className="scroll-mt-16 border-y bg-sidebar">
      <div className="mx-auto grid max-w-[1200px] gap-12 px-4 py-24 sm:px-6 lg:grid-cols-[1fr_1.1fr] lg:items-center">
        <div>
          <h2 className="font-display text-[32px] leading-[1.12] sm:text-[44px]">Your weights, your threshold, every point traceable</h2>
          <p className="mt-4 max-w-[480px] text-[16px] leading-[26px] text-muted-foreground">Move a weight and the same product is weighed again. Each score lists the signals behind it, and data with low confidence is flagged instead of presented as fact.</p>
          <ul className="mt-8 space-y-3 text-[14px] leading-[22px]">
            {["Competition is inverted for you: higher always means a more open market", "Profit includes ads, payment fees and refunds, not just gross margin", "Hook is a plain heuristic, and you see what moved it"].map((t) => (
              <li key={t} className="flex gap-3"><Check className="mt-0.5 size-4 shrink-0 text-[var(--score-great)]" />{t}</li>
            ))}
          </ul>
          <div className="mt-10 hidden w-[220px] lg:block"><ScaleArt value={overall} title={`Scale reading ${Math.round(overall)} out of 100`} /></div>
        </div>
        <div className="surface p-5 sm:p-6">
          <div className="mb-6 flex items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <ProductArt id={sample.p.id} category={sample.p.category} className="size-12 shrink-0" />
              <div className="min-w-0"><p className="truncate text-[15px] font-medium">Self-Cleaning Pet Hair Remover</p><p className="text-[13px] text-muted-foreground">Move the weights</p></div>
            </div>
            <ScoreRing score={overall} size={64} stroke={5} label="Overall score" />
          </div>
          <ul className="space-y-5">
            {KEYS.map((k) => (
              <li key={k}>
                <div className="mb-2 flex items-center justify-between gap-3 text-[14px]">
                  <span className="font-medium">{SCORE_META[k].label}</span>
                  <span className="tabular font-mono text-[12px] text-muted-foreground">score {s[k].score} · weight {Math.round((w[k] / total) * 100)}%</span>
                </div>
                <ScoreBar score={s[k].score} className="mb-2.5" />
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
    ["Real", `Scoring engine, hard-filter rules, profit model, template-based persona and SEO generation, the canvas media studio, Shopify CSV export and a connector for ${DEFAULT_SUPPLIER.title}, the first supported supplier.`],
    ["Modelled", "Marketplace, ad and trend numbers in the demo dataset are modelled, and labelled as such. Products from your own supplier get no overall score until real demand data exists."],
    ["Limited by platforms", `Meta’s Ad Library API only returns political and social-issue ads, Google Trends’ official API is an invite-only alpha, and ${DEFAULT_SUPPLIER.name}’s search does not return supplier rating or weight. The product is designed around each.`],
  ];
  return (
    <section id="honest" className="mx-auto max-w-[1200px] scroll-mt-20 px-4 py-24 sm:px-6">
      <h2 className="font-display max-w-[640px] text-[32px] leading-[1.12] sm:text-[44px]">What this demo does, and what it only models</h2>
      <div className="mt-12 grid gap-4 md:grid-cols-3">
        {items.map(([t, d], i) => (
          <div key={t} className="surface p-6">
            <p className="flex items-center gap-2 text-[15px] font-medium">
              <span aria-hidden className="size-2 rounded-full" style={{ background: ["var(--score-great)", "var(--score-mid)", "var(--steel)"][i] }} />
              {t}
            </p>
            <p className="mt-3 text-[14px] leading-[22px] text-muted-foreground">{d}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

const FAQ = [
  ["Which suppliers can I connect?", `Each workspace connects its own supplier account. The key is stored encrypted on the server, never in your browser. ${DEFAULT_SUPPLIER.title} is the first supported supplier, and the catalog is built so others plug into it. Until you connect one, the app runs on a modelled demo dataset.`],
  ["Is the AI real?", "On demo products, personas, hooks and SEO packs come from a built-in template generator and are labelled as such. On products from your own supplier you can ask Claude for a listing draft. It uses your own Anthropic account, so Anthropic bills you and you set a monthly limit, and nothing is exported until you approve it."],
  ["Will it publish to my store?", "Not automatically. It exports a Shopify import CSV of drafts and JSON-LD. You review and publish."],
  ["Why do so few products reach 80?", "On purpose. An 80 means strong demand, a healthy margin after ads, open competition and reliable shipping at once. Lower the threshold or change the weights in the Scoring lab."],
];

function Faq() {
  return (
    <section id="faq" className="mx-auto max-w-[800px] scroll-mt-20 px-4 pb-24 sm:px-6">
      <h2 className="font-display mb-8 text-[32px] leading-[1.12]">Questions</h2>
      <div className="divide-y rounded-[14px] border bg-card">
        {FAQ.map(([q, a]) => (
          <details key={q} className="group p-5 [&_summary::-webkit-details-marker]:hidden">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[15px] font-medium">
              {q}
              <Plus className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-45" />
            </summary>
            <p className="mt-3 text-[14px] leading-[22px] text-muted-foreground">{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export default function Landing() {
  return (
    <div className="min-h-screen overflow-x-clip">
      <Nav />
      <main>
        <Hero />
        <Pipeline />
        <ScoringDemo />
        <Honest />
        <Faq />
        <section className="mx-auto max-w-[1200px] px-4 pb-24 sm:px-6">
          <div className="surface grid items-center gap-8 overflow-hidden p-8 sm:p-12 md:grid-cols-[1fr_auto]">
            <div>
              <h2 className="font-display text-[32px] leading-[1.12] sm:text-[40px]">Run the pipeline on the demo stock</h2>
              <p className="mt-3 max-w-[440px] text-[16px] leading-[26px] text-muted-foreground">{CATALOG.length} modelled products, checked and scored in about ten seconds. No account, and nothing leaves your browser</p>
              <Link href="/app/pipeline" className={cn(buttonVariants({ size: "lg" }), "mt-8")}>Run the pipeline <ArrowRight /></Link>
            </div>
            <div className="w-[220px] justify-self-center md:w-[260px]"><ForkliftArt title="A forklift carrying a crate" /></div>
          </div>
        </section>
      </main>
      <footer className="border-t">
        <div className="mx-auto flex max-w-[1200px] flex-col items-center justify-between gap-3 px-4 py-8 text-[13px] text-muted-foreground sm:flex-row sm:px-6">
          <Wordmark className="[&_svg]:size-6" />
          <span>Demo build · <span className="tabular font-mono">{CATALOG.length}</span> demo products</span>
        </div>
      </footer>
    </div>
  );
}
