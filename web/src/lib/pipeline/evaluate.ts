import { COUNTERFEIT_PHRASE, RESTRICTED, TRADEMARKS, hookHeuristic } from "../scoring";
import type { CjEvaluation, CjPricing, CjProduct, Driver, ProfitBreakdown, RuleResult, ScoreResult, Settings } from "../types";
import { DEFAULT_SUPPLIER } from "../suppliers/registry";

/** Wording names the supplier from the registry, so it follows when another supplier is shown. */
const SUPPLIER = DEFAULT_SUPPLIER.name;

/**
 * Evaluation of the user's own CJ products. It uses ONLY what CJ sent and what the user typed (shipping cost, multiplier, fee rates).
 * Nothing about marketplaces, ads, demand or reviews exists here, so there is no overall score and nothing is auto-shortlisted.
 * An unknown value warns; it neither passes silently nor rejects.
 */

export function cjPricing(s: Settings): CjPricing {
  const { shippingCost, priceMultiplier } = s.cj ?? {};
  return {
    shippingCost: typeof shippingCost === "number" && shippingCost >= 0 && shippingCost <= 500 ? shippingCost : null,
    priceMultiplier: typeof priceMultiplier === "number" && priceMultiplier >= 1 && priceMultiplier <= 20 ? priceMultiplier : 3,
  };
}

const cents = (n: number) => Math.round(n * 100) / 100;

/** (CJ price + your shipping) x your multiplier; null until both exist. */
export function sellingPrice(cost: number | null, s: Settings): number | null {
  const { shippingCost, priceMultiplier } = cjPricing(s);
  return cost === null || shippingCost === null ? null : cents((cost + shippingCost) * priceMultiplier);
}

export function cjProfit(cost: number | null, s: Settings): ProfitBreakdown | null {
  const price = sellingPrice(cost, s);
  const shipping = cjPricing(s).shippingCost;
  if (price === null || cost === null || shipping === null || price <= 0) return null;
  const ads = price * s.profit.adCostPct;
  const fees = price * s.profit.paymentFeePct + s.profit.paymentFeeFixed;
  const refunds = price * s.profit.refundRatePct;
  const unitProfit = price - (cost + shipping + ads + fees + refunds);
  const beforeAds = price - (cost + shipping + fees + refunds);
  return { expectedPrice: price, cost, shipping, ads, fees, refunds, unitProfit, marginPct: (unitProfit / price) * 100, breakEvenRoas: beforeAds > 0 ? price / beforeAds : 99 };
}

// The demo catalog's word lists, matched on WHOLE words here: real supplier text is long and free-form, and without boundaries
// "pillow" and "spill" match "pill", and "pineapple" matches "apple".
const whole = (re: RegExp) => new RegExp(`\\b(?:${re.source})(?:s|es)?\\b`, "i");
const CJ_RESTRICTED = whole(new RegExp(`${RESTRICTED.source}|(e-?cigarette|knives set)`, "i"));
const CJ_TRADEMARKS = whole(TRADEMARKS);

export function cjRules(p: CjProduct, s: Settings): RuleResult[] {
  const r = s.rules;
  const out: RuleResult[] = [];
  const add = (id: string, label: string, passed: boolean, detail: string) => out.push({ id, label, passed, severity: "reject", detail });
  const unknown = (id: string, label: string, detail: string) => out.push({ id, label, passed: true, severity: "warn", detail });

  add("available", `Available at ${SUPPLIER}`, p.availability === "active", p.availability === "active" ? `Listed by ${SUPPLIER} at the last sync` : `${SUPPLIER} reports it as ${p.availability}`);

  if (r.requireStock && p.inventory === null) unknown("stock", "In stock", `Stock unknown: ${SUPPLIER} gave no numbers`);
  else add("stock", "In stock", !r.requireStock || (p.inventory ?? 0) > 0, p.inventory === null ? "Stock unknown" : p.inventory > 0 ? `${p.inventory.toLocaleString()} units at the last sync` : "Out of stock");

  unknown("supplier", "Supplier rating", `Supplier rating unknown: ${SUPPLIER} does not provide one`);
  add("images", "Has product images", !r.requireImages || p.images.length > 0, p.images.length ? `${p.images.length} images from ${SUPPLIER}` : "No product images");

  const days = p.deliveryMax ?? p.deliveryMin;
  const label = `${SUPPLIER} delivery cycle ≤ ${r.maxShippingDays} days`;
  if (days === null) unknown("shipping", label, "Delivery time unknown");
  else add("shipping", label, days <= r.maxShippingDays, `${deliveryText(p)} (as reported by ${SUPPLIER})`);

  const weightLabel = `Weight ≤ ${r.maxWeightKg} kg (premium exempt)`;
  if (p.weightKg === null) unknown("weight", weightLabel, "Weight unknown");
  else {
    const premium = p.cost !== null && (sellingPrice(p.cost, s) ?? p.cost * cjPricing(s).priceMultiplier) >= r.premiumPriceUsd;
    add("weight", weightLabel, p.weightKg <= r.maxWeightKg || premium, `${p.weightKg.toFixed(2)} kg${p.weightKg > r.maxWeightKg && premium ? " · premium exemption" : ""}`);
  }

  if (r.requireTracking) unknown("tracking", "Tracking available", "Tracking unknown: check the shipping method before promising it");

  const text = `${p.title} ${p.categoryPath} ${p.description}`;
  const restricted = text.match(CJ_RESTRICTED)?.[0];
  add("restricted", "Not restricted / prohibited", !r.blockRestricted || !restricted, restricted ? `Matches restricted-goods list (${restricted})` : "No restricted terms");
  // "compatible with …" appears all over honest descriptions, so the counterfeit phrasing is only looked for in the title
  const brand = text.match(CJ_TRADEMARKS)?.[0] ?? p.title.match(COUNTERFEIT_PHRASE)?.[0];
  add("trademark", "No trademark / counterfeit risk", !r.blockTrademarks || !brand, brand ? `Possible brand infringement (${brand})` : "No brand terms detected");

  if (p.cost === null) unknown("price", `${SUPPLIER} price`, `${SUPPLIER} gave no price: it cannot be priced or exported`);
  return out;
}

