"use client";

import Link from "next/link";
import { BadgeCheck, Check, Copy, TriangleAlert, X } from "lucide-react";
import { ScoreBar, StageBadge, SupplierBadge } from "@/components/score";
import { MediaStudio } from "@/components/media-studio";
import { ClaudeCopy } from "@/components/pipeline/claude-copy";
import { ScaleArt } from "@/components/art/scenes";
import { SkuTag } from "@/components/sku-tag";
import { BackLink, CheckRow, CopyField, Drivers, Gallery, Notice, Pre, ProfitWaterfall, Section, Stat, copyText } from "@/components/product/parts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SCORE_META } from "@/lib/scoring";
import { cjCopy, jsonLdSnippet, optionLabels } from "@/lib/pipeline/copy";
import { cjPricing, cjProfit, deliveryText, exportBlockers, sellingPrice } from "@/lib/pipeline/evaluate";
import { shipsFrom, scoreOf, useStore, type CjRow } from "@/lib/store";
import { supplierName } from "@/lib/suppliers/registry";
import { usd } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ScoreKey } from "@/lib/types";

const KEYS = Object.keys(SCORE_META) as ScoreKey[];

const money = (n: number | null, currency: string) => (n === null ? "unknown" : currency === "USD" ? usd(n) : `${n.toFixed(2)} ${currency}`);

/**
 * A product from one of the workspace's own suppliers. It shows what the supplier sent, what we could check and what the user typed.
 * There is deliberately no market, ad, demand, review or persona section: none of that exists for these products.
 */
