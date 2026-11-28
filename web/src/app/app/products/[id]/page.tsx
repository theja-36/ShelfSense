"use client";

import Link from "next/link";
import { useState } from "react";
import { useParams } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, BadgeCheck, Check, CircleAlert, Copy, Loader2, Sparkles, X } from "lucide-react";
import { ProductArt } from "@/components/product-art";
import { ScoreBar, ScoreRing, ScorePill, StageBadge } from "@/components/score";
import { ScoreRadar, Sparkline } from "@/components/charts";
import { MediaStudio } from "@/components/media-studio";
import { CjProductView } from "@/components/pipeline/cj-product-view";
import { parseProductId } from "@/lib/suppliers/registry";
import { EmptyState } from "@/components/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { localEnrichment } from "@/lib/enrich";
import { SCORE_META } from "@/lib/scoring";
import { CATALOG } from "@/lib/seed";
import { isCjRow, useRows, useStore, type DemoRow } from "@/lib/store";
import { jsonLdSnippet } from "@/lib/pipeline/copy";
import { compact, usd } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Channel, ScoreKey } from "@/lib/types";

const KEYS = Object.keys(SCORE_META) as ScoreKey[];

function copy(text: string, label = "Copied") {
  navigator.clipboard.writeText(text).then(() => toast.success(label), () => toast.error("Clipboard unavailable"));
}

