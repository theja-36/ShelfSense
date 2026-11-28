import { test } from "node:test";
import assert from "node:assert/strict";
import { LimitInput, askBlocker, countedMicro, dollars, draftListing, exportableDraft, parseDrafts, parseUsage, requestText, spendLevel, type AiUsage, type DraftContent } from "./copy";
import type { CjCopy } from "../pipeline/copy";
import { friendlyRpcError } from "../integrations/lifecycle";
import { shopifyFiles } from "../export";
import { catalogToProduct } from "../pipeline/map";
import { DEFAULT_SETTINGS, mergeSettings } from "../scoring";

const content: DraftContent = {
  audience: "People with small desks.", title: "Folding Desk Lamp", paragraphs: ["A lamp that folds."], bullets: ["Weighs 320 g"],
  searchTitle: "Folding desk lamp", searchDescription: "A compact lamp.", tags: ["desk lamp", "lamp, folding", "desk lamp"], imageAlt: "Folding desk lamp",
};
const base: CjCopy = { title: "Old", slug: "old-slug", description: "old", metaTitle: "old", metaDescription: "old", tags: ["old"], imageAlts: ["a", "b"], jsonLd: { "@type": "Product", name: "Old", offers: { price: "9.00" } } };
const row = { provider: "cj", supplier_product_id: "P1", request_id: "r1", content, flags: [], model: "claude-sonnet-5-5", in_exports: true, stale: false, created_at: "2026-11-27T00:00:00Z" };
const usage: AiUsage = { connection: "active", limitCents: 1000, usedMicro: 0, heldMicro: 0, reserveMicro: 150_000, hourUsed: 0, hourCap: 20, resetsAt: "2026-12-01T00:00:00Z" };

test("only an approved, unflagged, current draft is exportable", () => {
  const d = parseDrafts([row])["cj-P1"]!;
  assert.deepEqual(exportableDraft(d), content);
  assert.equal(exportableDraft({ ...d, inExports: false }), undefined);
  assert.equal(exportableDraft({ ...d, stale: true }), undefined);
  assert.equal(exportableDraft({ ...d, flags: [{ code: "shipping", field: "title", text: "free shipping" }] }), undefined);
  assert.equal(exportableDraft(undefined), undefined);
  assert.deepEqual(parseDrafts([{ ...row, content: { title: 3 } }, null]), {});
  assert.deepEqual(parseDrafts(null), {});
});

test("a draft replaces the words and keeps address, price and structure", () => {
  const out = draftListing(base, content);
  assert.equal(out.slug, "old-slug");
  assert.equal(out.title, "Folding Desk Lamp");
  assert.equal(out.description, "## Folding Desk Lamp\n\nA lamp that folds.\n\n- Weighs 320 g");
  assert.deepEqual(out.tags, ["desk lamp", "lamp  folding"]);
  assert.deepEqual(out.imageAlts, ["Folding desk lamp", "Folding desk lamp — image 2"]);
  assert.equal(out.jsonLd.name, "Folding Desk Lamp");
  assert.deepEqual(out.jsonLd.offers, { price: "9.00" });
});

test("draft text cannot add HTML or its own headings and lists to the description", () => {
  const out = draftListing(base, { ...content, title: "<script>alert(1)</script>", paragraphs: ["## <img src=x onerror=alert(1)>\n- second **bold**"], bullets: ["- <b>x</b>"] });
  assert.doesNotMatch(out.description, /<[a-z/]/i);
  assert.equal(out.description.split("\n").filter((l) => l.startsWith("## ")).length, 1);
  assert.equal(out.description.split("\n").filter((l) => l.startsWith("- ")).length, 1);
  assert.doesNotMatch(out.description, /\*\*/);
});

test("money is never shown as free", () => {
  assert.equal(dollars(0), "$0.00");
  assert.equal(dollars(500), "under $0.001");
  assert.equal(dollars(7800), "$0.008");
  assert.equal(dollars(150_000), "$0.15");
  assert.equal(dollars(10_000_000), "$10.00");
});

test("warns at 80 % and stops when another request would not fit", () => {
  assert.equal(spendLevel(usage).level, "ok");
  assert.equal(spendLevel({ ...usage, usedMicro: 7_900_000 }).level, "ok");
  assert.equal(spendLevel({ ...usage, usedMicro: 8_000_000 }).level, "near");
  assert.equal(spendLevel({ ...usage, usedMicro: 9_850_000 }).level, "near");
  assert.equal(spendLevel({ ...usage, usedMicro: 9_850_001 }).level, "stopped");
  assert.equal(spendLevel({ ...usage, usedMicro: 9_000_000, heldMicro: 900_000 }).level, "stopped");
  assert.deepEqual(spendLevel({ ...usage, limitCents: 0 }), { pct: 100, level: "stopped" });
});

