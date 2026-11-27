import { z } from "zod";
import type { Category, Enrichment, HookAnalysis, Persona, Product, SeoPack, Settings } from "./types";
import { hookHeuristic, profitBreakdown } from "./scoring";

// ---------------------------------------------------------------- local (template) generator
// The free, deterministic generator used for demo products. CJ products get factual copy (lib/pipeline/copy) or a Claude draft the person asked for (lib/ai/copy).
// It is deterministic and honest: output is labelled "template", never "AI".

interface Profile {
  gender: string;
  age: string;
  income: string;
  countries: string[];
  interests: string[];
  motivation: string;
  pains: string[];
  triggers: string[];
  angles: string[];
}

const PROFILES: Record<Category, Profile> = {
  "Pet Supplies": {
    gender: "Mostly female (68%)", age: "25–45", income: "$45k–$95k", countries: ["United States", "United Kingdom", "Canada", "Australia"],
    interests: ["Dogs", "Cats", "Pet wellness", "Home cleaning", "Apartment living"],
    motivation: "Convenience and being a good pet parent",
    pains: ["Hair and mess everywhere", "Guilt about boredom or discomfort", "Products that break or need constant refills"],
    triggers: ["Love for their pet", "Relief from a recurring annoyance", "Social proof from other pet owners"],
    angles: ["Pet reacts to the product", "Before/after on the sofa", "‘I wish I found this sooner’"],
  },
  "Home & Cleaning": {
    gender: "Female-skewed (62%)", age: "28–55", income: "$40k–$100k", countries: ["United States", "United Kingdom", "Germany", "Canada"],
    interests: ["Home organisation", "Cleaning hacks", "Home renovation", "Parenting", "Minimalism"],
    motivation: "Save time and effort on chores",
    pains: ["Chores that take too long", "Hard-to-reach spots", "Disposable products that cost more over time"],
    triggers: ["Satisfying before/after", "Time saved", "A tidy home signalling control"],
    angles: ["Satisfying clean in one wipe", "Hidden-mess reveal", "Chore time-lapse"],
  },
  "Kitchen Gadgets": {
    gender: "Mixed (58% female)", age: "25–50", income: "$45k–$110k", countries: ["United States", "United Kingdom", "Canada", "Australia"],
    interests: ["Meal prep", "Healthy eating", "Home cooking", "Food content"],
    motivation: "Make everyday cooking faster and less messy",
    pains: ["Tedious prep", "Wasted food", "Cluttered counters"],
    triggers: ["Effortless demo", "Fresh-food results", "Gift-worthy gadget"],
    angles: ["10-second prep demo", "Compare to the old way", "Kitchen ASMR"],
  },
  "Beauty & Personal Care": {
    gender: "Female (82%)", age: "18–40", income: "$30k–$80k", countries: ["United States", "United Kingdom", "Canada", "Australia"],
    interests: ["Skincare routines", "Self-care", "Hair tutorials", "Beauty content"],
    motivation: "Look and feel great without salon prices",
    pains: ["Expensive treatments", "Hair or skin damage", "Routines that take too long"],
    triggers: ["Visible transformation", "Self-care ritual", "Creator endorsement"],
    angles: ["GRWM routine", "Before/after glow", "‘Salon result at home’"],
  },
  "Fitness & Wellness": {
    gender: "Mixed (52% female)", age: "25–55", income: "$50k–$120k", countries: ["United States", "United Kingdom", "Canada", "Germany"],
    interests: ["Recovery", "Desk-job wellness", "Home workouts", "Sleep"],
    motivation: "Relieve discomfort and build healthy habits",
    pains: ["Neck and back tension", "Sitting all day", "No time for the gym"],
    triggers: ["Instant relief", "Doctor-style credibility", "Gift for a stressed partner"],
    angles: ["Desk-worker relief", "Relief in 5 minutes", "Day-in-the-life"],
  },
  "Car Accessories": {
    gender: "Mixed (60% male)", age: "22–50", income: "$45k–$100k", countries: ["United States", "United Kingdom", "Canada", "Australia"],
    interests: ["Cars", "Commuting", "Road trips", "DIY car care"],
    motivation: "Keep the car tidy, safe and organised",
    pains: ["Lost items in seat gaps", "Cluttered cabin", "Costly body-shop repairs"],
    triggers: ["‘Why didn’t I have this?’", "Quick DIY win", "Safety"],
    angles: ["Satisfying install", "Before/after interior", "Money-saver vs repair"],
  },
  "Tech Accessories": {
    gender: "Mixed (55% male)", age: "18–45", income: "$40k–$110k", countries: ["United States", "United Kingdom", "Germany", "Canada"],
    interests: ["Gadgets", "Room setups", "Productivity", "Mobile photography"],
    motivation: "Upgrade their space or workflow with something unique",
    pains: ["Dull spaces", "Cluttered cables", "Low battery anxiety"],
    triggers: ["Aesthetic wow", "Status among friends", "Gift appeal"],
    angles: ["Room-makeover reveal", "Lights-off wow shot", "‘TikTok made me buy it’"],
  },
  "Baby & Kids": {
    gender: "Female-skewed (74%)", age: "24–38", income: "$40k–$90k", countries: ["United States", "United Kingdom", "Canada", "Australia"],
    interests: ["Parenting", "Baby products", "Sleep training", "Gift registries"],
    motivation: "Make life easier and safer for their child",
    pains: ["Poor sleep", "Safety worries", "Messy feeding"],
    triggers: ["Child safety", "Calm baby", "Peer recommendations"],
    angles: ["Bedtime routine", "Parent-tested", "Safety-first"],
  },
  "Outdoor & Travel": {
    gender: "Mixed (50/50)", age: "22–50", income: "$45k–$110k", countries: ["United States", "United Kingdom", "Canada", "Australia"],
    interests: ["Camping", "Travel", "Hiking", "Festivals"],
    motivation: "Be prepared and comfortable outdoors",
    pains: ["Bulky gear", "Weather", "Dead batteries"],
    triggers: ["Adventure identity", "Packing-light satisfaction", "Seasonal need"],
    angles: ["Pack with me", "Tested in the wild", "Weekend-trip essential"],
  },
  "Home Decor & Lighting": {
    gender: "Female-skewed (66%)", age: "18–40", income: "$35k–$90k", countries: ["United States", "United Kingdom", "Canada", "Australia"],
    interests: ["Room aesthetic", "Cozy living", "Dorm and apartment decor", "Interior content"],
    motivation: "Create a mood and personal style at low cost",
    pains: ["Bland room", "Harsh overhead light", "Expensive decor"],
    triggers: ["Aesthetic transformation", "Mood and ambience", "Gift-ability"],
    angles: ["Room makeover with lights off", "Golden-hour in a bedroom", "Gifts under $30"],
  },
};

