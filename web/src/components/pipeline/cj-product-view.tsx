"use client";

import Link from "next/link";
import { toast } from "sonner";
import { ArrowLeft, BadgeCheck, Check, Copy, HelpCircle, X } from "lucide-react";
import { ProductArt } from "@/components/product-art";
import { CjBadge, ScoreBar, ScorePill, ScoreRing, StageBadge } from "@/components/score";
import { MediaStudio } from "@/components/media-studio";
import { ClaudeCopy } from "@/components/pipeline/claude-copy";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SCORE_META } from "@/lib/scoring";
import { cjCopy, jsonLdSnippet, optionLabels } from "@/lib/pipeline/copy";
import { cjPricing, cjProfit, deliveryText, exportBlockers, sellingPrice } from "@/lib/pipeline/evaluate";
import { shipsFrom, scoreOf, useStore, type CjRow } from "@/lib/store";
import { usd } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ScoreKey } from "@/lib/types";

const KEYS = Object.keys(SCORE_META) as ScoreKey[];

const money = (n: number | null, currency: string) => (n === null ? "unknown" : currency === "USD" ? usd(n) : `${n.toFixed(2)} ${currency}`);

function copy(text: string, label: string) {
  navigator.clipboard.writeText(text).then(() => toast.success(label), () => toast.error("Clipboard unavailable"));
}

function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub?: string }) {
  return <div className="rounded-lg border p-3"><p className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</p><p className="tabular mt-1 text-lg font-semibold">{value}</p>{sub && <p className="text-xs text-muted-foreground">{sub}</p>}</div>;
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="mb-1 flex items-center justify-between"><span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{label}</span><button type="button" aria-label={`Copy ${label}`} onClick={() => copy(value, `${label} copied`)}><Copy className="size-3.5 text-muted-foreground hover:text-foreground" /></button></div>
      <p className="break-words text-sm">{value || "—"}</p>
    </div>
  );
}

/**
 * A product from the user's own CJ catalog. It shows what CJ sent, what we could check and what the user typed.
 * There is deliberately no market, ad, demand, review or persona section: none of that exists for these products.
 */
