"use client";

import Link from "next/link";
import { useState } from "react";
import { useParams } from "next/navigation";
import { toast } from "sonner";
import { BadgeCheck, Check, Copy, Loader2, PenLine, TriangleAlert, X } from "lucide-react";
import { StageBadge } from "@/components/score";
import { ScoreRadar, Sparkline } from "@/components/charts";
import { MediaStudio } from "@/components/media-studio";
import { CjProductView } from "@/components/pipeline/cj-product-view";
import { LoadingStackArt, LostCrateArt, ScaleArt } from "@/components/art/scenes";
import { StatusScreen } from "@/components/status-screen";
import { SkuTag } from "@/components/sku-tag";
import { EmptyState } from "@/components/page-header";
import { BackLink, Chip, CheckRow, CopyField, Drivers, Gallery, KeyValues, Notice, Pre, ProfitWaterfall, Section, Stat, copyText } from "@/components/product/parts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { parseProductId } from "@/lib/suppliers/registry";
import { localEnrichment } from "@/lib/enrich";
import { SCORE_META } from "@/lib/scoring";
import { CATALOG } from "@/lib/seed";
import { isCjRow, useRows, useStore, type DemoRow } from "@/lib/store";
import { jsonLdSnippet } from "@/lib/pipeline/copy";
import { compact, scoreColor, usd } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Channel, ScoreKey } from "@/lib/types";

const KEYS = Object.keys(SCORE_META) as ScoreKey[];

