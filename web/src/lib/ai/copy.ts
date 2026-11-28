import { z } from "zod";
import { productIdFor } from "../suppliers/registry";
import { escapeHtml, type CjCopy } from "../pipeline/copy";

/**
 * Claude copy for CJ products: what the database returns, how a draft becomes a listing, and what the person is told.
 * Pure. Draft text was written by a model from supplier text, so it is treated as untrusted wherever it is turned into HTML.
 */

const Content = z.object({
  audience: z.string(),
  title: z.string().min(1),
  paragraphs: z.array(z.string()),
  bullets: z.array(z.string()),
  searchTitle: z.string(),
  searchDescription: z.string(),
  tags: z.array(z.string()),
  imageAlt: z.string(),
});
export type DraftContent = z.infer<typeof Content>;

const DraftRow = z.object({
  provider: z.string(), supplier_product_id: z.string(), request_id: z.string(), content: Content, flags: z.array(z.object({ code: z.string(), field: z.string(), text: z.string() })),
  model: z.string(), in_exports: z.boolean(), stale: z.boolean(), created_at: z.string(),
});
export interface AiDraft {
  provider: string; pid: string; requestId: string; content: DraftContent; flags: { code: string; field: string; text: string }[];
  model: string; inExports: boolean; stale: boolean; createdAt: string;
}

/** Rows of `ai_copy_drafts`, keyed by product id (supplier and its own id). A row that is not shaped like a draft is left out. */
export function parseDrafts(rows: unknown): Record<string, AiDraft> {
  const out: Record<string, AiDraft> = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const r = DraftRow.safeParse(row);
    if (!r.success) continue;
    const d = r.data;
    out[productIdFor(d.provider, d.supplier_product_id)] = { provider: d.provider, pid: d.supplier_product_id, requestId: d.request_id, content: d.content, flags: d.flags, model: d.model, inExports: d.in_exports, stale: d.stale, createdAt: d.created_at };
  }
  return out;
}

/** The draft that may go into files: approved, free of warnings, and still matching the product. */
export const exportableDraft = (d: AiDraft | undefined): DraftContent | undefined => (d && d.inExports && !d.stale && d.flags.length === 0 ? d.content : undefined);