function Field({ label, value, mono, multiline }: { label: string; value: string; mono?: boolean; multiline?: boolean }) {
  return (
    <div className="group rounded-lg border p-3">
      <div className="mb-1 flex items-center justify-between"><span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{label}</span><button aria-label={`Copy ${label}`} onClick={() => copy(value, `${label} copied`)} className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"><Copy className="size-3.5 text-muted-foreground hover:text-foreground" /></button></div>
      <p className={cn("text-sm", mono && "font-mono text-xs", multiline && "whitespace-pre-wrap")}>{value}</p>
      {(label.includes("title") || label.includes("Meta")) && <p className="mt-1 text-[11px] text-muted-foreground">{value.length} chars</p>}
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return <div className="rounded-lg border p-3"><p className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p><p className="tabular mt-1 text-lg font-semibold">{value}</p>{sub && <p className="text-xs text-muted-foreground">{sub}</p>}</div>;
}

export default function ProductPage() {
  const { id } = useParams<{ id: string }>();
  const rows = useRows();
  const hydrated = useStore((s) => s.hydrated);
  const row = rows.find((r) => r.product.id === id);

  if (!row) {
    // CJ products arrive with the workspace load: do not claim "not found" before it finished
    if (!hydrated && parseProductId(id)) return <p role="status" className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading your CJ product…</p>;
    return <EmptyState icon={<CircleAlert className="size-5" />} title="Product not found" body="The link is wrong, or the product was removed from the pipeline." action={<Link href="/app/products" className={buttonVariants({ variant: "outline" })}>Back to products</Link>} />;
  }
  return isCjRow(row) ? <CjProductView row={row} /> : <DemoProductView key={row.product.id} row={row} />;
}

function DemoProductView({ row }: { row: DemoRow }) {
  const settings = useStore((s) => s.settings);
  const enrichments = useStore((s) => s.enrichments);
  const setEnrichment = useStore((s) => s.setEnrichment);
  const toggleApproved = useStore((s) => s.toggleApproved);
  const [busy, setBusy] = useState(false);

  const p = row.product;
  const stored = enrichments[p.id];
  const enr = stored ?? localEnrichment(p, settings, CATALOG);

  const ev = row.eval;
  const s = ev.scores;

  const generate = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/ai/enrich", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ product: p, settings }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Request failed");
      setEnrichment(p.id, json.enrichment);
      toast[json.enrichment.source === "claude" ? "success" : "info"](json.enrichment.source === "claude" ? "Generated with Claude" : (json.note ?? "Generated from templates"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Generation failed");
    } finally {
      setBusy(false);
    }
  };

  const channels: [string, Channel][] = [["Amazon", p.market.amazon], ["AliExpress", p.market.aliexpress], ["TikTok Shop", p.market.tiktokShop], ["Temu", p.market.temu], ["eBay", p.market.ebay]];
  const pf = ev.profit;

  return (
    <>
      <Link href="/app/products" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Products</Link>

      <header className="surface mb-6 flex flex-col gap-5 p-5 sm:flex-row sm:items-center">
        <ProductArt id={p.id} category={p.category} className="size-24 shrink-0 sm:size-28" />
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex flex-wrap items-center gap-2"><StageBadge stage={ev.stage} /><span className="text-xs text-muted-foreground">{p.category} · {p.subcategory} · {p.sku}</span><span className="rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground">Demo data</span></div>
          <h1 className="font-display text-3xl leading-tight">{p.title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{usd(p.cost)} cost · ships {p.shippingDaysMin}–{p.shippingDaysMax}d from {p.warehouse} · {p.supplier}{p.supplierRating != null && ` (${p.supplierRating}%)`}</p>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-center"><ScoreRing score={ev.overall} size={84} stroke={7} label="Overall score" /><p className="mt-1 text-[11px] text-muted-foreground">Overall</p></div>
          <div className="flex flex-col gap-2">
            <Button onClick={() => toggleApproved(p.id)} disabled={ev.stage === "rejected"} variant={row.approved ? "secondary" : "default"}>{row.approved ? <><BadgeCheck /> Approved</> : <><Check /> Approve for listing</>}</Button>
            <Button variant="outline" onClick={generate} disabled={busy || ev.stage === "rejected"}>{busy ? <Loader2 className="animate-spin" /> : <Sparkles />} {stored ? "Regenerate" : "Generate with AI"}</Button>
          </div>
        </div>
      </header>

      {ev.stage === "rejected" && (
        <div className="mb-6 rounded-xl border border-[var(--score-low)]/30 bg-[var(--score-low)]/8 p-4">
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-[var(--score-low)]"><X className="size-4" /> Rejected in Phase 1</p>
          <ul className="space-y-1 text-sm">{ev.rules.filter((r) => !r.passed).map((r) => <li key={r.id}><strong>{r.label}</strong> — <span className="text-muted-foreground">{r.detail}</span></li>)}</ul>
          <p className="mt-3 text-xs text-muted-foreground">Change the rule in the <Link href="/app/scoring" className="text-primary underline">Scoring lab</Link> to evaluate it anyway.</p>
        </div>
      )}
      {ev.warnings.length > 0 && ev.stage !== "rejected" && <div className="mb-6 rounded-xl border border-[var(--score-mid)]/30 bg-[var(--score-mid)]/8 p-3 text-sm">⚠ {ev.warnings.join(" · ")}</div>}

      <Tabs defaultValue="score">
        <TabsList className="mb-4 h-auto! flex-wrap justify-start">
          <TabsTrigger value="score">Score breakdown</TabsTrigger>
          <TabsTrigger value="supply">Supply & profit</TabsTrigger>
          <TabsTrigger value="market">Market & demand</TabsTrigger>
          <TabsTrigger value="copy">Audience & SEO</TabsTrigger>
          <TabsTrigger value="media">Media studio</TabsTrigger>
        </TabsList>

        {/* ------------------------------------------------ SCORE */}
        <TabsContent value="score">
          {!s ? <EmptyState icon={<CircleAlert className="size-5" />} title="Not scored" body="Rejected products skip scoring. See the failing rules above." /> : (
            <div className="grid gap-6 xl:grid-cols-[380px_1fr]">
              <section className="surface p-5">
                <h2 className="mb-1 text-sm font-semibold">Score shape</h2>
                <p className="mb-2 text-xs text-muted-foreground">Competition shown as <em>openness</em> (100 − saturation) so bigger is always better.</p>
                <ScoreRadar overall={ev.overall} data={KEYS.map((k) => ({ key: k, label: SCORE_META[k].short, value: s[k].score }))} />
                <div className="mt-2 grid grid-cols-2 gap-2 text-xs"><Stat label="Confidence" value={`${Math.round(ev.confidence * 100)}%`} sub="modelled inputs" /><Stat label="Saturation" value={ev.competitionIntensity} sub="0 open · 100 crowded" /></div>
              </section>
              <section className="grid gap-4 sm:grid-cols-2">
                {KEYS.map((k) => (
                  <div key={k} className="surface p-4">
                    <div className="mb-2 flex items-center justify-between gap-3"><div><h3 className="text-sm font-semibold">{SCORE_META[k].label}</h3><p className="tabular text-[11px] text-muted-foreground">weight {Math.round((settings.weights[k] / (Object.values(settings.weights).reduce((a, b) => a + b, 0) || 1)) * 100)}%</p></div><ScorePill score={s[k].score} className="text-base" /></div>
                    <ScoreBar score={s[k].score} className="mb-3" />
                    <ul className="space-y-1.5">
                      {s[k].drivers.slice(0, 5).map((d, i) => (
                        <li key={i} className="flex items-start gap-2 text-xs"><span className={cn("mt-1 size-1.5 shrink-0 rounded-full", d.tone === "good" ? "bg-[var(--score-great)]" : d.tone === "bad" ? "bg-[var(--score-low)]" : "bg-muted-foreground/50")} /><span><span className="font-medium">{d.label}</span> <span className="text-muted-foreground">— {d.detail}</span></span></li>
                      ))}
                    </ul>
                  </div>
                ))}
              </section>
            </div>
          )}
        </TabsContent>

        {/* ------------------------------------------------ SUPPLY */}
        <TabsContent value="supply">
          <div className="grid gap-6 xl:grid-cols-[1fr_380px]">
            <div className="space-y-6">
              <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label="Supplier cost" value={usd(p.cost)} sub={p.discountPct ? `was ${usd(p.previousPrice)} · −${p.discountPct}%` : undefined} />
                <Stat label="Shipping" value={usd(p.shippingCost)} sub={`${p.shippingDaysMin}–${p.shippingDaysMax} days`} />
                <Stat label="Inventory" value={compact(p.inventory)} sub={`${p.warehouse} warehouse`} />
                <Stat label="Weight" value={`${Math.round(p.weightKg * 1000)} g`} sub={`${p.dimensionsCm.join("×")} cm`} />
              </section>
              {pf && (
                <section className="surface p-5">
                  <h2 className="mb-1 text-sm font-semibold">Where each sale goes</h2>
                  <p className="mb-4 text-xs text-muted-foreground">At an expected price of <strong>{usd(pf.expectedPrice)}</strong> · break-even ROAS <strong>{pf.breakEvenRoas.toFixed(2)}×</strong></p>
                  <div className="flex h-9 overflow-hidden rounded-lg text-[11px] font-medium" role="img" aria-label="Price split">
                    {([["Product", pf.cost, "var(--chart-3)"], ["Shipping", pf.shipping, "var(--chart-1)"], ["Ads", pf.ads, "var(--chart-4)"], ["Fees", pf.fees, "var(--chart-5)"], ["Refunds", pf.refunds, "var(--muted-foreground)"], ["Profit", Math.max(0, pf.unitProfit), "var(--score-great)"]] as const).map(([l, v, c]) => (
                      <div key={l} className="grid place-items-center text-[var(--primary-foreground)]" style={{ width: `${(v / pf.expectedPrice) * 100}%`, background: c }} title={`${l}: ${usd(v)}`}>{(v / pf.expectedPrice) > 0.09 ? l : ""}</div>
                    ))}
                  </div>
                  <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
                    {[["Product", pf.cost], ["Shipping", pf.shipping], ["Advertising", pf.ads], ["Payment fees", pf.fees], ["Refund reserve", pf.refunds], ["Unit profit", pf.unitProfit]].map(([l, v]) => <div key={l as string} className="flex justify-between border-b py-1"><dt className="text-muted-foreground">{l}</dt><dd className={cn("tabular font-medium", l === "Unit profit" && (pf.unitProfit > 0 ? "text-[var(--score-great)]" : "text-[var(--score-low)]"))}>{usd(v as number)}</dd></div>)}
                  </dl>
                </section>
              )}
              <section className="surface overflow-hidden">
                <Table>
                  <TableHeader><TableRow><TableHead>Variant</TableHead><TableHead>SKU</TableHead><TableHead className="text-right">Stock</TableHead><TableHead className="text-right">Cost</TableHead></TableRow></TableHeader>
                  <TableBody>{p.variants.map((v) => <TableRow key={v.sku}><TableCell>{v.label}</TableCell><TableCell className="font-mono text-xs">{v.sku}</TableCell><TableCell className="tabular text-right">{v.stock.toLocaleString()}</TableCell><TableCell className="tabular text-right">{usd(v.cost)}</TableCell></TableRow>)}</TableBody>
                </Table>
              </section>
            </div>
            <section className="surface h-fit p-5">
              <h2 className="mb-3 text-sm font-semibold">Phase 1 checklist</h2>
              <ul className="space-y-2.5">
                {ev.rules.map((r) => (
                  <li key={r.id} className="flex items-start gap-2.5 text-sm">
                    {r.passed ? <Check className="mt-0.5 size-4 shrink-0 text-[var(--score-great)]" /> : <X className="mt-0.5 size-4 shrink-0 text-[var(--score-low)]" />}
                    <span><span className="font-medium">{r.label}</span><span className="block text-xs text-muted-foreground">{r.detail}</span></span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </TabsContent>

        {/* ------------------------------------------------ MARKET */}
        <TabsContent value="market">
          <div className="space-y-6">
            <section className="surface overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Channel</TableHead><TableHead className="text-right">Price</TableHead><TableHead className="text-right">Rating</TableHead><TableHead className="text-right">Reviews</TableHead><TableHead className="text-right">Sellers</TableHead><TableHead className="text-right">Est. orders/day</TableHead><TableHead className="text-right">Monthly</TableHead><TableHead>Badge</TableHead></TableRow></TableHeader>
                <TableBody>{channels.map(([n, c]) => <TableRow key={n}><TableCell className="font-medium">{n}</TableCell><TableCell className="tabular text-right">{c.available ? usd(c.price) : "—"}</TableCell><TableCell className="tabular text-right">{c.available ? `${c.rating}★` : "—"}</TableCell><TableCell className="tabular text-right">{compact(c.reviews)}</TableCell><TableCell className="tabular text-right">{c.sellers}</TableCell><TableCell className="tabular text-right">{compact(c.estDailyOrders)}</TableCell><TableCell className="tabular text-right">{compact(c.monthlySales)}</TableCell><TableCell>{c.bestseller ? <span className="rounded-full bg-[var(--score-mid)]/15 px-2 py-0.5 text-[11px] text-[var(--score-mid)]">Bestseller</span> : <span className="text-muted-foreground">—</span>}</TableCell></TableRow>)}</TableBody>
              </Table>
            </section>
            <div className="grid gap-6 lg:grid-cols-2">
              <section className="surface p-5">
                <div className="mb-1 flex items-baseline justify-between"><h2 className="text-sm font-semibold">5-year search interest</h2><span className="tabular text-xs text-muted-foreground">{compact(p.demand.monthlySearchVolume)}/mo</span></div>
                <Sparkline data={p.demand.history5y} width={600} height={140} className="mt-2 h-36 w-full" />
                <div className="mt-1 flex justify-between text-[11px] text-muted-foreground"><span>5 yrs ago</span><span>Now</span></div>
                <div className="mt-4 space-y-1.5">{(Object.entries(p.demand.regional) as [string, number][]).map(([r, v]) => <div key={r} className="flex items-center gap-2 text-xs"><span className="w-6 text-muted-foreground">{r}</span><div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${v * 100 * 1.4}%` }} /></div><span className="tabular w-8 text-right">{Math.round(v * 100)}%</span></div>)}</div>
              </section>
              <section className="surface p-5">
                <h2 className="mb-3 text-sm font-semibold">Competitor ads</h2>
                <div className="grid grid-cols-2 gap-3"><Stat label="Active ads" value={compact(p.ads.activeAds)} /><Stat label="Oldest ad" value={`${p.ads.oldestAdDays}d`} /><Stat label="Video views" value={compact(p.ads.videoViews)} /><Stat label="Est. CTR" value={`${(p.ads.ctrEstimate * 100).toFixed(2)}%`} /><Stat label="Likes" value={compact(p.ads.likes)} /><Stat label="Shares" value={compact(p.ads.shares)} /></div>
                <p className="mt-3 text-xs text-muted-foreground">Meta {p.ads.channels.metaAds} · TikTok {p.ads.channels.tiktokAds} · Google Shopping {p.ads.channels.googleShopping} · Pinterest {p.ads.channels.pinterest}</p>
              </section>
            </div>
            <p className="text-xs text-muted-foreground">These figures are modelled for the demo dataset. In production they come from marketplace and ad-library connectors, each labelled measured vs estimated.</p>
          </div>
        </TabsContent>

        {/* ------------------------------------------------ COPY */}
        <TabsContent value="copy">
          <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
            <span className={cn("rounded-full border px-2.5 py-1 font-medium", enr.source === "claude" ? "border-primary/40 bg-primary/10 text-primary" : "text-muted-foreground")}>{enr.source === "claude" ? `Generated by Claude · ${enr.model}` : stored ? "Template output" : "Template preview"}</span>
            {!stored && <span className="text-muted-foreground">This demo product uses the built-in template engine. Claude writes drafts only for products from your own CJ catalog.</span>}
          </div>
          <div className="grid gap-6 xl:grid-cols-2">
            <section className="surface space-y-3 p-5">
              <h2 className="text-sm font-semibold">Customer persona</h2>
              <p className="text-sm leading-relaxed">{enr.persona.summary}</p>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                {[["Gender", enr.persona.gender], ["Age", enr.persona.ageRange], ["Income", enr.persona.incomeRange], ["Markets", enr.persona.countries.join(", ")], ["Motivation", enr.persona.buyingMotivation]].map(([k, v]) => <div key={k}><dt className="text-[11px] uppercase tracking-wider text-muted-foreground">{k}</dt><dd>{v}</dd></div>)}
              </dl>
              {([["Interests", enr.persona.interests], ["Pain points", enr.persona.painPoints], ["Emotional triggers", enr.persona.emotionalTriggers], ["Ad angles", enr.persona.adAngles]] as const).map(([k, v]) => (
                <div key={k}><p className="mb-1.5 text-[11px] uppercase tracking-wider text-muted-foreground">{k}</p><div className="flex flex-wrap gap-1.5">{v.map((x) => <span key={x} className="rounded-full bg-muted px-2.5 py-1 text-xs">{x}</span>)}</div></div>
              ))}
              {enr.hook && <div className="rounded-lg border bg-muted/40 p-3 text-sm"><p className="mb-1 font-medium">Hook · {enr.hook.score}/100</p><p className="text-xs text-muted-foreground">{enr.hook.rationale}</p><p className="mt-2 text-xs"><strong>First 3 seconds:</strong> {enr.hook.firstThreeSeconds}</p></div>}
            </section>
            <section className="space-y-3">
              <Field label="Product title" value={enr.seo.productTitle} />
              <Field label="SEO title" value={enr.seo.seoTitle} />
              <Field label="Meta title" value={enr.seo.metaTitle} />
              <Field label="Meta description" value={enr.seo.metaDescription} />
              <Field label="Slug / canonical" value={`${enr.seo.slug}\n${enr.seo.canonicalUrl}`} mono multiline />
              <Field label="Short description" value={enr.seo.shortDescription} />
            </section>
            <section className="surface p-5 xl:col-span-2">
              <div className="mb-2 flex items-center justify-between"><h2 className="text-sm font-semibold">Product description</h2><Button size="sm" variant="outline" onClick={() => copy(enr.seo.description, "Description copied")}><Copy /> Copy Markdown</Button></div>
              <pre className="scrollbar-thin max-h-80 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-4 text-sm leading-relaxed">{enr.seo.description}</pre>
            </section>
            <section className="surface space-y-3 p-5">
              <h2 className="text-sm font-semibold">Features & benefits</h2>
              <ul className="list-disc space-y-1 pl-5 text-sm">{enr.seo.features.map((f) => <li key={f}>{f}</li>)}</ul>
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">{enr.seo.benefits.map((f) => <li key={f}>{f}</li>)}</ul>
              <h3 className="pt-2 text-sm font-semibold">FAQ</h3>
              <dl className="space-y-2">{enr.seo.faq.map((f) => <div key={f.q}><dt className="text-sm font-medium">{f.q}</dt><dd className="text-sm text-muted-foreground">{f.a}</dd></div>)}</dl>
            </section>
            <section className="surface space-y-4 p-5">
              <h2 className="text-sm font-semibold">Keywords, tags & merchandising</h2>
              {([["Long-tail", enr.seo.keywords.longTail], ["Questions", enr.seo.keywords.question], ["Voice search", enr.seo.keywords.voice], ["Tags", enr.seo.tags], ["Collections", enr.seo.collections], ["Related", enr.seo.related], ["Cross-sell", enr.seo.crossSell], ["Upsell", enr.seo.upsell], ["Image alt text", enr.seo.imageAlts]] as const).map(([k, v]) => v.length ? <div key={k}><p className="mb-1 text-[11px] uppercase tracking-wider text-muted-foreground">{k}</p><div className="flex flex-wrap gap-1.5">{v.map((x) => <span key={x} className="rounded-md border px-2 py-1 text-xs">{x}</span>)}</div></div> : null)}
            </section>
            <section className="surface p-5 xl:col-span-2">
              <div className="mb-2 flex items-center justify-between"><h2 className="text-sm font-semibold">Schema markup (JSON-LD)</h2><Button size="sm" variant="outline" onClick={() => copy(jsonLdSnippet(enr.seo.jsonLd), "JSON-LD copied")}><Copy /> Copy snippet</Button></div>
              <pre className="scrollbar-thin max-h-72 overflow-auto rounded-lg bg-muted/50 p-4 font-mono text-xs">{JSON.stringify(enr.seo.jsonLd, null, 2)}</pre>
              <p className="mt-2 text-xs text-muted-foreground">No <code>aggregateRating</code> is emitted on purpose — publishing ratings you did not collect violates Google’s structured-data policy.</p>
            </section>
          </div>
        </TabsContent>

        <TabsContent value="media"><MediaStudio product={p} enrichment={stored} /></TabsContent>
      </Tabs>
    </>
  );
}
