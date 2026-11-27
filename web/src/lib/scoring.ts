import type {
  Channel,
  Driver,
  Evaluation,
  HardRules,
  Product,
  ProfitBreakdown,
  RuleResult,
  ScoreKey,
  ScoreResult,
  Settings,
  Weights,
} from "./types";

/** Demo dataset is modelled "as of" this date so server and client render identical scores. Production passes the real date. */
export const AS_OF_MONTH = 10; // November (0-based)

// ------------------------------------------------------------------ defaults

// The founder's spec weights Trend/Hook/Profit/Competition/Satisfaction/Logistics = 100%
// and omits Viral. We keep that as the default and expose Viral as an opt-in weight.
export const DEFAULT_WEIGHTS: Weights = {
  trend: 20,
  viral: 0,
  hook: 20,
  profit: 20,
  competition: 10,
  satisfaction: 15,
  logistics: 15,
};

export const DEFAULT_SETTINGS: Settings = {
  weights: DEFAULT_WEIGHTS,
  threshold: 80,
  watchlistFloor: 70,
  rules: {
    minSupplierRating: 90,
    maxShippingDays: 12,
    maxWeightKg: 2,
    premiumPriceUsd: 60,
    requireTracking: true,
    requireImages: true,
    requireStock: true,
    blockRestricted: true,
    blockTrademarks: true,
  },
  profit: {
    adCostPct: 0.25,
    paymentFeePct: 0.029,
    paymentFeeFixed: 0.3,
    refundRatePct: 0.04,
    minUnitProfit: 8,
    priceUndercutPct: 0.05,
  },
  targetRegion: "US",
  storeDomain: "yourstore.com",
  cj: { shippingCost: null, priceMultiplier: 3 },
};

export const WEIGHT_PRESETS: { id: string; label: string; hint: string; weights: Weights }[] = [
  { id: "spec", label: "As specified", hint: "Your original 6-factor weighting (Viral excluded)", weights: DEFAULT_WEIGHTS },
  {
    id: "viral",
    label: "Include Viral",
    hint: "Adds Viral at 10%, trims Trend and Hook",
    weights: { trend: 15, viral: 10, hook: 15, profit: 20, competition: 10, satisfaction: 15, logistics: 15 },
  },
  {
    id: "margin",
    label: "Margin-first",
    hint: "For low-ad-budget stores",
    weights: { trend: 12, viral: 0, hook: 13, profit: 35, competition: 15, satisfaction: 12, logistics: 13 },
  },
  {
    id: "social",
    label: "Social-first",
    hint: "TikTok / Reels led stores",
    weights: { trend: 15, viral: 20, hook: 25, profit: 15, competition: 5, satisfaction: 10, logistics: 10 },
  },
];

export const SCORE_META: Record<ScoreKey, { label: string; short: string; blurb: string }> = {
  trend: { label: "Trend", short: "TRD", blurb: "Is demand rising? Search growth, volume, regional pull, 5-year shape, seasonality." },
  viral: { label: "Viral", short: "VIR", blurb: "Will it spread? Views and share-rate across TikTok, Reels, Pinterest and Shorts." },
  hook: { label: "Hook", short: "HOK", blurb: "Can it grab attention in the first 3 seconds? Visual, demonstrable, problem-solving." },
  profit: { label: "Profit", short: "PRF", blurb: "Expected price minus product, shipping, ads, fees and refunds." },
  competition: { label: "Competition", short: "CMP", blurb: "Inverted saturation: sellers, active ads, marketplace crowding. Higher = more open market." },
  satisfaction: { label: "Satisfaction", short: "SAT", blurb: "Ratings, review volume, complaint ratio, refund mentions, quality feedback." },
  logistics: { label: "Logistics", short: "LOG", blurb: "Shipping time and cost, warehouse proximity, supplier stability." },
};

/** Merge a persisted/remote settings object over defaults so newly added fields never come back undefined. */
export function mergeSettings(p?: Partial<Settings>): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...p,
    weights: { ...DEFAULT_SETTINGS.weights, ...p?.weights },
    rules: { ...DEFAULT_SETTINGS.rules, ...p?.rules },
    profit: { ...DEFAULT_SETTINGS.profit, ...p?.profit },
    cj: { ...DEFAULT_SETTINGS.cj, ...p?.cj },
  };
}

