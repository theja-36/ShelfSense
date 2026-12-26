"use client";

import Link from "next/link";
import { useMemo } from "react";
import { RotateCcw } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { ProductArt } from "@/components/product-art";
import { ScaleArt } from "@/components/art/scenes";
import { ScorePill } from "@/components/score";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { SCORE_META, WEIGHT_PRESETS } from "@/lib/scoring";
import { cjPricing } from "@/lib/pipeline/evaluate";
import { useRows, useStore } from "@/lib/store";
import type { ScoreKey } from "@/lib/types";

const KEYS = Object.keys(SCORE_META) as ScoreKey[];

function NumberField({ label, value, onChange, step = 1, suffix, min = 0, max = 1000 }: { label: string; value: number; onChange: (v: number) => void; step?: number; suffix?: string; min?: number; max?: number }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-[13px] font-normal text-muted-foreground">{label}</Label>
      <div className="flex items-center gap-2">
        <Input type="number" inputMode="decimal" value={Number.isFinite(value) ? value : 0} min={min} max={max} step={step} onChange={(e) => onChange(Number(e.target.value))} className="font-mono tabular" />
        {suffix && <span className="whitespace-nowrap text-[12px] text-muted-foreground">{suffix}</span>}
      </div>
    </div>
  );
}

/** Commits on blur / Enter, so "2." can be typed; empty means "not set". */
function CommitField({ label, value, onCommit, suffix, hint }: { label: string; value: number | null; onCommit: (v: number | null) => void; suffix: string; hint: string }) {
  const commit = (el: HTMLInputElement) => {
    const raw = el.value.trim().replace(",", ".");
    const n = raw === "" ? null : Number(raw);
    if (n !== null && !Number.isFinite(n)) { el.value = value === null ? "" : String(value); return; }
    if (n !== value) onCommit(n);
  };
  return (
    <div className="space-y-1.5">
      <Label className="text-[13px] font-normal text-muted-foreground">{label}</Label>
      <div className="flex items-center gap-2">
        <Input key={String(value)} defaultValue={value ?? ""} inputMode="decimal" autoComplete="off" aria-label={label} placeholder="Not set" onBlur={(e) => commit(e.currentTarget)} onKeyDown={(e) => { if (e.key === "Enter") commit(e.currentTarget); }} className="font-mono tabular" />
        <span className="whitespace-nowrap text-[12px] text-muted-foreground">{suffix}</span>
      </div>
      <p className="text-[12px] text-muted-foreground">{hint}</p>
    </div>
  );
}