// A line must stay a line: no heading, list or emphasis markers of our small Markdown, and no raw HTML.
const md = (s: string) => escapeHtml(s.replace(/\s+/g, " ").trim().replace(/^(?:[#>*\-]+\s*)+/, "").replace(/\*\*/g, ""));

/** Claude's words in place of the factual ones. Address, price and structured data stay as the factual copy has them. */
export function draftListing(base: CjCopy, d: DraftContent): CjCopy {
  const bullets = d.bullets.map(md).filter(Boolean);
  const description = [`## ${md(d.title)}`, ...d.paragraphs.map(md).filter(Boolean), ...(bullets.length ? [bullets.map((b) => `- ${b}`).join("\n")] : [])].join("\n\n");
  return {
    ...base,
    title: d.title,
    description,
    metaTitle: d.searchTitle,
    metaDescription: d.searchDescription,
    tags: [...new Set(d.tags.map((t) => t.replace(/,/g, " ").trim()).filter(Boolean))],
    imageAlts: base.imageAlts.map((_, i) => (i ? `${d.imageAlt} — image ${i + 1}` : d.imageAlt)),
    jsonLd: { ...base.jsonLd, name: d.title },
  };
}

const Usage = z.object({
  connection: z.string().nullable(), limitCents: z.number(), usedMicro: z.number(), heldMicro: z.number(),
  reserveMicro: z.number(), hourUsed: z.number(), hourCap: z.number(), resetsAt: z.string(),
});
export type AiUsage = z.infer<typeof Usage>;
export const parseUsage = (v: unknown): AiUsage | null => { const r = Usage.safeParse(v); return r.success ? r.data : null; };

/** Millionths of a dollar as money. Small amounts keep a third decimal so a request never reads as free. */
export function dollars(micro: number): string {
  const d = micro / 1_000_000;
  if (d > 0 && d < 0.001) return "under $0.001";
  return `$${d.toFixed(d > 0 && d < 0.1 ? 3 : 2)}`;
}

export const ESTIMATE_TEXT = "usually under $0.04";

export type Level = "ok" | "near" | "stopped";
export function spendLevel(u: AiUsage): { pct: number; level: Level } {
  const limit = u.limitCents * 10_000;
  const taken = u.usedMicro + u.heldMicro;
  const pct = limit > 0 ? Math.min(100, Math.round((taken / limit) * 100)) : 100;
  // stopped = the next request would not fit, which happens a little before 100 %
  const level: Level = taken + u.reserveMicro > limit ? "stopped" : pct >= 80 ? "near" : "ok";
  return { pct, level };
}

/** Why the button is off, or null. The database makes the same decisions again. */
export function askBlocker(u: AiUsage, canWrite: boolean): { text: string; link?: "integrations" | "usage" } | null {
  if (!canWrite) return { text: "Viewers can read drafts but cannot ask for them." };
  if (u.connection === null) return { text: "Connect your own Anthropic API key to use this.", link: "integrations" };
  if (u.connection === "verifying" || u.connection === "pending") return { text: "Your Anthropic key is still being checked." };
  if (u.connection !== "active") return { text: "Your Anthropic key needs attention before it can be used.", link: "integrations" };
  if (u.limitCents === 0) return { text: "The monthly limit for Claude is set to $0.", link: "usage" };
  if (spendLevel(u).level === "stopped") return { text: `The monthly limit leaves no room for another request (up to ${dollars(u.reserveMicro)} is held for each).`, link: "usage" };
  if (u.hourUsed >= u.hourCap) return { text: `You have asked ${u.hourCap} times in the last hour. Try again later.` };
  return null;
}

/** The admin's monthly limit, typed in dollars, as cents. The database checks the same range. */
export const MAX_LIMIT_CENTS = 10_000;
export const LimitInput = z.string().trim().regex(/^\d{1,3}(\.\d{1,2})?$/).transform((v) => Math.round(Number(v) * 100)).pipe(z.number().max(MAX_LIMIT_CENTS));

export interface AiRequestRow { id: string; provider: string; supplier_product_id: string; status: string; outcome: string | null; charged_micro: number; reserved_micro: number; input_tokens: number | null; output_tokens: number | null; created_at: string }

const OUTCOME: Record<string, string> = {
  refused: "Claude declined to write copy for this product.",
  truncated: "Claude’s answer was cut off, so nothing was saved.",
  unreadable: "Claude’s answer was not a complete listing, so nothing was saved.",
  invalid_credentials: "Anthropic rejected your key. Replace it under Integrations.",
  permission_denied: "Anthropic did not allow this key to be used. Check it under Integrations.",
  billing: "Anthropic reports a billing problem, such as no credit left. Fix it in your Anthropic Console, then check the key under Integrations.",
  rate_limit: "Anthropic kept asking us to slow down, so we gave up. Try again later.",
  anthropic_unavailable: "Anthropic could not be reached. Try again later.",
  request_rejected: "Anthropic did not accept the request.",
  product_unavailable: "The product left the pipeline before it could be written.",
  too_large: "This product has too much text to send to Claude.",
  not_configured: "The sync engine is not set up to reach Anthropic.",
  no_secret: "No stored key was found. Enter your API key again.",
  cancelled: "Cancelled because the Anthropic connection changed.",
  not_sent: "Nothing was sent to Anthropic.",
  ok: "The draft was not kept: the product left the pipeline or the connection changed while Claude was writing.",
};
/** For requests that ended with no known answer: Anthropic may or may not have billed them. */
const UNKNOWN = "We did not get Anthropic’s answer, so we can’t tell whether it was billed. It is counted at the most it could have cost.";

export function requestText(r: Pick<AiRequestRow, "status" | "outcome">): string {
  switch (r.status) {
    case "reserved": return "Waiting for the sync engine";
    case "sent": return "Claude is writing";
    case "done": return "Draft written";
    case "unknown": return UNKNOWN;
    case "cancelled": return OUTCOME[r.outcome ?? ""] ?? OUTCOME.cancelled!;
    default: return OUTCOME[r.outcome ?? ""] ?? "Writing did not finish.";
  }
}
export const isOpen = (status: string) => status === "reserved" || status === "sent";
/** What a request counts against the month: the hold while open, the charge afterwards. */
export const countedMicro = (r: Pick<AiRequestRow, "status" | "charged_micro" | "reserved_micro">) => (isOpen(r.status) ? r.reserved_micro : r.charged_micro);

export const FLAG_TEXT: Record<string, string> = {
  shipping: "Says something about shipping or stock",
  returns: "Says something about returns or guarantees",
  safety: "Makes a safety, testing or environmental claim",
  health: "Makes a health claim",
  popularity: "Claims popularity, quality or urgency, or states a price",
  number: "Uses a number that is not in the product’s details",
  link: "Contains a link or address",
  markup: "Contains code or formatting marks",
  brand: "Names a brand or suggests an imitation",
};