// -------------------------------------------------------------------- helpers

const clamp = (n: number, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, n));
/** linear map x in [x0,x1] to [y0,y1], clamped */
const lin = (x: number, x0: number, x1: number, y0 = 0, y1 = 100) => {
  if (x0 === x1) return y1;
  const t = clamp((x - x0) / (x1 - x0), 0, 1);
  return y0 + (y1 - y0) * t;
};
const log10 = (n: number) => Math.log10(Math.max(1, n));
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (n: number) => `${n >= 0 ? "+" : ""}${Math.round(n)}%`;
const usd = (n: number) => `$${n.toFixed(2)}`;
const compact = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K` : `${Math.round(n)}`;

const d = (label: string, detail: string, tone: Driver["tone"]): Driver => ({ label, detail, tone });
const tone = (v: number, good = 65, bad = 40): Driver["tone"] => (v >= good ? "good" : v <= bad ? "bad" : "neutral");

// --------------------------------------------------------------- hard filters

export const RESTRICTED = /(pepper spray|taser|stun gun|knife set|vape|nicotine|e-?cig|firearm|ammo|airsoft|lock ?pick|replica gun|cbd|supplement|pill|slimming|detox tea|weight loss|medical device|laser pointer high|fireworks)/i;
export const TRADEMARKS = /(airpods|airtag|dyson|apple|iphone|samsung|nike|adidas|gucci|louis vuitton|lv\b|rolex|stanley|yeti|owala|lego|disney|pokemon|nintendo|sony|bose|jbl|ray-?ban|oakley|shark ninja|ninja\b|cricut|hydro ?flask|crocs)/i;
// "X-style / compatible / inspired by" are common counterfeit-adjacent phrasings
export const COUNTERFEIT_PHRASE = /(\b\w+[- ]style\b.*\b(airpods|dyson|apple|samsung|sony)\b|\b(compatible with|inspired by|like a|1:1|replica|dupe)\b)/i;

export function parseDaysMax(p: Product) {
  return p.shippingDaysMax;
}

export function runHardRules(p: Product, rules: HardRules): RuleResult[] {
  const text = `${p.title} ${p.description} ${p.subcategory}`;
  const premium = p.market.amazon.price >= rules.premiumPriceUsd;
  const out: RuleResult[] = [];

  out.push({
    id: "stock",
    label: "In stock",
    passed: !rules.requireStock || p.inventory > 0,
    severity: "reject",
    detail: p.inventory > 0 ? `${p.inventory.toLocaleString()} units in ${p.warehouse}` : "Out of stock",
  });

  if (p.supplierRating == null) {
    out.push({
      id: "supplier",
      label: `Supplier rating ≥ ${rules.minSupplierRating}%`,
      passed: true,
      severity: "warn",
      detail: "Rating unavailable from the CJ API — verify manually",
    });
  } else {
    out.push({
      id: "supplier",
      label: `Supplier rating ≥ ${rules.minSupplierRating}%`,
      passed: p.supplierRating >= rules.minSupplierRating,
      severity: "reject",
      detail: `${p.supplier} · ${p.supplierRating}%`,
    });
  }

  out.push({
    id: "images",
    label: "Has product images",
    passed: !rules.requireImages || p.images.length > 0,
    severity: "reject",
    detail: p.images.length ? `${p.images.length} images` : "No product images",
  });

  out.push({
    id: "shipping",
    label: `Ships in ≤ ${rules.maxShippingDays} days`,
    passed: p.shippingDaysMax <= rules.maxShippingDays,
    severity: "reject",
    detail: `${p.shippingDaysMin}–${p.shippingDaysMax} days from ${p.warehouse}`,
  });

  out.push({
    id: "weight",
    label: `Weight ≤ ${rules.maxWeightKg} kg (premium exempt)`,
    passed: p.weightKg <= rules.maxWeightKg || premium,
    severity: "reject",
    detail: `${p.weightKg.toFixed(2)} kg${p.weightKg > rules.maxWeightKg && premium ? " · premium exemption" : ""}`,
  });

  out.push({
    id: "tracking",
    label: "Tracking available",
    passed: !rules.requireTracking || p.hasTracking,
    severity: "reject",
    detail: p.hasTracking ? "Tracked shipping" : "No tracking number",
  });

  const restricted = RESTRICTED.test(text);
  out.push({
    id: "restricted",
    label: "Not restricted / prohibited",
    passed: !rules.blockRestricted || !restricted,
    severity: "reject",
    detail: restricted ? `Matches restricted-goods list (${text.match(RESTRICTED)?.[0]})` : "No restricted terms",
  });

  const tm = TRADEMARKS.test(text) || COUNTERFEIT_PHRASE.test(text);
  out.push({
    id: "trademark",
    label: "No trademark / counterfeit risk",
    passed: !rules.blockTrademarks || !tm,
    severity: "reject",
    detail: tm
      ? `Possible brand infringement (${text.match(TRADEMARKS)?.[0] ?? text.match(COUNTERFEIT_PHRASE)?.[0]})`
      : "No brand terms detected",
  });

  return out;
}

// ------------------------------------------------------------------- scorers

export function trendScore(p: Product, s: Settings): ScoreResult {
  const h = p.demand.history5y;
  const last12 = avg(h.slice(-12));
  const prev12 = avg(h.slice(-24, -12));
  const growth = prev12 > 0 ? (last12 / prev12 - 1) * 100 : 0;
  const growthPts = lin(growth, -10, 90);
  const volPts = lin(log10(p.demand.monthlySearchVolume), 3, 5.4);
  const slopePts = lin(avg(h.slice(-6)) - avg(h.slice(-12, -6)), -10, 15);
  const region = p.demand.regional[s.targetRegion === "EU" ? "EU" : s.targetRegion];
  const regionPts = lin(region, 0.1, 0.6);
  const month = AS_OF_MONTH;
  const dist = Math.min(Math.abs(month - p.demand.peakMonth), 12 - Math.abs(month - p.demand.peakMonth));
  const seasonPts = p.demand.seasonalAmplitude < 0.12 ? 70 : lin(dist, 6, 0);
  const score = growthPts * 0.35 + volPts * 0.25 + slopePts * 0.1 + regionPts * 0.1 + seasonPts * 0.2;
  return {
    score: Math.round(clamp(score)),
    drivers: [
      d("Search growth (YoY)", `${pct(growth)} vs prior 12 months`, tone(growthPts)),
      d("Monthly search volume", `${compact(p.demand.monthlySearchVolume)} / mo`, tone(volPts)),
      d("Momentum (last 6 mo)", slopePts > 55 ? "Accelerating" : slopePts < 35 ? "Cooling" : "Steady", tone(slopePts)),
      d(`${s.targetRegion} demand share`, `${Math.round(region * 100)}% of global interest`, tone(regionPts)),
      d("Seasonality", p.demand.seasonalAmplitude < 0.12 ? "Evergreen" : dist <= 2 ? "In peak season" : dist >= 5 ? "Off-season" : "Shoulder season", tone(seasonPts)),
    ],
  };
}

export function viralScore(p: Product): ScoreResult {
  const plat = (k: keyof Product["social"], w: number) => {
    const x = p.social[k];
    const reach = lin(log10(x.views), 4.5, 8);
    const shareRate = x.views > 0 ? x.shares / x.views : 0;
    const eng = lin(shareRate, 0.002, 0.03);
    return { pts: reach * 0.55 + eng * 0.45, w, reach, shareRate };
  };
  const rows = [
    ["TikTok", plat("tiktok", 0.4)],
    ["Reels", plat("instagram", 0.2)],
    ["Pinterest", plat("pinterest", 0.15)],
    ["Shorts", plat("shorts", 0.25)],
  ] as const;
  const score = rows.reduce((a, [, r]) => a + r.pts * r.w, 0);
  return {
    score: Math.round(clamp(score)),
    drivers: rows.map(([name, r]) =>
      d(name, `${compact(p.social[(name === "Reels" ? "instagram" : name === "Shorts" ? "shorts" : name.toLowerCase()) as keyof Product["social"]].views)} views · ${(r.shareRate * 100).toFixed(1)}% share rate`, tone(r.pts)),
    ),
  };
}

const HOOK_LEXICON: { re: RegExp; pts: number; label: string }[] = [
  { re: /colou?r[- ]?chang|change colou?r|thermochromic|gradient/i, pts: 30, label: "Visible colour change" },
  { re: /remov|clean|scrub|dust|lint|hair|stain|scrap|unclog|vacuum|polish|wipe|grout/i, pts: 24, label: "Cleaning / before-after reveal" },
  { re: /glow|led|lamp|projector|galaxy|sunset|levitat|float|aurora|neon|light/i, pts: 20, label: "Visual wow / light effect" },
  { re: /magnet/i, pts: 14, label: "Magnetic 'snap' demo" },
  { re: /pet|dog|cat|puppy|kitten/i, pts: 14, label: "Pet-reaction content" },
  { re: /massag|relief|posture|snor|neck|ice roller|gua sha|pain|therapy/i, pts: 14, label: "Problem-solving, demonstrable" },
  { re: /instant|one[- ]?(touch|click|step)|automatic|auto[- ]|self[- ]|touchless|smart/i, pts: 10, label: "Effortless / automatic" },
  { re: /fold|portable|mini|pocket|compact|retract|collaps/i, pts: 8, label: "Compact transformation" },
  { re: /heatless|curl|brow|blackhead|pore|mask|wave|styling/i, pts: 26, label: "Beauty transformation" },
];
const COMMODITY = /(case|cover|holder|bracket|sticker|cable|pouch|bag\b|hanger|rack|shelf|bottle)/i;

export function hookHeuristic(p: Pick<Product, "title" | "features" | "videos">): ScoreResult & { signals: string[] } {
  const text = `${p.title} ${p.features.join(" ")}`;
  let score = 36;
  const signals: string[] = [];
  const drivers: Driver[] = [];
  for (const lx of HOOK_LEXICON) {
    if (lx.re.test(text)) {
      score += lx.pts;
      signals.push(lx.label);
      drivers.push(d(lx.label, `+${lx.pts} pts`, "good"));
    }
  }
  if (COMMODITY.test(p.title) && signals.length < 2) {
    score -= 10;
    drivers.push(d("Commodity category", "Hard to show a change on camera (−10)", "bad"));
  }
  if (p.videos > 0) {
    score += 4;
    drivers.push(d("Supplier video available", "+4 pts", "good"));
  }
  if (!signals.length) drivers.push(d("No obvious visual hook", "Needs a creative angle", "bad"));
  return { score: Math.round(clamp(score)), drivers, signals };
}

export function profitBreakdown(p: Product, s: Settings): ProfitBreakdown {
  const m = p.market;
  // Expected price: weighted channel prices, undercut a little. Temu/AliExpress are
  // low-ball reference channels so they carry little weight.
  const prices: [Channel, number][] = [
    [m.amazon, 0.4],
    [m.tiktokShop, 0.3],
    [m.ebay, 0.15],
    [m.aliexpress, 0.1],
    [m.temu, 0.05],
  ];
  const live = prices.filter(([c]) => c.available && c.price > 0);
  const wsum = live.reduce((a, [, w]) => a + w, 0) || 1;
  const ref = live.reduce((a, [c, w]) => a + c.price * w, 0) / wsum;
  const expectedPrice = Math.round(ref * (1 - s.profit.priceUndercutPct) * 100) / 100;
  const ads = expectedPrice * s.profit.adCostPct;
  const fees = expectedPrice * s.profit.paymentFeePct + s.profit.paymentFeeFixed;
  const refunds = expectedPrice * s.profit.refundRatePct;
  const unitProfit = expectedPrice - (p.cost + p.shippingCost + ads + fees + refunds);
  const marginPct = expectedPrice > 0 ? (unitProfit / expectedPrice) * 100 : 0;
  const contribBeforeAds = expectedPrice - (p.cost + p.shippingCost + fees + refunds);
  const breakEvenRoas = contribBeforeAds > 0 ? expectedPrice / contribBeforeAds : 99;
  return { expectedPrice, cost: p.cost, shipping: p.shippingCost, ads, fees, refunds, unitProfit, marginPct, breakEvenRoas };
}

export function profitScore(p: Product, s: Settings): ScoreResult & { breakdown: ProfitBreakdown } {
  const b = profitBreakdown(p, s);
  let score = b.marginPct <= 0 ? 0 : b.marginPct < 8 ? lin(b.marginPct, 0, 8, 0, 25) : b.marginPct < 20 ? lin(b.marginPct, 8, 20, 25, 62) : b.marginPct < 32 ? lin(b.marginPct, 20, 32, 62, 88) : lin(b.marginPct, 32, 45, 88, 100);
  const capped = b.unitProfit < s.profit.minUnitProfit && score > 70;
  if (capped) score = 70;
  return {
    score: Math.round(clamp(score)),
    breakdown: b,
    drivers: [
      d("Expected selling price", usd(b.expectedPrice), "neutral"),
      d("Unit profit after ads", `${usd(b.unitProfit)} (${b.marginPct.toFixed(0)}% margin)`, tone(score)),
      d("Break-even ROAS", `${b.breakEvenRoas.toFixed(2)}×`, b.breakEvenRoas < 2 ? "good" : b.breakEvenRoas > 3 ? "bad" : "neutral"),
      ...(capped ? [d("Low absolute profit", `Under ${usd(s.profit.minUnitProfit)}/unit — score capped at 70`, "bad" as const)] : []),
    ],
  };
}

/** Returns intensity: 0 (wide open) .. 100 (saturated). */
export function competitionIntensity(p: Product): ScoreResult {
  const sellers = Math.max(p.market.amazon.sellers, p.market.aliexpress.sellers * 0.5, p.market.tiktokShop.sellers);
  const sellerPts = lin(log10(sellers), 0.5, 2.3);
  const adsPts = lin(log10(p.ads.activeAds), 1, 2.9);
  const oldAdPts = lin(p.ads.oldestAdDays, 20, 300);
  const reviewPts = lin(log10(p.market.amazon.reviews), 2, 4.6);
  const bestsellerPts = [p.market.amazon, p.market.aliexpress, p.market.tiktokShop].filter((c) => c.bestseller).length * 33;
  const score = sellerPts * 0.3 + adsPts * 0.25 + oldAdPts * 0.15 + reviewPts * 0.15 + clamp(bestsellerPts) * 0.15;
  return {
    score: Math.round(clamp(score)),
    drivers: [
      d("Active sellers", `${Math.round(sellers)} across marketplaces`, sellerPts > 65 ? "bad" : sellerPts < 40 ? "good" : "neutral"),
      d("Active ads", `${p.ads.activeAds.toLocaleString()} running`, adsPts > 65 ? "bad" : adsPts < 40 ? "good" : "neutral"),
      d("Oldest ad", `${p.ads.oldestAdDays} days — ${p.ads.oldestAdDays > 150 ? "long-proven but crowded" : "early window"}`, oldAdPts > 65 ? "bad" : "good"),
      d("Amazon review moat", `${compact(p.market.amazon.reviews)} reviews`, reviewPts > 65 ? "bad" : "neutral"),
      d("Bestseller badges", `${bestsellerPts / 33 | 0} of 3 channels`, bestsellerPts >= 66 ? "bad" : "good"),
    ],
  };
}

export function satisfactionScore(p: Product): ScoreResult {
  const channels = [p.market.amazon, p.market.aliexpress, p.market.tiktokShop].filter((c) => c.reviews > 0);
  const totalReviews = channels.reduce((a, c) => a + c.reviews, 0);
  const rating = totalReviews ? channels.reduce((a, c) => a + c.rating * c.reviews, 0) / totalReviews : 4;
  const ratingPts = lin(rating, 3.6, 4.8);
  // shrink low-volume ratings toward the middle
  const conf = lin(log10(totalReviews), 1.5, 3.5, 0.35, 1);
  const ratingAdj = 50 + (ratingPts - 50) * conf;
  const complaintPts = lin(p.feedback.complaintRatio, 0.2, 0.02);
  const refundPts = lin(p.feedback.refundMentionRate, 0.1, 0.01);
  const qualityPts = lin(p.feedback.qualityPositiveRate, 0.5, 0.92);
  const score = ratingAdj * 0.35 + complaintPts * 0.25 + refundPts * 0.2 + qualityPts * 0.2;
  return {
    score: Math.round(clamp(score)),
    drivers: [
      d("Weighted rating", `${rating.toFixed(2)}★ over ${compact(totalReviews)} reviews`, tone(ratingAdj)),
      d("Complaint ratio", `${(p.feedback.complaintRatio * 100).toFixed(1)}% of reviews`, tone(complaintPts)),
      d("Refund mentions", `${(p.feedback.refundMentionRate * 100).toFixed(1)}% of reviews`, tone(refundPts)),
      d("Quality sentiment", `${Math.round(p.feedback.qualityPositiveRate * 100)}% positive`, tone(qualityPts)),
      ...(p.feedback.topComplaints[0] ? [d("Top complaint", p.feedback.topComplaints[0], "neutral" as const)] : []),
    ],
  };
}

export function logisticsScore(p: Product, s: Settings): ScoreResult {
  const mid = (p.shippingDaysMin + p.shippingDaysMax) / 2;
  const speedPts = lin(mid, 11, 4);
  const costRatio = p.shippingCost / Math.max(1, p.market.amazon.price);
  const costPts = lin(costRatio, 0.25, 0.03);
  const local = p.warehouse === s.targetRegion || (s.targetRegion === "EU" && p.warehouse === "EU");
  const whPts = local ? 100 : p.warehouse === "CN" ? 25 : 55;
  const rating = p.supplierRating ?? 92;
  const stabilityPts = lin(rating, 88, 99) * 0.6 + lin(p.supplierYears, 1, 8) * 0.25 + lin(log10(p.listedCount), 1, 3.4) * 0.15;
  const score = speedPts * 0.35 + costPts * 0.2 + whPts * 0.25 + stabilityPts * 0.2;
  return {
    score: Math.round(clamp(score)),
    drivers: [
      d("Delivery speed", `${p.shippingDaysMin}–${p.shippingDaysMax} days`, tone(speedPts)),
      d("Shipping cost", `${usd(p.shippingCost)} (${Math.round(costRatio * 100)}% of price)`, tone(costPts)),
      d("Warehouse", `${p.warehouse}${local ? " — local to target market" : ""}`, tone(whPts)),
      d("Supplier stability", `${p.supplier} · ${p.supplierYears}y · ${p.supplierRating ?? "—"}%`, tone(stabilityPts)),
    ],
  };
}

// ------------------------------------------------------------------ evaluate

/** Fraction of inputs that are measured instead of modelled. Demo data is always 0.55. */
function confidenceFor(p: Product): number {
  if (p.provenance === "demo") return 0.55;
  return 0.3 + (p.supplierRating != null ? 0.1 : 0);
}

export function evaluate(
  p: Product,
  s: Settings,
  hookOverride?: number,
): Evaluation {
  const rules = runHardRules(p, s.rules);
  const rejectReasons = rules.filter((r) => !r.passed && r.severity === "reject").map((r) => r.label);
  const warnings = rules.filter((r) => r.severity === "warn").map((r) => r.detail);
  const confidence = confidenceFor(p);

  if (rejectReasons.length) {
    return { id: p.id, rules, rejectReasons, warnings, stage: "rejected", scores: null, competitionIntensity: 0, overall: null, confidence, profit: null };
  }

  const hookH = hookHeuristic(p);
  const comp = competitionIntensity(p);
  const prof = profitScore(p, s);
  const scores: Record<ScoreKey, ScoreResult> = {
    trend: trendScore(p, s),
    viral: viralScore(p),
    hook: hookOverride != null ? { score: hookOverride, drivers: [d("Claude judgement", "Overrides the heuristic", "good"), ...hookH.drivers] } : hookH,
    profit: prof,
    competition: { score: 100 - comp.score, drivers: comp.drivers },
    satisfaction: satisfactionScore(p),
    logistics: logisticsScore(p, s),
  };
  const overall = overallScore(scores, s.weights);
  const stage = overall >= s.threshold ? "shortlisted" : overall >= s.watchlistFloor ? "watchlist" : "scored";
  return { id: p.id, rules, rejectReasons, warnings, stage, scores, competitionIntensity: comp.score, overall, confidence, profit: prof.breakdown };
}

export function overallScore(scores: Record<ScoreKey, ScoreResult>, w: Weights): number {
  const total = (Object.values(w) as number[]).reduce((a, b) => a + b, 0) || 1;
  const sum = (Object.keys(w) as ScoreKey[]).reduce((a, k) => a + scores[k].score * w[k], 0);
  return Math.round((sum / total) * 10) / 10;
}

export function scoreTone(score: number): "emerald" | "cyan" | "amber" | "rose" {
  return score >= 80 ? "emerald" : score >= 70 ? "cyan" : score >= 55 ? "amber" : "rose";
}
