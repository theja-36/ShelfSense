// Domain types for the Arcatic Inventory pipeline.
// Phases map 1:1 to the founder's spec: P1 Discovery -> P8 Media Studio.

export type SourceId =
  | "new_arrivals"
  | "trending"
  | "best_sellers"
  | "fast_shipping"
  | "warehouse"
  | "highest_discount"
  | "recently_updated"
  | "most_wishlisted";

export type Warehouse = "US" | "UK" | "EU" | "CN";

export type Category =
  | "Pet Supplies"
  | "Home & Cleaning"
  | "Kitchen Gadgets"
  | "Beauty & Personal Care"
  | "Fitness & Wellness"
  | "Car Accessories"
  | "Tech Accessories"
  | "Baby & Kids"
  | "Outdoor & Travel"
  | "Home Decor & Lighting";

export interface Channel {
  price: number;
  rating: number;
  reviews: number;
  sellers: number;
  estDailyOrders: number;
  monthlySales: number;
  bestseller: boolean;
  avgDeliveryDays: number;
  ageMonths: number;
  available: boolean;
}

export interface MarketIntel {
  amazon: Channel;
  aliexpress: Channel;
  tiktokShop: Channel;
  temu: Channel;
  ebay: Channel;
}

export interface AdIntel {
  activeAds: number;
  oldestAdDays: number;
  likes: number;
  shares: number;
  comments: number;
  videoViews: number;
  ctrEstimate: number; // 0..1
  channels: { googleShopping: number; metaAds: number; tiktokAds: number; pinterest: number };
}

export interface DemandIntel {
  monthlySearchVolume: number;
  history5y: number[]; // 60 monthly points, 0..100 index
  regional: Record<"US" | "UK" | "EU" | "CA" | "AU", number>; // share 0..1
  peakMonth: number; // 0..11
  seasonalAmplitude: number; // 0..1
  redditMentions: number;
  youtubeSearchVolume: number;
}

export interface SocialIntel {
  tiktok: { views: number; likes: number; shares: number; comments: number };
  instagram: { views: number; likes: number; shares: number; comments: number };
  pinterest: { views: number; likes: number; shares: number; comments: number };
  shorts: { views: number; likes: number; shares: number; comments: number };
}

export interface FeedbackIntel {
  complaintRatio: number; // 0..1
  refundMentionRate: number; // 0..1
  qualityPositiveRate: number; // 0..1
  topComplaints: string[];
}

export interface Variant {
  sku: string;
  label: string;
  stock: number;
  cost: number;
}

export interface Product {
  id: string;
  sku: string;
  title: string;
  description: string;
  category: Category;
  subcategory: string;
  features: string[];
  images: string[]; // empty -> no images (demo uses generated art)
  videos: number;
  variants: Variant[];
  supplier: string;
  supplierRating: number | null; // % ; null = unknown (CJ listV2 does not expose it)
  supplierYears: number;
  warehouse: Warehouse;
  inventory: number;
  cost: number;
  previousPrice: number;
  discountPct: number;
  shippingCost: number;
  shippingDaysMin: number;
  shippingDaysMax: number;
  hasTracking: boolean;
  weightKg: number;
  dimensionsCm: [number, number, number];
  listedCount: number;
  createdDaysAgo: number;
  updatedDaysAgo: number;
  wishlisted: number;
  sources: SourceId[];
  market: MarketIntel;
  ads: AdIntel;
  demand: DemandIntel;
  social: SocialIntel;
  feedback: FeedbackIntel;
  /** where the numbers came from */
  provenance: "demo";
}

// ---------------------------------------------------------------- products from the user's own CJ catalog
//
// A separate type ON PURPOSE. It has no market, ad, demand, social, feedback or supplier-rating fields, because the platform has not
// measured any of them: the compiler stops a screen or an export from reading a number that does not exist. `null` means "unknown".

export type CategoryOrOther = Category | "Other";

export interface CjVariant {
  vid: string;
  sku: string;
  label: string;
  /** CJ's price to you, in `currency` */
  cost: number | null;
  stock: number | null;
  weightKg: number | null;
}

export interface CjProduct {
  provenance: "cj-live";
  /** '<provider>-<pid>': the key used for approvals and drafts */
  id: string;
  /** which supplier it came from */
  provider: string;
  /** that supplier's own product id */
  pid: string;
  sku: string;
  title: string;
  /** supplier's description as plain text: never render as HTML, and not copied into listings */
  description: string;
  category: CategoryOrOther;
  subcategory: string;
  categoryPath: string;
  /** https only; shown in the product gallery and passed to the store import file */
  images: string[];
  variants: CjVariant[];
  supplier: string | null;
  /** country code -> units, summed over variants (null = CJ gave no number) */
  stockByCountry: Record<string, number | null>;
  inventory: number | null;
  /** lowest and highest variant price */
  cost: number | null;
  costMax: number | null;
  /** CJ's "delivery cycle"; what it measures is not yet verified against a real account */
  deliveryMin: number | null;
  deliveryMax: number | null;
  weightKg: number | null;
  dimensionsCm: [number, number, number] | null;
  listedCount: number | null;
  availability: "active" | "offline" | "unavailable" | "archived";
  currency: string;
  detailsAt: string;
}