export function CjProductView({ row }: { row: CjRow }) {
  const settings = useStore((s) => s.settings);
  const toggleApproved = useStore((s) => s.toggleApproved);
  const p = row.product;
  const ev = row.eval;
  const sup = supplierName(p.provider);
  const rejected = ev.stage === "rejected";
  const pricing = cjPricing(settings);
  const listing = cjCopy(p, settings);
  const labels = optionLabels(p);
  const blockers = exportBlockers(p, settings);
  const price = sellingPrice(p.cost, settings);
  const pf = cjProfit(p.cost, settings);
  const priceRange = p.cost === null ? "unknown" : p.costMax !== null && p.costMax !== p.cost ? `${money(p.cost, p.currency)} – ${money(p.costMax, p.currency)}` : money(p.cost, p.currency);
  const loaded = new Date(p.detailsAt);
  const where = shipsFrom(p);

  return (
    <>
      <BackLink />

      <header className="surface mb-6 grid gap-6 p-5 sm:p-6 md:grid-cols-[176px_minmax(0,1fr)] xl:grid-cols-[200px_minmax(0,1fr)_260px]">
        <Gallery id={p.id} category={p.category} images={p.images} alt={p.title} />
        <div className="flex min-w-0 flex-col">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <StageBadge stage={ev.stage} />
            <SupplierBadge productId={p.id} />
            {p.sku && <SkuTag title="Supplier SKU">{p.sku}</SkuTag>}
          </div>
          <h1 className="break-words font-display text-[28px] leading-[1.15] sm:text-[32px]">{p.title}</h1>
          <p className="mt-2 break-words text-[14px] text-muted-foreground">{p.category}{p.subcategory && ` · ${p.subcategory}`}{p.supplier && ` · ${p.supplier}`}</p>
          <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-3 text-[14px] sm:grid-cols-3">
            <div><dt className="text-[13px] text-muted-foreground">{sup} price</dt><dd className="tabular mt-0.5 font-mono">{priceRange}</dd></div>
            <div><dt className="text-[13px] text-muted-foreground">Stock</dt><dd className="mt-0.5">{where === "unknown" ? "Location unknown" : `In ${where}`}</dd></div>
            <div><dt className="text-[13px] text-muted-foreground">{sup} delivery cycle</dt><dd className="tabular mt-0.5 font-mono">{deliveryText(p)}</dd></div>
          </dl>
          <p className="mt-4 text-[13px] text-muted-foreground">
            From your {sup} catalog, details loaded {Number.isNaN(loaded.getTime()) ? "at an unknown time" : loaded.toLocaleString()} ·{" "}
            <Link href={`/app/catalog/${encodeURIComponent(p.id)}`} className="font-medium text-foreground underline underline-offset-4">Reload or remove in Catalog</Link>
          </p>
          <div className="mt-auto flex flex-wrap gap-2 pt-6">
            <Button onClick={() => toggleApproved(p.id)} disabled={rejected && !row.approved} variant={row.approved ? "secondary" : "default"}>{row.approved ? <><BadgeCheck /> Approved for listing</> : <><Check /> Approve for listing</>}</Button>
          </div>
        </div>
        <div className="flex flex-col items-center justify-center rounded-[12px] bg-raised px-4 pb-4 pt-2 md:col-span-2 md:flex-row md:gap-6 xl:col-span-1 xl:flex-col xl:gap-0">
          <div className="w-40 md:w-36 xl:w-44"><ScaleArt value={null} title="Not scored: the scale is at rest" /></div>
          <div className="max-w-[220px] text-center">
            <p className="tabular font-mono text-[32px] leading-none text-muted-foreground">—</p>
            <p className="mt-1.5 text-[13px] leading-5 text-muted-foreground">Not scored. Without market or demand data there is nothing to weigh</p>
          </div>
        </div>
      </header>

      {rejected && (
        <Notice tone="low" role="alert" className="mb-6" icon={<X className="size-4" />} title="Rejected">
          <ul className="space-y-1">{ev.rules.filter((r) => !r.passed).map((r) => <li key={r.id}><span className="font-medium">{r.label}</span> <span className="text-muted-foreground">{r.detail}</span></li>)}</ul>
          <p className="mt-3 text-[13px] text-muted-foreground">Rejected products are left out of exports. Rules can be changed in the <Link href="/app/scoring" className="font-medium text-foreground underline underline-offset-4">Scoring lab</Link></p>
        </Notice>
      )}
      {!rejected && (
        <Notice tone="mid" className="mb-6" icon={<TriangleAlert className="size-4" />} title="Needs your review">
          <p className="text-muted-foreground">There is no market, advertising or demand data for this product, so it has no overall score and is never shortlisted automatically.</p>
          {ev.warnings.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-5">{ev.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          {pricing.shippingCost === null && <p className="mt-2">Set your shipping cost in the <Link href="/app/scoring#cj-pricing" className="font-medium underline underline-offset-4">Scoring lab</Link> to get a selling price. Until then it cannot be exported.</p>}
        </Notice>
      )}

      <Tabs defaultValue="checks">
        <TabsList className="mb-6 h-auto! flex-wrap justify-start">
          <TabsTrigger value="checks">Checks and scores</TabsTrigger>
          <TabsTrigger value="supply">Supply and profit</TabsTrigger>
          <TabsTrigger value="copy">Listing copy</TabsTrigger>
          <TabsTrigger value="media">Media studio</TabsTrigger>
        </TabsList>

        <TabsContent value="checks">
          <div className="grid gap-6 xl:grid-cols-[380px_1fr]">
            <Section title="Checks" description="Word lists catch obvious restricted goods and brand names only. They are not legal advice" className="h-fit">
              <ul className="divide-y">{ev.rules.map((r) => <CheckRow key={r.id} passed={r.passed} unknown={r.severity === "warn"} label={r.label} detail={r.detail} />)}</ul>
            </Section>
            <div className="grid h-fit gap-4 sm:grid-cols-2">
              {KEYS.map((k) => {
                const score = scoreOf(row, k);
                const result = k === "hook" || k === "logistics" ? ev.scores?.[k] : null;
                return (
                  <section key={k} className={cn("surface p-5", !result && "bg-transparent shadow-none")}>
                    <div className="mb-3 flex items-start justify-between gap-3">
                      <h3 className="text-[15px] font-medium">{SCORE_META[k].label}</h3>
                      <span className={cn("tabular font-mono text-[22px] leading-none", score == null && "text-muted-foreground")}>{score == null ? "—" : Math.round(score)}</span>
                    </div>
                    {result ? (
                      <>
                        <ScoreBar score={result.score} className="mb-3 bg-raised" />
                        <p className="mb-3 text-[12px] text-muted-foreground">{k === "hook" ? "From words in the product name only" : `From ${sup}’s delivery cycle and stock countries only`}</p>
                        <Drivers drivers={result.drivers} limit={8} />
                      </>
                    ) : <p className="text-[13px] leading-5 text-muted-foreground">{rejected && (k === "hook" || k === "logistics") ? "Rejected products are not scored." : "Not measured: there is no data for this."}</p>}
                  </section>
                );
              })}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="supply">
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label={`${sup} price`} value={priceRange} sub="Per unit, before shipping" />
              <Stat label="Your shipping" value={pricing.shippingCost === null ? "Not set" : usd(pricing.shippingCost)} sub="Your input, per order" />
              <Stat label="Inventory" value={p.inventory === null ? "Unknown" : p.inventory.toLocaleString()} sub={Object.entries(p.stockByCountry).map(([c, n]) => `${c} ${n === null ? "unknown" : n.toLocaleString()}`).join(" · ") || "No warehouse data"} />
              <Stat label="Weight" value={p.weightKg === null ? "Unknown" : `${Math.round(p.weightKg * 1000)} g`} sub={p.dimensionsCm ? `${p.dimensionsCm.join(" × ")} cm` : "Size unknown"} />
            </div>
            {pf ? (
              <Section
                title="Per sale, from your inputs"
                description={<>Selling price {usd(pf.expectedPrice)} = ({sup} price {usd(pf.cost)} + your shipping {usd(pf.shipping)}) × {pricing.priceMultiplier}. Advertising, fees and refunds use the percentages in the Scoring lab; they are assumptions, not measurements.{p.costMax !== null && p.costMax !== p.cost && " Figures are for the cheapest option."}</>}
              >
                <ProfitWaterfall price={pf.expectedPrice} parts={[["Product", pf.cost], ["Shipping", pf.shipping], ["Advertising", pf.ads], ["Payment fees", pf.fees], ["Refund reserve", pf.refunds]]} profit={pf.unitProfit} />
              </Section>
            ) : (
              <Notice tone="neutral">
                <span className="text-muted-foreground">
                  {rejected ? "No profit figures for rejected products." : p.cost === null ? `${sup} gave no price, so there is nothing to calculate.` : <>No selling price or profit yet. <Link href="/app/scoring#cj-pricing" className="font-medium text-foreground underline underline-offset-4">Set your shipping cost</Link> first.</>}
                </span>
              </Notice>
            )}
            <section className="surface overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Option</TableHead><TableHead>SKU</TableHead><TableHead className="text-right">Stock</TableHead><TableHead className="text-right">Weight</TableHead><TableHead className="text-right">{sup} price</TableHead><TableHead className="text-right">Your price</TableHead></TableRow></TableHeader>
                <TableBody>
                  {p.variants.map((v, i) => {
                    const yours = sellingPrice(v.cost, settings);
                    return (
                      <TableRow key={v.vid}>
                        <TableCell>{labels[i]}</TableCell><TableCell className="font-mono text-[12px] text-muted-foreground">{v.sku}</TableCell>
                        <TableCell className={cn("tabular text-right font-mono text-[13px]", v.stock === null && "text-muted-foreground")}>{v.stock === null ? "unknown" : v.stock.toLocaleString()}</TableCell>
                        <TableCell className={cn("tabular text-right font-mono text-[13px]", v.weightKg === null && "text-muted-foreground")}>{v.weightKg === null ? "unknown" : `${Math.round(v.weightKg * 1000)} g`}</TableCell>
                        <TableCell className="tabular text-right font-mono text-[13px]">{money(v.cost, p.currency)}</TableCell>
                        <TableCell className="tabular text-right font-mono text-[13px]">{yours === null || p.currency !== "USD" ? "—" : usd(yours)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {p.variants.length === 0 && <p className="p-5 text-[14px] text-muted-foreground">{sup} sent no options for this product, so it cannot be exported.</p>}
            </section>
          </div>
        </TabsContent>

        <TabsContent value="copy">
          <ClaudeCopy provider={p.provider} pid={p.pid} />
          <div className="mb-5">
            <h2 className="text-[17px] font-medium">Factual copy</h2>
            <p className="mt-1 max-w-3xl text-[14px] leading-[22px] text-muted-foreground">Used in exports unless you approve a Claude draft. Built from the name, options, weight and size only. It makes no claim about shipping, returns, safety or what is in the box: add those yourself once you have checked them.</p>
          </div>
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <div className="space-y-3">
              <CopyField label="Product title" value={listing.title} count />
              <CopyField label="Meta title" value={listing.metaTitle} count />
              <CopyField label="Meta description" value={listing.metaDescription} count />
              <CopyField label="Slug" value={listing.slug} mono />
              <CopyField label="Tags" value={listing.tags.join(", ")} />
              <CopyField label="Selling price" value={price === null || p.currency !== "USD" ? "" : usd(price)} mono />
            </div>
            <div className="space-y-6">
              <Section title="Product description" action={<Button size="sm" variant="outline" onClick={() => copyText(listing.description, "Description copied")}><Copy /> Copy Markdown</Button>}>
                <Pre>{listing.description}</Pre>
              </Section>
              <Section title="Schema markup (JSON-LD)" action={<Button size="sm" variant="outline" onClick={() => copyText(jsonLdSnippet(listing.jsonLd), "JSON-LD copied")}><Copy /> Copy snippet</Button>}>
                <Pre mono>{JSON.stringify(listing.jsonLd, null, 2)}</Pre>
              </Section>
            </div>
            <Section title="Supplier’s description, for your reference" description="Written by the supplier and not checked. It is not copied into your listing or exports" className="xl:col-span-2">
              <Pre>{p.description || `${sup} sent no description.`}</Pre>
            </Section>
          </div>
          {blockers.length > 0 && (
            <Notice tone="low" className="mt-6" title="Not ready to export">
              <ul className="list-disc pl-5 text-muted-foreground">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
              <Link href="/app/exports" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "mt-4")}>Go to Exports</Link>
            </Notice>
          )}
        </TabsContent>

        <TabsContent value="media"><MediaStudio product={p} /></TabsContent>
      </Tabs>
    </>
  );
}