export function CjProductView({ row }: { row: CjRow }) {
  const settings = useStore((s) => s.settings);
  const toggleApproved = useStore((s) => s.toggleApproved);
  const p = row.product;
  const ev = row.eval;
  const rejected = ev.stage === "rejected";
  const pricing = cjPricing(settings);
  const listing = cjCopy(p, settings);
  const labels = optionLabels(p);
  const blockers = exportBlockers(p, settings);
  const price = sellingPrice(p.cost, settings);
  const pf = cjProfit(p.cost, settings);
  const priceRange = p.cost === null ? "unknown" : p.costMax !== null && p.costMax !== p.cost ? `${money(p.cost, p.currency)} – ${money(p.costMax, p.currency)}` : money(p.cost, p.currency);
  const loaded = new Date(p.detailsAt);

  return (
    <>
      <Link href="/app/products" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Products</Link>

      <header className="surface mb-4 flex flex-col gap-5 p-5 sm:flex-row sm:items-center">
        <ProductArt id={p.id} category={p.category} className="size-24 shrink-0 sm:size-28" />
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex flex-wrap items-center gap-2"><StageBadge stage={ev.stage} /><CjBadge /><span className="break-all text-xs text-muted-foreground">{p.category}{p.subcategory && ` · ${p.subcategory}`}{p.sku && ` · ${p.sku}`}</span></div>
          <h1 className="break-words font-display text-3xl leading-tight">{p.title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">CJ price {priceRange} · {shipsFrom(p) === "unknown" ? "stock location unknown" : `stock in ${shipsFrom(p)}`} · CJ delivery cycle {deliveryText(p)}{p.supplier && ` · ${p.supplier}`}</p>
          <p className="mt-1 text-xs text-muted-foreground">From your CJ catalog, details loaded {Number.isNaN(loaded.getTime()) ? "at an unknown time" : loaded.toLocaleString()} · <Link href={`/app/catalog/${encodeURIComponent(p.id)}`} className="text-primary underline">Reload or remove in Catalog</Link></p>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-center"><ScoreRing score={null} size={84} stroke={7} label="Overall score" /><p className="mt-1 text-[11px] text-muted-foreground">Not scored</p></div>
          <Button onClick={() => toggleApproved(p.id)} disabled={rejected && !row.approved} variant={row.approved ? "secondary" : "default"}>{row.approved ? <><BadgeCheck /> Approved</> : <><Check /> Approve for listing</>}</Button>
        </div>
      </header>

      {rejected && (
        <div className="mb-4 rounded-xl border border-[var(--score-low)]/30 bg-[var(--score-low)]/8 p-4">
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-[var(--score-low)]"><X className="size-4" /> Rejected</p>
          <ul className="space-y-1 text-sm">{ev.rules.filter((r) => !r.passed).map((r) => <li key={r.id}><strong>{r.label}</strong> — <span className="text-muted-foreground">{r.detail}</span></li>)}</ul>
          <p className="mt-3 text-xs text-muted-foreground">Rejected products are left out of exports. Rules can be changed in the <Link href="/app/scoring" className="text-primary underline">Scoring lab</Link>.</p>
        </div>
      )}
      {!rejected && (
        <div className="mb-4 rounded-xl border border-[var(--score-mid)]/30 bg-[var(--score-mid)]/8 p-4 text-sm">
          <p className="font-semibold">Needs your review</p>
          <p className="text-muted-foreground">There is no market, advertising or demand data for this product, so it has no overall score and is never shortlisted automatically.</p>
          {ev.warnings.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-5">{ev.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
          {pricing.shippingCost === null && <p className="mt-2">Set your shipping cost in the <Link href="/app/scoring#cj-pricing" className="font-medium text-primary underline">Scoring lab</Link> to get a selling price. Until then it cannot be exported.</p>}
        </div>
      )}

      <Tabs defaultValue="checks">
        <TabsList className="mb-4 h-auto! flex-wrap justify-start">
          <TabsTrigger value="checks">Checks & scores</TabsTrigger>
          <TabsTrigger value="supply">Supply & profit</TabsTrigger>
          <TabsTrigger value="copy">Listing copy</TabsTrigger>
          <TabsTrigger value="media">Media studio</TabsTrigger>
        </TabsList>

        <TabsContent value="checks">
          <div className="grid gap-6 xl:grid-cols-[380px_1fr]">
            <section className="surface h-fit p-5">
              <h2 className="mb-3 text-sm font-semibold">Checks</h2>
              <ul className="space-y-2.5">
                {ev.rules.map((r) => (
                  <li key={r.id} className="flex items-start gap-2.5 text-sm">
                    {!r.passed ? <X aria-label="Failed" className="mt-0.5 size-4 shrink-0 text-[var(--score-low)]" /> : r.severity === "warn" ? <HelpCircle aria-label="Unknown" className="mt-0.5 size-4 shrink-0 text-[var(--score-mid)]" /> : <Check aria-label="Passed" className="mt-0.5 size-4 shrink-0 text-[var(--score-great)]" />}
                    <span className="min-w-0"><span className="font-medium">{r.label}</span><span className="block break-words text-xs text-muted-foreground">{r.detail}</span></span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs text-muted-foreground">Word lists catch obvious restricted goods and brand names only. They are not legal advice.</p>
            </section>
            <section className="grid h-fit gap-4 sm:grid-cols-2">
              {KEYS.map((k) => {
                const score = scoreOf(row, k);
                const result = k === "hook" || k === "logistics" ? ev.scores?.[k] : null;
                return (
                  <div key={k} className="surface p-4">
                    <div className="mb-2 flex items-center justify-between gap-3"><h3 className="text-sm font-semibold">{SCORE_META[k].label}</h3><ScorePill score={score} className="text-base" /></div>
                    {result ? (
                      <>
                        <ScoreBar score={result.score} className="mb-3" />
                        <p className="mb-2 text-[11px] text-muted-foreground">{k === "hook" ? "From words in the product name only." : "From CJ’s delivery cycle and stock countries only."}</p>
                        <ul className="space-y-1.5">
                          {result.drivers.map((d) => (
                            <li key={d.label} className="flex items-start gap-2 text-xs"><span className={cn("mt-1 size-1.5 shrink-0 rounded-full", d.tone === "good" ? "bg-[var(--score-great)]" : d.tone === "bad" ? "bg-[var(--score-low)]" : "bg-muted-foreground/50")} /><span><span className="font-medium">{d.label}</span> <span className="text-muted-foreground">— {d.detail}</span></span></li>
                          ))}
                        </ul>
                      </>
                    ) : <p className="text-xs text-muted-foreground">{rejected && (k === "hook" || k === "logistics") ? "Rejected products are not scored." : "Not measured: there is no data for this."}</p>}
                  </div>
                );
              })}
            </section>
          </div>
        </TabsContent>

        <TabsContent value="supply">
          <div className="space-y-6">
            <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="CJ price" value={priceRange} sub="per unit, before shipping" />
              <Stat label="Your shipping" value={pricing.shippingCost === null ? "not set" : usd(pricing.shippingCost)} sub="your input, per order" />
              <Stat label="Inventory" value={p.inventory === null ? "unknown" : p.inventory.toLocaleString()} sub={Object.entries(p.stockByCountry).map(([c, n]) => `${c} ${n === null ? "unknown" : n.toLocaleString()}`).join(" · ") || "no warehouse data"} />
              <Stat label="Weight" value={p.weightKg === null ? "unknown" : `${Math.round(p.weightKg * 1000)} g`} sub={p.dimensionsCm ? `${p.dimensionsCm.join(" × ")} cm` : "size unknown"} />
            </section>
            {pf ? (
              <section className="surface p-5">
                <h2 className="mb-1 text-sm font-semibold">Per sale, from your inputs</h2>
                <p className="mb-3 text-xs text-muted-foreground">Selling price {usd(pf.expectedPrice)} = (CJ price {usd(pf.cost)} + your shipping {usd(pf.shipping)}) × {pricing.priceMultiplier}. Advertising, fees and refunds use the percentages in the Scoring lab; they are assumptions, not measurements.{p.costMax !== null && p.costMax !== p.cost && " Figures are for the cheapest option."}</p>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
                  {([["Product", pf.cost], ["Shipping", pf.shipping], ["Advertising", pf.ads], ["Payment fees", pf.fees], ["Refund reserve", pf.refunds], ["Unit profit", pf.unitProfit]] as const).map(([l, v]) => <div key={l} className="flex justify-between gap-2 border-b py-1"><dt className="text-muted-foreground">{l}</dt><dd className={cn("tabular font-medium", l === "Unit profit" && (v > 0 ? "text-[var(--score-great)]" : "text-[var(--score-low)]"))}>{usd(v)}</dd></div>)}
                </dl>
              </section>
            ) : (
              <section className="surface p-5 text-sm text-muted-foreground">
                {rejected ? "No profit figures for rejected products." : p.cost === null ? "CJ gave no price, so there is nothing to calculate." : <>No selling price or profit yet. <Link href="/app/scoring#cj-pricing" className="font-medium text-primary underline">Set your shipping cost</Link> first.</>}
              </section>
            )}
            <section className="surface overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead>Option</TableHead><TableHead>SKU</TableHead><TableHead className="text-right">Stock</TableHead><TableHead className="text-right">Weight</TableHead><TableHead className="text-right">CJ price</TableHead><TableHead className="text-right">Your price</TableHead></TableRow></TableHeader>
                <TableBody>
                  {p.variants.map((v, i) => {
                    const yours = sellingPrice(v.cost, settings);
                    return (
                      <TableRow key={v.vid}>
                        <TableCell>{labels[i]}</TableCell><TableCell className="font-mono text-xs">{v.sku}</TableCell>
                        <TableCell className="tabular text-right">{v.stock === null ? "unknown" : v.stock.toLocaleString()}</TableCell>
                        <TableCell className="tabular text-right">{v.weightKg === null ? "unknown" : `${Math.round(v.weightKg * 1000)} g`}</TableCell>
                        <TableCell className="tabular text-right">{money(v.cost, p.currency)}</TableCell>
                        <TableCell className="tabular text-right">{yours === null || p.currency !== "USD" ? "—" : usd(yours)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {p.variants.length === 0 && <p className="p-4 text-sm text-muted-foreground">CJ sent no options for this product, so it cannot be exported.</p>}
            </section>
          </div>
        </TabsContent>

        <TabsContent value="copy">
          <ClaudeCopy provider={p.provider} pid={p.pid} />
          <h2 className="mb-1 text-base font-semibold">Factual copy</h2>
          <p className="mb-4 text-sm text-muted-foreground">Used in exports unless you approve a Claude draft. Built from the name, options, weight and size only. It makes no claim about shipping, returns, safety or what is in the box: add those yourself once you have checked them.</p>
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
            <section className="space-y-3">
              <Field label="Product title" value={listing.title} />
              <Field label="Meta title" value={listing.metaTitle} />
              <Field label="Meta description" value={listing.metaDescription} />
              <Field label="Slug" value={listing.slug} />
              <Field label="Tags" value={listing.tags.join(", ")} />
              <Field label="Selling price" value={price === null || p.currency !== "USD" ? "" : usd(price)} />
            </section>
            <section className="space-y-6">
              <div className="surface p-5">
                <div className="mb-2 flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">Product description</h2><Button size="sm" variant="outline" onClick={() => copy(listing.description, "Description copied")}><Copy /> Copy Markdown</Button></div>
                <pre className="scrollbar-thin max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-4 text-sm leading-relaxed">{listing.description}</pre>
              </div>
              <div className="surface p-5">
                <div className="mb-2 flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">Schema markup (JSON-LD)</h2><Button size="sm" variant="outline" onClick={() => copy(jsonLdSnippet(listing.jsonLd), "JSON-LD copied")}><Copy /> Copy snippet</Button></div>
                <pre className="scrollbar-thin max-h-72 overflow-auto rounded-lg bg-muted/50 p-4 font-mono text-xs">{JSON.stringify(listing.jsonLd, null, 2)}</pre>
              </div>
            </section>
            <section className="surface p-5 xl:col-span-2">
              <h2 className="mb-1 text-sm font-semibold">Supplier’s description (for your reference)</h2>
              <p className="mb-2 text-xs text-muted-foreground">Written by the supplier and not checked. It is not copied into your listing or exports.</p>
              <p className="scrollbar-thin max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-4 text-sm leading-relaxed">{p.description || "CJ sent no description."}</p>
            </section>
          </div>
          {blockers.length > 0 && (
            <div className="surface mt-6 p-4 text-sm">
              <p className="font-semibold">Not ready to export</p>
              <ul className="list-disc pl-5 text-muted-foreground">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>
              <Link href="/app/exports" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "mt-3")}>Go to Exports</Link>
            </div>
          )}
        </TabsContent>

        <TabsContent value="media"><MediaStudio product={p} /></TabsContent>
      </Tabs>
    </>
  );
}