test("says why the button is off", () => {
  assert.equal(askBlocker(usage, true), null);
  assert.match(askBlocker(usage, false)!.text, /Viewers/);
  assert.equal(askBlocker({ ...usage, connection: null }, true)!.link, "integrations");
  assert.match(askBlocker({ ...usage, connection: "verifying" }, true)!.text, /checked/);
  assert.equal(askBlocker({ ...usage, connection: "invalid_credentials" }, true)!.link, "integrations");
  assert.match(askBlocker({ ...usage, limitCents: 0 }, true)!.text, /\$0/);
  assert.equal(askBlocker({ ...usage, usedMicro: 10_000_000 }, true)!.link, "usage");
  assert.match(askBlocker({ ...usage, hourUsed: 20 }, true)!.text, /last hour/);
});

test("reads usage and describes requests", () => {
  assert.deepEqual(parseUsage(usage), usage);
  assert.equal(parseUsage({}), null);
  assert.match(requestText({ status: "unknown", outcome: "no_answer" }), /can’t tell whether it was billed/);
  assert.match(requestText({ status: "failed", outcome: "refused" }), /declined/);
  assert.match(requestText({ status: "failed", outcome: "billing" }), /credit/);
  assert.match(requestText({ status: "failed", outcome: "rate_limit" }), /slow down/);
  assert.match(requestText({ status: "failed", outcome: "something_new" }), /did not finish/);
  assert.equal(countedMicro({ status: "sent", charged_micro: 0, reserved_micro: 150_000 }), 150_000);
  assert.equal(countedMicro({ status: "done", charged_micro: 7800, reserved_micro: 150_000 }), 7800);
});

test("the limit is typed in dollars and kept within $0 and $100", () => {
  for (const [typed, cents] of [["0", 0], ["10", 1000], ["2.5", 250], ["0.29", 29], ["100", 10_000]] as const) assert.equal(LimitInput.parse(typed), cents);
  for (const typed of ["", "-1", "100.01", "1000", "1e2", "ten", "1.234"]) assert.equal(LimitInput.safeParse(typed).success, false, typed);
});

test("database refusals read as plain sentences", () => {
  const say = (message: string, code = "55000", action: "ai_write" | "ai_use" | "ai_limit" = "ai_write") => friendlyRpcError({ message, code }, action);
  assert.match(say("ai_not_connected"), /Anthropic key/);
  assert.match(say("ai_month_limit", "54000"), /limit/);
  assert.match(say("ai_hour_cap", "54000"), /hour/);
  assert.match(say("product_unavailable"), /can’t be written about/);
  assert.match(say("draft_changed", "55000", "ai_use"), /replaced/);
  assert.match(say("draft_flagged", "55000", "ai_use"), /warnings/);
  assert.match(say("draft_stale", "55000", "ai_use"), /changed/);
  assert.match(say("x", "22023", "ai_limit"), /\$0 to \$100/);
  assert.match(say("x", "42501", "ai_limit"), /admins/);
  assert.match(say("secret internal detail", "XX000"), /our side/);
});

test("the Shopify file uses an approved draft and the factual copy otherwise", () => {
  const product = catalogToProduct({
    provider: "cj", supplier_product_id: "P1", sku: "SPU-1", title: "Desk Cable Organiser", availability: "active", image_urls: ["https://img.example/a.jpg"], currency: "USD", weight_g: 320, hydrated_at: "2026-11-27T10:00:00Z",
    variants: [{ vid: "V1", sku: "SKU-1", key: "Black", price: 4, weightG: 300, stock: { US: 12 } }],
  })!;
  const settings = mergeSettings({ cj: { ...DEFAULT_SETTINGS.cj, shippingCost: 3 } });
  const factual = shopifyFiles([{ product }], settings, []).withStock;
  const drafted = shopifyFiles([{ product, draft: { ...content, title: "=CMD() Tidy Organiser", paragraphs: ["Written by Claude."] } }], settings, []).withStock;
  assert.doesNotMatch(factual, /Written by Claude/);
  assert.match(drafted, /<p>Written by Claude\.<\/p>/);
  assert.match(drafted, /,'=CMD\(\) Tidy Organiser,/);
  assert.equal(drafted.split("\n")[1]!.split(",")[0], factual.split("\n")[1]!.split(",")[0]);   // same address
});