export default function ScoringLab() {
  const { settings, patchWeights, patchRules, patchProfit, setSettings, resetSettings } = useStore();
  const rows = useRows();
  const pricing = cjPricing(settings);
  const total = KEYS.reduce((a, k) => a + settings.weights[k], 0) || 1;
  const ranked = useMemo(() => rows.filter((r) => r.eval.overall != null).sort((a, b) => (b.eval.overall ?? 0) - (a.eval.overall ?? 0)), [rows]);
  const top = ranked.slice(0, 8);
  const sl = ranked.filter((r) => r.eval.stage === "shortlisted").length;
  const leader = ranked[0];
  const leaderScore = leader?.eval.overall ?? null;

  return (
    <>
      <PageHeader title="Scoring lab" description="Weights are normalised, so only the ratios matter. The scale and the ranking move as you drag"
        actions={<Button variant="outline" onClick={resetSettings}><RotateCcw /> Reset to spec</Button>} />

      <div className="grid gap-6 xl:grid-cols-[1fr_380px]">
        <div className="space-y-6">
          <section className="surface p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-[16px] font-medium">Weights</h2>
              <div className="flex flex-wrap gap-1.5">
                {WEIGHT_PRESETS.map((p) => (
                  <Button key={p.id} size="sm" variant="outline" title={p.hint} onClick={() => patchWeights(p.weights)}>{p.label}</Button>
                ))}
              </div>
            </div>
            <ul className="space-y-6">
              {KEYS.map((k) => (
                <li key={k}>
                  <div className="mb-2 flex items-baseline justify-between gap-3">
                    <div><span className="text-[14px] font-medium">{SCORE_META[k].label}</span><p className="mt-0.5 text-[13px] text-muted-foreground">{SCORE_META[k].blurb}</p></div>
                    <div className="tabular shrink-0 text-right font-mono"><span className="text-[18px]">{settings.weights[k]}</span><span className="ml-2 text-[12px] text-muted-foreground">{Math.round((settings.weights[k] / total) * 100)}%</span></div>
                  </div>
                  <Slider value={[settings.weights[k]]} min={0} max={40} step={1} onValueChange={(v) => patchWeights({ [k]: Array.isArray(v) ? v[0] : v })} aria-label={`${SCORE_META[k].label} weight`} />
                </li>
              ))}
            </ul>
            {settings.weights.viral === 0 && <p className="mt-6 rounded-[10px] bg-raised p-3 text-[13px] leading-5 text-muted-foreground">The spec’s six weights add up to 100% and leave <span className="font-medium text-foreground">Viral</span> out. It is scored and shown on every product, but adds nothing to Overall until you give it weight.</p>}
          </section>

          <section className="surface p-5">
            <h2 className="mb-5 text-[16px] font-medium">Thresholds</h2>
            <div className="grid gap-6 sm:grid-cols-2">
              <div><div className="mb-3 flex justify-between text-[14px]"><Label className="font-normal">Shortlist at</Label><span className="tabular font-mono">{settings.threshold}+</span></div><Slider value={[settings.threshold]} min={50} max={95} step={1} onValueChange={(v) => setSettings({ threshold: Array.isArray(v) ? v[0] : v })} aria-label="Shortlist threshold" /></div>
              <div><div className="mb-3 flex justify-between text-[14px]"><Label className="font-normal">Watchlist from</Label><span className="tabular font-mono">{settings.watchlistFloor}+</span></div><Slider value={[settings.watchlistFloor]} min={40} max={90} step={1} onValueChange={(v) => setSettings({ watchlistFloor: Array.isArray(v) ? v[0] : v })} aria-label="Watchlist threshold" /></div>
            </div>
          </section>

          <section className="surface p-5">
            <h2 className="mb-5 text-[16px] font-medium">Hard filters</h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <NumberField label="Min supplier rating" value={settings.rules.minSupplierRating} suffix="%" onChange={(v) => patchRules({ minSupplierRating: v })} max={100} />
              <NumberField label="Max shipping days" value={settings.rules.maxShippingDays} suffix="days" onChange={(v) => patchRules({ maxShippingDays: v })} />
              <NumberField label="Max weight" value={settings.rules.maxWeightKg} step={0.1} suffix="kg" onChange={(v) => patchRules({ maxWeightKg: v })} />
              <NumberField label="Premium exemption from" value={settings.rules.premiumPriceUsd} suffix="USD" onChange={(v) => patchRules({ premiumPriceUsd: v })} />
            </div>
            <div className="mt-6 grid gap-2 sm:grid-cols-2">
              {([["requireStock", "Reject out of stock"], ["requireImages", "Reject without images"], ["requireTracking", "Require tracking"], ["blockRestricted", "Block restricted goods"], ["blockTrademarks", "Block trademark or counterfeit risk"]] as const).map(([k, label]) => (
                <label key={k} className="flex h-11 cursor-pointer items-center justify-between gap-3 rounded-[10px] border px-3 text-[14px] transition-colors hover:bg-raised/50"><span>{label}</span><Switch checked={settings.rules[k]} onCheckedChange={(v) => patchRules({ [k]: v })} aria-label={label} /></label>
              ))}
            </div>
          </section>

          <section className="surface p-5" id="cj-pricing">
            <h2 className="text-[16px] font-medium">Supplier products: pricing</h2>
            <p className="mb-5 mt-1 text-[13px] leading-5 text-muted-foreground">Selling price = (supplier price + your shipping cost) × multiplier. There are no market prices or freight quotes for these products, so both numbers are yours. Supplier products cannot be exported until shipping cost is set.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <CommitField label="Shipping cost per order" suffix="USD" value={pricing.shippingCost} hint="0 to 500. Enter 0 only if you really pay nothing." onCommit={(v) => setSettings({ cj: { ...pricing, shippingCost: v === null ? null : Math.min(500, Math.max(0, v)) } })} />
              <CommitField label="Price multiplier" suffix="×" value={pricing.priceMultiplier} hint="1 to 20. The starting value is 3." onCommit={(v) => setSettings({ cj: { ...pricing, priceMultiplier: v === null ? 3 : Math.min(20, Math.max(1, v)) } })} />
            </div>
          </section>

          <section className="surface p-5">
            <h2 className="text-[16px] font-medium">Profit model</h2>
            <p className="mb-5 mt-1 text-[13px] leading-5 text-muted-foreground">The spec’s formula was price − (cost + shipping + advertising). Payment fees and expected refunds come off too, so profit is money you keep, not gross margin.</p>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <NumberField label="Ad cost per sale" value={Math.round(settings.profit.adCostPct * 100)} suffix="% of price" onChange={(v) => patchProfit({ adCostPct: v / 100 })} max={80} />
              <NumberField label="Payment fee" value={settings.profit.paymentFeePct * 100} step={0.1} suffix="% + fixed" onChange={(v) => patchProfit({ paymentFeePct: v / 100 })} max={10} />
              <NumberField label="Fixed fee" value={settings.profit.paymentFeeFixed} step={0.05} suffix="USD" onChange={(v) => patchProfit({ paymentFeeFixed: v })} max={2} />
              <NumberField label="Refund and chargeback rate" value={Math.round(settings.profit.refundRatePct * 100)} suffix="%" onChange={(v) => patchProfit({ refundRatePct: v / 100 })} max={30} />
              <NumberField label="Min profit per unit" value={settings.profit.minUnitProfit} suffix="USD" onChange={(v) => patchProfit({ minUnitProfit: v })} />
              <NumberField label="Undercut market by" value={Math.round(settings.profit.priceUndercutPct * 100)} suffix="%" onChange={(v) => patchProfit({ priceUndercutPct: v / 100 })} max={30} />
            </div>
          </section>
        </div>

        <aside className="space-y-6 xl:sticky xl:top-20 xl:self-start">
          <section className="surface overflow-hidden">
            <div className="bg-raised/50 px-8 pb-2 pt-6">
              <ScaleArt value={leaderScore} className="mx-auto max-w-[220px]" title={leaderScore == null ? "Scale at rest: nothing scored" : `Scale reading ${Math.round(leaderScore)} for the top product`} />
            </div>
            <div className="border-t p-5">
              <p className="text-[13px] text-muted-foreground">Top product weighs in at</p>
              <p className="mt-1 flex items-baseline gap-2"><span className="tabular font-mono text-[30px] leading-none">{leaderScore == null ? "—" : Math.round(leaderScore)}</span><span className="text-[13px] text-muted-foreground">shortlist at {settings.threshold}+</span></p>
              {leader && <p className="mt-2 truncate text-[13px]">{leader.product.title}</p>}
            </div>
          </section>

          <section className="surface p-5">
            <div className="flex items-baseline justify-between"><h2 className="text-[16px] font-medium">Live ranking</h2><span className="tabular font-mono text-[12px] text-muted-foreground">{sl} shortlisted</span></div>
            <p className="mb-4 mt-1 text-[13px] leading-5 text-muted-foreground">Top 8 under the current weights. Supplier products have no overall score, so weights do not rank them. Hard filters and fees still apply</p>
            <ol className="-mx-2 space-y-0.5">
              {top.map((r, i) => (
                <li key={r.product.id}>
                  <Link href={`/app/products/${r.product.id}`} className="flex h-11 items-center gap-3 rounded-[10px] px-2 transition-colors hover:bg-raised/60">
                    <span className="tabular w-4 font-mono text-[12px] text-muted-foreground">{i + 1}</span>
                    <ProductArt id={r.product.id} category={r.product.category} className="size-8 shrink-0" />
                    <span className="min-w-0 flex-1 truncate text-[14px]">{r.product.title}</span>
                    <ScorePill score={r.eval.overall} />
                  </Link>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
    </>
  );
}