const slugify = (s: string) =>
  s.toLowerCase().replace(/\(.*?\)/g, "").replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const core = (t: string) => t.replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim();
const trunc = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…");

export function localPersona(p: Product): Persona {
  const f = PROFILES[p.category];
  const first = f.interests.slice(0, 3).join(", ").toLowerCase();
  return {
    summary: `${f.gender.replace(/\s*\(.*\)/, "")} shoppers aged ${f.age} who care about ${first}. Their main motivation: ${f.motivation.toLowerCase()}.`,
    gender: f.gender,
    ageRange: f.age,
    incomeRange: f.income,
    countries: f.countries,
    interests: f.interests,
    buyingMotivation: f.motivation,
    painPoints: f.pains,
    emotionalTriggers: f.triggers,
    adAngles: f.angles,
  };
}

export function localSeo(p: Product, s: Settings, peers: Product[] = [], storeDomain = s.storeDomain || "yourstore.com"): SeoPack {
  const f = PROFILES[p.category];
  const title = core(p.title);
  const price = profitBreakdown(p, s).expectedPrice;
  const slug = slugify(title);
  const benefit = p.features[0] ?? "Built to last";
  const lower = title.toLowerCase();
  const sameCat = peers.filter((x) => x.id !== p.id && x.category === p.category).slice(0, 4).map((x) => core(x.title));
  const other = peers.filter((x) => x.id !== p.id && x.category !== p.category).slice(0, 2).map((x) => core(x.title));
  const features = p.features.map((x) => x.replace(/\.$/, ""));
  const benefits = [
    `Solves “${f.pains[0].toLowerCase()}” in seconds, not minutes`,
    `${f.triggers[1]} — without the premium price tag`,
    `Ships from our ${p.warehouse} warehouse in ${p.shippingDaysMin}–${p.shippingDaysMax} days with tracking`,
  ];
  const description = [
    `## Meet the ${title}`,
    `${f.pains[0]}? ${title} is made for people who care about ${f.interests[0].toLowerCase()} — ${f.motivation.toLowerCase()}.`,
    `### Why you’ll love it\n${features.map((x) => `- **${x}**`).join("\n")}`,
    `### What’s in the box\n1 × ${title}, 1 × quick-start guide.`,
    `### Shipping & returns\nTracked delivery in ${p.shippingDaysMin}–${p.shippingDaysMax} business days. 30-day hassle-free returns.`,
  ].join("\n\n");
  const q = (a: string, b: string) => ({ q: a, a: b });
  return {
    productTitle: title,
    seoTitle: trunc(`${title} – ${benefit}`, 60),
    metaTitle: trunc(`${title} | ${benefit} | Free Tracked Shipping`, 60),
    metaDescription: trunc(`Shop the ${title}. ${benefit}. ${p.features[1] ?? ""} Ships from ${p.warehouse} in ${p.shippingDaysMin}–${p.shippingDaysMax} days with tracking. 30-day returns.`, 155),
    description,
    shortDescription: `${benefit}. ${p.features[1] ?? ""}`.trim(),
    features,
    benefits,
    faq: [
      q(`How does the ${lower} work?`, `${p.features[0]}. Full step-by-step instructions are included in the box.`),
      q("How long does delivery take?", `Orders ship from our ${p.warehouse} warehouse and arrive in ${p.shippingDaysMin}–${p.shippingDaysMax} business days with a tracking number.`),
      q("What is the return policy?", "You have 30 days to return it for a refund if it is not what you expected."),
      q("What are the dimensions?", `Approximately ${p.dimensionsCm.join(" × ")} cm and ${Math.round(p.weightKg * 1000)} g.`),
      q("Is it safe to use?", "Yes — made with food-grade / skin-safe materials where applicable and tested for general consumer use."),
    ],
    specs: [
      { k: "Weight", v: `${Math.round(p.weightKg * 1000)} g` },
      { k: "Dimensions", v: `${p.dimensionsCm.join(" × ")} cm` },
      { k: "Ships from", v: p.warehouse },
      { k: "Delivery", v: `${p.shippingDaysMin}–${p.shippingDaysMax} business days` },
      { k: "Variants", v: p.variants.map((v) => v.label).join(", ") },
    ],
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "Product",
      name: title,
      description: `${benefit}. ${p.features[1] ?? ""}`.trim(),
      sku: p.sku,
      category: p.category,
      offers: {
        "@type": "Offer",
        priceCurrency: "USD",
        price: price.toFixed(2),
        availability: "https://schema.org/InStock",
        url: `https://${storeDomain}/products/${slug}`,
        shippingDetails: { "@type": "OfferShippingDetails", deliveryTime: { "@type": "ShippingDeliveryTime", transitTime: { "@type": "QuantitativeValue", minValue: p.shippingDaysMin, maxValue: p.shippingDaysMax, unitCode: "DAY" } } },
      },
      // NOTE: no aggregateRating on purpose. Do not publish ratings you have not collected yourself.
    },
    imageAlts: [
      `${title} on a white background`,
      `${title} in use — ${p.features[0].toLowerCase()}`,
      `Close-up of ${lower} showing ${p.features[1]?.toLowerCase() ?? "detail"}`,
      `${title} size comparison`,
      `${title} packaging and contents`,
    ],
    slug,
    canonicalUrl: `https://${storeDomain}/products/${slug}`,
    collections: [p.category, p.subcategory, p.sources.includes("trending") ? "Trending Now" : "New In"],
    tags: [slug.split("-").slice(0, 3).join(" "), p.category.toLowerCase(), p.subcategory.toLowerCase(), ...f.interests.slice(0, 2).map((x) => x.toLowerCase()), "free shipping", "tiktok made me buy it"],
    related: sameCat,
    crossSell: other,
    upsell: [`${title} – 2-Pack Bundle`, `${title} + Accessory Kit`],
    keywords: {
      longTail: [`best ${lower} for ${f.interests[0].toLowerCase()}`, `${lower} that actually works`, `portable ${lower} usa`, `${lower} for small apartments`],
      question: [`does ${lower} work?`, `is ${lower} worth it?`, `how to use a ${lower}`, `what is the best ${lower}?`],
      voice: [`hey google, where can I buy a ${lower}`, `what is the best ${lower} near me`, `order a ${lower} with fast shipping`],
    },
  };
}

