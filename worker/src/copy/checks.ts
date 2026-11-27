import type { Draft, Facts } from "./prompt.js";

/**
 * Looks for what a listing written from five facts cannot honestly say. A draft with any warning cannot be used in
 * exports. These are word lists: they catch the common wordings, not every possible claim, so a person still reads the
 * draft before using it.
 */
export type FlagCode = "shipping" | "returns" | "safety" | "health" | "popularity" | "number" | "link" | "markup" | "brand";
export interface Flag { code: FlagCode; field: string; text: string }

const words = (source: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${source})(?![\\p{L}\\p{N}])`, "iu");

// brand and imitation wording: the same lists the web app uses to block exports (src/lib/scoring.ts; a test keeps them equal)
export const TRADEMARKS = /(airpods|airtag|dyson|apple|iphone|samsung|nike|adidas|gucci|louis vuitton|lv\b|rolex|stanley|yeti|owala|lego|disney|pokemon|nintendo|sony|bose|jbl|ray-?ban|oakley|shark ninja|ninja\b|cricut|hydro ?flask|crocs)/i;
export const COUNTERFEIT_PHRASE = /(\b\w+[- ]style\b.*\b(airpods|dyson|apple|samsung|sony)\b|\b(compatible with|inspired by|like a|1:1|replica|dupe)\b)/i;

const RULES: [FlagCode, RegExp][] = [
  ["shipping", words("free shipping|shipping|shipped|ships (?:from|within|in|to|worldwide|fast)|deliver(?:y|ies|ed|s)?|dispatch(?:ed|es)?|tracking|tracked|arrives?|arriving|in stock|sold out|restock(?:ed)?|warehouse|postage")],
  ["returns", words("returns?|refunds?|refundable|warrant(?:y|ies|ied)|guarantee[ds]?|money[- ]back|risk[- ]free|replacements? (?:policy|guarantee)|customer (?:service|support)|support team")],
  ["safety", words("safe|safely|safety|non[- ]?toxic|toxin[- ]free|bpa|food[- ]grade|certified|certification|approved|fda|rohs|lab[- ]tested|tested|child[- ]?proof|baby[- ]safe|pet[- ]safe|fire[- ]?proof|flame[- ]retardant|water[- ]?proof|water[- ]resistant|shock[- ]?proof|unbreakable|explosion[- ]proof|hypo[- ]?allergenic|anti[- ]?bacterial|anti[- ]?microbial|eco[- ]friendly|environmentally friendly|biodegradable|organic|sustainable")],
  ["health", words("health(?:y|ier)?|heals?|healing|cures?|cured|treats|treatments?|therapy|therapeutic|pain relief|relie(?:f|ves?|ving)|anxiety|stress[- ]relie(?:f|ving)|sleep better|better sleep|posture correct\\w*|weight loss|slimming|medical|doctor|clinically|dermatolog\\w*|detox|circulation|immun(?:e|ity)")],
  ["popularity", words("best[- ]?sell(?:er|ers|ing)|the best|number one|popular|trending|viral|loved by|favou?rite (?:of|among)|thousands|millions|customers? (?:love|say|agree)|top[- ]rated|highly rated|five[- ]star|5[- ]star|reviews?|award[- ]winning|top choice|limited (?:time|stock|edition|offer)|hurry|selling fast|don['’]t miss|on sale|sale price|discount(?:ed)?|clearance|bargain|lowest price|cheap(?:est)?|premium quality|highest quality")],
];
const SYMBOL_RULES: [FlagCode, RegExp][] = [
  ["popularity", /#\s?1(?!\d)|\d\s?% off|[$€£¥₹]\s?\d/i],
  ["link", /https?:|www\.|[\p{L}\p{N}-]+\.(?:com|net|org|io|co|shop|store|info|biz|cn|uk|ru|xyz|top)(?![\p{L}\p{N}])|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+/iu],
  ["markup", /[<>{}`\\|]|\[[^\]]*\]\(|&#?\w+;|\*\*|__|javascript:|^\s*[=+@]/i],
];

const NUMBER = /\p{Nd}+(?:[.,]\p{Nd}+)*/gu;
const value = (token: string) => Number(token.replace(/,(?=\d{3}(?!\d))/g, "").replace(",", "."));

function allowedNumbers(f: Facts): Set<number> {
  const text = [f.title, f.category, ...f.options, f.weightGrams ?? "", ...(f.sizeCm ?? [])].join(" ");
  return new Set((text.match(NUMBER) ?? []).map(value));
}

/** The published fields. The audience note is for the seller only and is checked for links and code alone. */
export function checkDraft(draft: Draft, facts: Facts): Flag[] {
  const allowed = allowedNumbers(facts);
  const published: [string, string][] = [
    ["title", draft.title],
    ...draft.paragraphs.map((p): [string, string] => ["description", p]),
    ...draft.bullets.map((p): [string, string] => ["description", p]),
    ["search title", draft.searchTitle],
    ["search description", draft.searchDescription],
    ...draft.tags.map((t): [string, string] => ["tags", t]),
    ["image text", draft.imageAlt],
  ];
  const flags: Flag[] = [];
  const seen = new Set<string>();
  const add = (code: FlagCode, field: string, text: string) => {
    const f = { code, field, text: text.trim().slice(0, 40) };
    const key = `${code}|${field}|${f.text.toLowerCase()}`;
    if (!seen.has(key) && flags.length < 40) { seen.add(key); flags.push(f); }
  };
  for (const [field, text] of published) {
    // compatibility forms (full-width letters and digits, ligatures) would otherwise slip past the lists
    const t = text.normalize("NFKC");
    for (const [code, re] of [...RULES, ...SYMBOL_RULES]) for (const m of t.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))) add(code, field, m[0]);
    const brand = t.match(words(TRADEMARKS.source))?.[0] ?? t.match(COUNTERFEIT_PHRASE)?.[0];
    if (brand) add("brand", field, brand);
    for (const token of t.match(NUMBER) ?? []) if (!allowed.has(value(token))) add("number", field, token);
  }
  for (const [code, re] of SYMBOL_RULES) {
    if (code !== "link" && code !== "markup") continue;
    const m = draft.audience.normalize("NFKC").match(re);
    if (m) add(code, "audience", m[0]);
  }
  return flags;
}