export type AnyProduct = Product | CjProduct;

/** The only inputs about money for CJ products. Everything else about them comes from CJ. */
export interface CjPricing {
  /** your shipping cost per order, USD; null until you enter it (no CJ export before that) */
  shippingCost: number | null;
  /** selling price = (CJ price + shipping) x this */
  priceMultiplier: number;
}

// ---------------------------------------------------------------- settings

export interface Weights {
  trend: number;
  viral: number;
  hook: number;
  profit: number;
  competition: number;
  satisfaction: number;
  logistics: number;
}

export interface HardRules {
  minSupplierRating: number;
  maxShippingDays: number;
  maxWeightKg: number;
  premiumPriceUsd: number;
  requireTracking: boolean;
  requireImages: boolean;
  requireStock: boolean;
  blockRestricted: boolean;
  blockTrademarks: boolean;
}

export interface ProfitModel {
  adCostPct: number;
  paymentFeePct: number;
  paymentFeeFixed: number;
  refundRatePct: number;
  minUnitProfit: number;
  priceUndercutPct: number;
}

export interface Settings {
  weights: Weights;
  threshold: number;
  watchlistFloor: number;
  rules: HardRules;
  profit: ProfitModel;
  targetRegion: "US" | "UK" | "EU";
  storeDomain: string;
  cj: CjPricing;
}

// ------------------------------------------------------------- evaluation

export interface Driver {
  label: string;
  detail: string;
  /** signed contribution to the score, for the explainability UI */
  tone: "good" | "bad" | "neutral";
}

export interface ScoreResult {
  score: number;
  drivers: Driver[];
}

export type ScoreKey = keyof Weights;

export interface RuleResult {
  id: string;
  label: string;
  passed: boolean;
  severity: "reject" | "warn";
  detail: string;
}

export interface ProfitBreakdown {
  expectedPrice: number;
  cost: number;
  shipping: number;
  ads: number;
  fees: number;
  refunds: number;
  unitProfit: number;
  marginPct: number;
  breakEvenRoas: number;
}

/** "review" is for CJ products: there is no overall score, so a person decides. */
export type Stage = "rejected" | "scored" | "watchlist" | "shortlisted" | "review";

export interface Evaluation {
  id: string;
  rules: RuleResult[];
  rejectReasons: string[];
  warnings: string[];
  stage: Stage;
  scores: Record<ScoreKey, ScoreResult> | null;
  competitionIntensity: number;
  overall: number | null;
  confidence: number; // 0..1 how much of the input is measured vs estimated
  profit: ProfitBreakdown | null;
}

export interface CjEvaluation {
  id: string;
  rules: RuleResult[];
  rejectReasons: string[];
  warnings: string[];
  stage: "rejected" | "review";
  scores: { hook: ScoreResult; logistics: ScoreResult | null } | null;
  overall: null;
  /** for the cheapest variant; null until a shipping cost is entered or when CJ gave no price */
  profit: ProfitBreakdown | null;
}

// ------------------------------------------------------------- AI outputs

export interface Persona {
  summary: string;
  gender: string;
  ageRange: string;
  incomeRange: string;
  countries: string[];
  interests: string[];
  buyingMotivation: string;
  painPoints: string[];
  emotionalTriggers: string[];
  adAngles: string[];
}

export interface SeoPack {
  productTitle: string;
  seoTitle: string;
  metaTitle: string;
  metaDescription: string;
  description: string;
  shortDescription: string;
  features: string[];
  benefits: string[];
  faq: { q: string; a: string }[];
  specs: { k: string; v: string }[];
  jsonLd: Record<string, unknown>;
  imageAlts: string[];
  slug: string;
  canonicalUrl: string;
  collections: string[];
  tags: string[];
  related: string[];
  crossSell: string[];
  upsell: string[];
  keywords: { longTail: string[]; question: string[]; voice: string[] };
}

export interface HookAnalysis {
  score: number;
  rationale: string;
  firstThreeSeconds: string;
  signals: string[];
}

export interface Enrichment {
  persona: Persona;
  seo: SeoPack;
  hook?: HookAnalysis;
  source: "claude" | "template";
  model?: string;
  generatedAt: string;
}