export function localEnrichment(p: Product, s: Settings, peers: Product[]): Enrichment {
  const h = hookHeuristic(p);
  const hook: HookAnalysis = {
    score: h.score,
    rationale: h.signals.length ? `Heuristic signals: ${h.signals.join(", ")}.` : "No strong visual hook detected; needs a creative angle.",
    firstThreeSeconds: h.signals.length
      ? `Open on the problem (${PROFILES[p.category].pains[0].toLowerCase()}), then cut to ${core(p.title).toLowerCase()} fixing it in one move.`
      : `Open on a close-up of the product doing its one job; add a bold on-screen text claim.`,
    signals: h.signals,
  };
  return { persona: localPersona(p), seo: localSeo(p, s, peers), hook, source: "template", generatedAt: new Date().toISOString() };
}

// ------------------------------------------------------------------ model contract

const str = z.string();
const arr = z.array(z.string());
export const ModelOutputSchema = z.object({
  hook: z.object({ score: z.number().min(0).max(100), rationale: str, firstThreeSeconds: str, signals: arr }),
  persona: z.object({
    summary: str, gender: str, ageRange: str, incomeRange: str, countries: arr, interests: arr,
    buyingMotivation: str, painPoints: arr, emotionalTriggers: arr, adAngles: arr,
  }),
  seo: z.object({
    productTitle: str, seoTitle: str, metaTitle: str, metaDescription: str, description: str, shortDescription: str,
    features: arr, benefits: arr,
    faq: z.array(z.object({ q: str, a: str })),
    specs: z.array(z.object({ k: str, v: str })),
    imageAlts: arr, slug: str, collections: arr, tags: arr, related: arr, crossSell: arr, upsell: arr,
    keywords: z.object({ longTail: arr, question: arr, voice: arr }),
  }),
});
export type ModelOutput = z.infer<typeof ModelOutputSchema>;