export default function ProductPage() {
  const { id } = useParams<{ id: string }>();
  const rows = useRows();
  const hydrated = useStore((s) => s.hydrated);
  const row = rows.find((r) => r.product.id === id);

  if (!row) {
    // Supplier products arrive with the workspace load: do not claim "not found" before it finished
    if (!hydrated && parseProductId(id))
      return (
        <div role="status" className="flex flex-col items-center gap-4 py-20 text-[14px] text-muted-foreground">
          <div className="w-28"><LoadingStackArt /></div>
          Loading your product
        </div>
      );
    return (
      <StatusScreen
        art={<LostCrateArt />}
        code="Product not found"
        title="Nothing stored under this label"
        body="The link is wrong, or the product was taken out of the pipeline."
        actions={<Link href="/app/products" className={buttonVariants({ variant: "ink" })}>Back to products</Link>}
      />
    );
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
  const weightTotal = Object.values(settings.weights).reduce((a, b) => a + b, 0) || 1;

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
      <BackLink />

      <header className="surface mb-6 grid gap-6 p-5 sm:p-6 md:grid-cols-[176px_minmax(0,1fr)] xl:grid-cols-[200px_minmax(0,1fr)_260px]">
        <Gallery id={p.id} category={p.category} images={p.images} alt={p.title} />
        <div className="flex min-w-0 flex-col">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <StageBadge stage={ev.stage} />
            <SkuTag title="Stock-keeping unit">{p.sku}</SkuTag>
            <span className="inline-flex h-6 items-center rounded-[6px] border border-dashed px-2 text-[12px] text-muted-foreground">Demo data</span>
          </div>
          <h1 className="font-display text-[28px] leading-[1.15] sm:text-[32px]">{p.title}</h1>
          <p className="mt-2 text-[14px] text-muted-foreground">{p.category} · {p.subcategory}</p>
          <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-3 text-[14px] sm:grid-cols-4">
            <div><dt className="text-[13px] text-muted-foreground">Cost</dt><dd className="tabular mt-0.5 font-mono">{usd(p.cost)}</dd></div>
            <div><dt className="text-[13px] text-muted-foreground">Ships in</dt><dd className="tabular mt-0.5 font-mono">{p.shippingDaysMin}–{p.shippingDaysMax} days</dd></div>
            <div><dt className="text-[13px] text-muted-foreground">From</dt><dd className="mt-0.5">{p.warehouse}</dd></div>
            <div><dt className="text-[13px] text-muted-foreground">Supplier</dt><dd className="mt-0.5 truncate" title={p.supplier}>{p.supplier}{p.supplierRating != null && <span className="tabular font-mono text-muted-foreground"> {p.supplierRating}%</span>}</dd></div>
          </dl>
          <div className="mt-auto flex flex-wrap gap-2 pt-6">
            <Button onClick={() => toggleApproved(p.id)} disabled={ev.stage === "rejected"} variant={row.approved ? "secondary" : "default"}>{row.approved ? <><BadgeCheck /> Approved for listing</> : <><Check /> Approve for listing</>}</Button>
            <Button variant="outline" onClick={generate} disabled={busy || ev.stage === "rejected"}>{busy ? <Loader2 className="animate-spin" /> : <PenLine />} {stored ? "Write copy again" : "Write copy"}</Button>
          </div>
        </div>
        <div className="flex flex-col items-center justify-center rounded-[12px] bg-raised px-4 pb-4 pt-2 md:col-span-2 md:flex-row md:gap-6 xl:col-span-1 xl:flex-col xl:gap-0">
          <div className="w-40 md:w-36 xl:w-44"><ScaleArt value={ev.overall} title={ev.overall == null ? "Not scored" : `Overall score ${Math.round(ev.overall)} of 100`} /></div>
          <div className="text-center">
            <p className="tabular font-mono text-[32px] leading-none" style={{ color: ev.overall == null ? undefined : scoreColor(ev.overall) }}>{ev.overall == null ? "—" : Math.round(ev.overall)}</p>
            <p className="mt-1.5 text-[13px] text-muted-foreground">{ev.overall == null ? "Not scored" : `Overall of 100 · ${Math.round(ev.confidence * 100)}% confidence`}</p>
          </div>
        </div>
      </header>

      {ev.stage === "rejected" && (
        <Notice tone="low" role="alert" className="mb-6" icon={<X className="size-4" />} title="Rejected by the hard filters">
          <ul className="space-y-1">{ev.rules.filter((r) => !r.passed).map((r) => <li key={r.id}><span className="font-medium">{r.label}</span> <span className="text-muted-foreground">{r.detail}</span></li>)}</ul>
          <p className="mt-3 text-[13px] text-muted-foreground">Change the rule in the <Link href="/app/scoring" className="font-medium text-foreground underline underline-offset-4">Scoring lab</Link> to evaluate it anyway</p>
        </Notice>
      )}
      {ev.warnings.length > 0 && ev.stage !== "rejected" && (
        <Notice tone="mid" className="mb-6" icon={<TriangleAlert className="size-4" />} title="Worth checking">{ev.warnings.join(" · ")}</Notice>
      )}

      <Tabs defaultValue="score">
        <TabsList className="mb-6 h-auto! flex-wrap justify-start">
          <TabsTrigger value="score">Score breakdown</TabsTrigger>
          <TabsTrigger value="supply">Supply and profit</TabsTrigger>
          <TabsTrigger value="market">Market and demand</TabsTrigger>
          <TabsTrigger value="copy">Audience and SEO</TabsTrigger>
          <TabsTrigger value="media">Media studio</TabsTrigger>
        </TabsList>

        {/* ------------------------------------------------ SCORE */}
        <TabsContent value="score">
          {!s ? <EmptyState icon={<X className="size-5" />} title="Not scored" body="Rejected products skip scoring. The failing rules are listed above" /> : (
            <div className="grid gap-6 xl:grid-cols-[380px_1fr]">
              <Section title="Score shape" description="Competition is shown as openness (100 minus saturation), so bigger is always better" className="h-fit">
                <ScoreRadar data={KEYS.map((k) => ({ key: k, label: SCORE_META[k].short, value: s[k].score }))} />
                <div className="mt-4 grid grid-cols-2 gap-3"><Stat label="Confidence" value={`${Math.round(ev.confidence * 100)}%`} sub="Modelled inputs" /><Stat label="Saturation" value={ev.competitionIntensity} sub="0 open, 100 crowded" /></div>
              </Section>
              <div className="grid h-fit gap-4 sm:grid-cols-2">
                {KEYS.map((k) => (
                  <section key={k} className="surface p-5">
                    <div className="mb-3 flex items-start justify-between gap-3">
                      <div>
                        <h3 className="text-[15px] font-medium">{SCORE_META[k].label}</h3>
                        <p className="tabular mt-0.5 font-mono text-[12px] text-muted-foreground">Weight {Math.round((settings.weights[k] / weightTotal) * 100)}%</p>
                      </div>
                      <span className="tabular font-mono text-[22px] leading-none">{Math.round(s[k].score)}</span>
                    </div>
                    <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-raised"><div className="h-full rounded-full transition-[width] duration-500 ease-stock" style={{ width: `${s[k].score}%`, background: scoreColor(s[k].score) }} /></div>
                    <Drivers drivers={s[k].drivers} />
                  </section>
                ))}
              </div>
            </div>
          )}
        </TabsContent>

        {/* ------------------------------------------------ SUPPLY */}
        <TabsContent value="supply">
          <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
            <div className="min-w-0 space-y-6">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label="Supplier cost" value={usd(p.cost)} sub={p.discountPct ? `Was ${usd(p.previousPrice)}, down ${p.discountPct}%` : "Per unit"} />
                <Stat label="Shipping" value={usd(p.shippingCost)} sub={`${p.shippingDaysMin}–${p.shippingDaysMax} days`} />
                <Stat label="Inventory" value={compact(p.inventory)} sub={`${p.warehouse} warehouse`} />
                <Stat label="Weight" value={`${Math.round(p.weightKg * 1000)} g`} sub={`${p.dimensionsCm.join(" × ")} cm`} />
              </div>
              {pf && (
                <Section title="Where each sale goes" description={<>At an expected price of <span className="tabular font-mono text-foreground">{usd(pf.expectedPrice)}</span>. Break-even ROAS <span className="tabular font-mono text-foreground">{pf.breakEvenRoas.toFixed(2)}×</span></>}>
                  <ProfitWaterfall price={pf.expectedPrice} parts={[["Product", pf.cost], ["Shipping", pf.shipping], ["Advertising", pf.ads], ["Payment fees", pf.fees], ["Refund reserve", pf.refunds]]} profit={pf.unitProfit} />
                </Section>
              )}
              <section className="surface overflow-x-auto">
                <Table>
                  <TableHeader><TableRow><TableHead>Variant</TableHead><TableHead>SKU</TableHead><TableHead className="text-right">Stock</TableHead><TableHead className="text-right">Cost</TableHead></TableRow></TableHeader>
                  <TableBody>{p.variants.map((v) => <TableRow key={v.sku}><TableCell>{v.label}</TableCell><TableCell className="font-mono text-[12px] text-muted-foreground">{v.sku}</TableCell><TableCell className="tabular text-right font-mono text-[13px]">{v.stock.toLocaleString()}</TableCell><TableCell className="tabular text-right font-mono text-[13px]">{usd(v.cost)}</TableCell></TableRow>)}</TableBody>
                </Table>
              </section>
            </div>
            <Section title="Hard-filter checklist" description="Every product passes through these before it is scored" className="h-fit">
              <ul className="divide-y">{ev.rules.map((r) => <CheckRow key={r.id} passed={r.passed} label={r.label} detail={r.detail} />)}</ul>
            </Section>
          </div>
        </TabsContent>

        {/* ------------------------------------------------ MARKET */}
        <TabsContent value="market">
          <div className="space-y-6">
            <section className="surface overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Channel</TableHead><TableHead className="text-right">Price</TableHead><TableHead className="text-right">Rating</TableHead><TableHead className="text-right">Reviews</TableHead><TableHead className="text-right">Sellers</TableHead><TableHead className="text-right">Orders a day</TableHead><TableHead className="text-right">Monthly</TableHead><TableHead>Badge</TableHead></TableRow></TableHeader>
                <TableBody>{channels.map(([n, c]) => (
                  <TableRow key={n}>
                    <TableCell className="font-medium">{n}</TableCell>
                    <TableCell className="tabular text-right font-mono text-[13px]">{c.available ? usd(c.price) : "—"}</TableCell>
                    <TableCell className="tabular text-right font-mono text-[13px]">{c.available ? `${c.rating}★` : "—"}</TableCell>
                    <TableCell className="tabular text-right font-mono text-[13px]">{compact(c.reviews)}</TableCell>
                    <TableCell className="tabular text-right font-mono text-[13px]">{c.sellers}</TableCell>
                    <TableCell className="tabular text-right font-mono text-[13px]">{compact(c.estDailyOrders)}</TableCell>
                    <TableCell className="tabular text-right font-mono text-[13px]">{compact(c.monthlySales)}</TableCell>
                    <TableCell>{c.bestseller ? <span className="inline-flex h-6 items-center gap-1.5 rounded-[6px] bg-raised px-2 text-[12px]"><span aria-hidden className="size-1.5 rounded-full bg-[var(--score-mid)]" />Bestseller</span> : <span className="text-muted-foreground">—</span>}</TableCell>
                  </TableRow>
                ))}</TableBody>
              </Table>
            </section>
            <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
              <Section title="Search interest, last 5 years" action={<span className="tabular font-mono text-[13px] text-muted-foreground">{compact(p.demand.monthlySearchVolume)} a month</span>}>
                <Sparkline data={p.demand.history5y} width={600} height={160} className="h-40 w-full" />
                <div className="mt-2 flex justify-between font-mono text-[12px] text-muted-foreground"><span>5 years ago</span><span>Now</span></div>
                <div className="mt-6 space-y-2">
                  {(Object.entries(p.demand.regional) as [string, number][]).map(([r, v]) => (
                    <div key={r} className="grid grid-cols-[32px_1fr_40px] items-center gap-3 text-[13px]">
                      <span className="font-mono text-muted-foreground">{r}</span>
                      <div className="h-1.5 overflow-hidden rounded-full bg-raised"><div className="h-full rounded-full bg-[var(--kraft)]" style={{ width: `${Math.min(100, v * 100 * 1.4)}%` }} /></div>
                      <span className="tabular text-right font-mono">{Math.round(v * 100)}%</span>
                    </div>
                  ))}
                </div>
              </Section>
              <Section title="Competitor ads" description={`Meta ${p.ads.channels.metaAds} · TikTok ${p.ads.channels.tiktokAds} · Google Shopping ${p.ads.channels.googleShopping} · Pinterest ${p.ads.channels.pinterest}`}>
                <div className="grid grid-cols-2 gap-3"><Stat label="Active ads" value={compact(p.ads.activeAds)} /><Stat label="Oldest ad" value={`${p.ads.oldestAdDays} d`} /><Stat label="Video views" value={compact(p.ads.videoViews)} /><Stat label="Estimated CTR" value={`${(p.ads.ctrEstimate * 100).toFixed(2)}%`} /><Stat label="Likes" value={compact(p.ads.likes)} /><Stat label="Shares" value={compact(p.ads.shares)} /></div>
              </Section>
            </div>
            <p className="text-[13px] text-muted-foreground">These figures are modelled for the demo dataset. In production they come from marketplace and ad-library connectors, each labelled measured or estimated</p>
          </div>
        </TabsContent>

        {/* ------------------------------------------------ COPY */}
        <TabsContent value="copy">
          <div className="mb-5 flex flex-wrap items-center gap-3 text-[13px]">
            <span className="inline-flex h-7 items-center gap-1.5 rounded-[8px] bg-raised px-2.5">
              <span aria-hidden className={cn("size-1.5 rounded-full", enr.source === "claude" ? "bg-primary" : "bg-[var(--steel)]")} />
              {enr.source === "claude" ? `Written by Claude · ${enr.model}` : stored ? "Template output" : "Template preview"}
            </span>
            {!stored && <span className="text-muted-foreground">Demo products use the built-in template engine. Claude writes drafts only for products from your own suppliers</span>}
          </div>
          <div className="grid gap-6 xl:grid-cols-2">
            <Section title="Customer persona">
              <p className="text-[15px] leading-6">{enr.persona.summary}</p>
              <div className="mt-5"><KeyValues items={[["Gender", enr.persona.gender], ["Age", enr.persona.ageRange], ["Income", enr.persona.incomeRange], ["Markets", enr.persona.countries.join(", ")], ["Motivation", enr.persona.buyingMotivation]]} /></div>
              <div className="mt-5 space-y-4">
                {([["Interests", enr.persona.interests], ["Pain points", enr.persona.painPoints], ["Emotional triggers", enr.persona.emotionalTriggers], ["Ad angles", enr.persona.adAngles]] as const).map(([k, v]) => (
                  <div key={k}><p className="mb-2 text-[13px] text-muted-foreground">{k}</p><div className="flex flex-wrap gap-1.5">{v.map((x) => <Chip key={x}>{x}</Chip>)}</div></div>
                ))}
              </div>
              {enr.hook && (
                <div className="mt-5 rounded-[12px] border p-4 text-[14px]">
                  <p className="flex items-baseline justify-between gap-3 font-medium">Hook <span className="tabular font-mono text-[13px] text-muted-foreground">{enr.hook.score} of 100</span></p>
                  <p className="mt-1 text-[13px] leading-5 text-muted-foreground">{enr.hook.rationale}</p>
                  <p className="mt-3 text-[13px] leading-5"><span className="font-medium">First 3 seconds</span> <span className="text-muted-foreground">{enr.hook.firstThreeSeconds}</span></p>
                </div>
              )}
            </Section>
            <div className="space-y-3">
              <CopyField label="Product title" value={enr.seo.productTitle} count />
              <CopyField label="SEO title" value={enr.seo.seoTitle} count />
              <CopyField label="Meta title" value={enr.seo.metaTitle} count />
              <CopyField label="Meta description" value={enr.seo.metaDescription} count />
              <CopyField label="Slug and canonical" value={`${enr.seo.slug}\n${enr.seo.canonicalUrl}`} mono multiline />
              <CopyField label="Short description" value={enr.seo.shortDescription} />
            </div>
            <Section title="Product description" className="xl:col-span-2" action={<Button size="sm" variant="outline" onClick={() => copyText(enr.seo.description, "Description copied")}><Copy /> Copy Markdown</Button>}>
              <Pre>{enr.seo.description}</Pre>
            </Section>
            <Section title="Features and benefits">
              <ul className="list-disc space-y-1.5 pl-5 text-[14px] leading-[22px]">{enr.seo.features.map((f) => <li key={f}>{f}</li>)}</ul>
              <ul className="mt-4 list-disc space-y-1.5 pl-5 text-[14px] leading-[22px] text-muted-foreground">{enr.seo.benefits.map((f) => <li key={f}>{f}</li>)}</ul>
              <h3 className="mt-6 text-[15px] font-medium">FAQ</h3>
              <dl className="mt-3 space-y-3">{enr.seo.faq.map((f) => <div key={f.q}><dt className="text-[14px] font-medium">{f.q}</dt><dd className="mt-0.5 text-[14px] leading-[22px] text-muted-foreground">{f.a}</dd></div>)}</dl>
            </Section>
            <Section title="Keywords, tags and merchandising">
              <div className="space-y-4">
                {([["Long-tail", enr.seo.keywords.longTail], ["Questions", enr.seo.keywords.question], ["Voice search", enr.seo.keywords.voice], ["Tags", enr.seo.tags], ["Collections", enr.seo.collections], ["Related", enr.seo.related], ["Cross-sell", enr.seo.crossSell], ["Upsell", enr.seo.upsell], ["Image alt text", enr.seo.imageAlts]] as const).map(([k, v]) => v.length ? <div key={k}><p className="mb-2 text-[13px] text-muted-foreground">{k}</p><div className="flex flex-wrap gap-1.5">{v.map((x) => <Chip key={x} outline>{x}</Chip>)}</div></div> : null)}
              </div>
            </Section>
            <Section title="Schema markup (JSON-LD)" className="xl:col-span-2" description="No aggregateRating is emitted on purpose: publishing ratings you did not collect breaks Google’s structured-data policy" action={<Button size="sm" variant="outline" onClick={() => copyText(jsonLdSnippet(enr.seo.jsonLd), "JSON-LD copied")}><Copy /> Copy snippet</Button>}>
              <Pre mono>{JSON.stringify(enr.seo.jsonLd, null, 2)}</Pre>
            </Section>
          </div>
        </TabsContent>

        <TabsContent value="media"><MediaStudio product={p} enrichment={stored} /></TabsContent>
      </Tabs>
    </>
  );
}