export function deliveryText(p: Pick<CjProduct, "deliveryMin" | "deliveryMax">): string {
  const { deliveryMin: a, deliveryMax: b } = p;
  if (a === null && b === null) return "unknown";
  return a !== null && b !== null && a !== b ? `${a}–${b} days` : `${a ?? b} days`;
}

const COUNTRY: Record<string, string> = { US: "US", GB: "UK", CN: "CN" };
const EU = new Set(["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"]);
const regionOf = (cc: string) => COUNTRY[cc] ?? (EU.has(cc) ? "EU" : cc);
export const stockCountries = (p: CjProduct) => Object.entries(p.stockByCountry).filter(([, n]) => (n ?? 0) > 0).map(([cc]) => cc).sort();

const tone = (v: number): Driver["tone"] => (v >= 65 ? "good" : v <= 40 ? "bad" : "neutral");

/** Delivery time and warehouse location only. Each part counts only if it is known; with neither there is no score. */
export function cjLogistics(p: CjProduct, s: Settings): ScoreResult | null {
  const parts: { pts: number; weight: number; driver: Driver }[] = [];
  const days = [p.deliveryMin, p.deliveryMax].filter((d): d is number => d !== null);
  if (days.length) {
    const mid = days.reduce((a, b) => a + b, 0) / days.length;
    const pts = Math.max(0, Math.min(100, ((11 - mid) / 7) * 100));
    parts.push({ pts, weight: 0.35, driver: { label: "Delivery speed", detail: `${deliveryText(p)} (as reported by ${SUPPLIER})`, tone: tone(pts) } });
  }
  const countries = stockCountries(p);
  if (countries.length) {
    const local = countries.some((c) => regionOf(c) === s.targetRegion);
    const pts = local ? 100 : countries.every((c) => c === "CN") ? 25 : 55;
    parts.push({ pts, weight: 0.25, driver: { label: "Warehouse", detail: `Stock in ${countries.join(", ")}${local ? " — local to target market" : ""}`, tone: tone(pts) } });
  }
  if (!parts.length) return null;
  const total = parts.reduce((a, x) => a + x.weight, 0);
  return { score: Math.round(parts.reduce((a, x) => a + x.pts * x.weight, 0) / total), drivers: parts.map((x) => x.driver) };
}

export function evaluateCj(p: CjProduct, s: Settings): CjEvaluation {
  const rules = cjRules(p, s);
  const rejectReasons = rules.filter((r) => !r.passed).map((r) => r.label);
  const warnings = rules.filter((r) => r.severity === "warn").map((r) => r.detail);
  const base = { id: p.id, rules, rejectReasons, warnings, overall: null } as const;
  if (rejectReasons.length) return { ...base, stage: "rejected", scores: null, profit: null };
  const hook = hookHeuristic({ title: p.title, features: [], videos: 0 });
  return { ...base, stage: "review", scores: { hook: { score: hook.score, drivers: hook.drivers }, logistics: cjLogistics(p, s) }, profit: cjProfit(p.cost, s) };
}

/** Why a CJ product is left out of the store import file (empty = it goes in). */
export function exportBlockers(p: CjProduct, s: Settings): string[] {
  const out: string[] = [];
  const failed = cjRules(p, s).filter((r) => !r.passed);
  if (failed.length) out.push(...failed.map((r) => r.detail));
  if (cjPricing(s).shippingCost === null) out.push("Enter your shipping cost in the Scoring lab");
  if (p.cost === null) out.push(`${SUPPLIER} gave no price`);
  else if (!p.variants.some((v) => v.cost !== null)) out.push(`${SUPPLIER} sent no priced option`);
  if (p.currency !== "USD") out.push(`${SUPPLIER} price is in ${p.currency}, not USD`);
  return out;
}