export const SYSTEM_PROMPT = `You are the merchandising brain of Arcatic Inventory, a dropshipping product-research tool.
You receive structured supplier + market data about ONE product and return ONE JSON object — no prose, no markdown fences.

Rules:
- Use only facts present in the input. Never invent certifications, medical claims, awards, review counts, or ratings.
- Hook: score 0-100 = can this product grab attention in the first 3 seconds of a short video? Reward visible transformation, problem->solution, demonstrability, novelty. Penalise commodity items.
- Persona: realistic, specific, and consistent with the product category. Countries must match the target region first.
- SEO: natural language, no keyword stuffing, no all-caps, no emojis. metaTitle <= 60 chars, metaDescription <= 155 chars. description is Markdown with H2/H3 and bullet lists.
- Do not make unverifiable claims ("#1", "clinically proven", "doctor recommended").
- FAQ answers must be consistent with the shipping window and dimensions provided.
- Keep every array to at most 8 items.

Return exactly this shape:
{"hook":{"score":0,"rationale":"","firstThreeSeconds":"","signals":[]},
"persona":{"summary":"","gender":"","ageRange":"","incomeRange":"","countries":[],"interests":[],"buyingMotivation":"","painPoints":[],"emotionalTriggers":[],"adAngles":[]},
"seo":{"productTitle":"","seoTitle":"","metaTitle":"","metaDescription":"","description":"","shortDescription":"","features":[],"benefits":[],"faq":[{"q":"","a":""}],"specs":[{"k":"","v":""}],"imageAlts":[],"slug":"","collections":[],"tags":[],"related":[],"crossSell":[],"upsell":[],"keywords":{"longTail":[],"question":[],"voice":[]}}}`;

export function productBrief(p: Product, s: Settings, peers: string[]) {
  const b = profitBreakdown(p, s);
  return {
    title: p.title,
    category: `${p.category} / ${p.subcategory}`,
    supplierFeatures: p.features,
    supplierDescription: p.description.slice(0, 600),
    targetRegion: s.targetRegion,
    expectedPriceUsd: b.expectedPrice,
    shipping: { warehouse: p.warehouse, days: `${p.shippingDaysMin}-${p.shippingDaysMax}`, tracked: p.hasTracking },
    weightKg: p.weightKg,
    dimensionsCm: p.dimensionsCm,
    variants: p.variants.map((v) => v.label),
    topComplaints: p.feedback.topComplaints,
    demand: { monthlySearchVolume: p.demand.monthlySearchVolume },
    otherProductsInCatalog: peers.slice(0, 10),
  };
}

export function mergeModelOutput(p: Product, s: Settings, peers: Product[], m: ModelOutput, model: string): Enrichment {
  const base = localSeo(p, s, peers);
  return {
    persona: m.persona,
    seo: {
      ...base,
      ...m.seo,
      // fields the model must not control
      jsonLd: base.jsonLd,
      canonicalUrl: base.canonicalUrl.replace(base.slug, m.seo.slug || base.slug),
    },
    hook: m.hook,
    source: "claude",
    model,
    generatedAt: new Date().toISOString(),
  };
}
