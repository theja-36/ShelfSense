import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { CATALOG } from "../seed";
import { DEFAULT_SETTINGS, evaluate, mergeSettings } from "../scoring";
import { localEnrichment } from "../enrich";
import { shopifyFiles } from "../export";
import { catalogToProduct, catalogToProducts, mapCategory } from "./map";
import { cjLogistics, cjPricing, cjProfit, cjRules, evaluateCj, exportBlockers, sellingPrice } from "./evaluate";
import { cjCopy, jsonLdSnippet, optionLabels } from "./copy";
import type { CjProduct, Settings } from "../types";

const variant = (over: Record<string, unknown> = {}) => ({ vid: "V1", sku: "SKU-1", key: "Black", price: 4, weightG: 300, lengthMm: 100, widthMm: 80, heightMm: 40, stock: { US: 12, CN: 100 }, ...over });
const row = (over: Record<string, unknown> = {}) => ({
  provider: "cj", supplier_product_id: "P1", sku: "SPU-1", title: "Desk Cable Organiser", category_path: "Consumer Electronics > Accessories", description_text: "A tidy desk. Free returns forever. Tracked shipping.",
  weight_g: 320, package_weight_g: 400, image_urls: ["https://img.example/a.jpg", "http://insecure.example/b.jpg", "https://img.example/c.jpg"], supplier_name: "Acme", listed_count: 7,
  delivery_min: 5, delivery_max: 9, availability: "active", currency: "USD", hydrated_at: "2026-11-27T10:00:00Z",
  variants: [variant(), variant({ vid: "V2", sku: "SKU-2", key: "White", price: 6, weightG: 310, stock: { US: 3 } })],
  ...over,
});
const product = (over: Record<string, unknown> = {}): CjProduct => catalogToProduct(row(over))!;
const settings = (cj: Partial<Settings["cj"]> = { shippingCost: 3 }): Settings => mergeSettings({ cj: { ...DEFAULT_SETTINGS.cj, ...cj } });

// ------------------------------------------------------------------ mapper

test("a catalog row maps to what CJ sent, and nothing else", () => {
  const p = product();
  assert.equal(p.id, "cj-P1"); assert.equal(p.provenance, "cj-live");
  assert.equal(p.cost, 4); assert.equal(p.costMax, 6);
  assert.deepEqual(p.stockByCountry, { US: 15, CN: 100 }); assert.equal(p.inventory, 115);
  assert.equal(p.weightKg, 0.32); assert.deepEqual(p.dimensionsCm, [10, 8, 4]);
  assert.deepEqual(p.images, ["https://img.example/a.jpg", "https://img.example/c.jpg"]);
  assert.equal(p.category, "Tech Accessories"); assert.equal(p.subcategory, "Accessories");
  assert.deepEqual(p.variants.map((v) => [v.label, v.cost, v.stock, v.weightKg]), [["Black", 4, 112, 0.3], ["White", 6, 3, 0.31]]);
  for (const invented of ["market", "ads", "demand", "social", "feedback", "supplierRating", "supplierYears", "previousPrice", "discountPct", "shippingCost", "hasTracking", "wishlisted", "features"])
    assert.equal(invented in p, false, invented);
});
test("what is missing stays unknown", () => {
  const p = catalogToProduct({ provider: "cj", supplier_product_id: "P9", title: "Bare", availability: "active" })!;
  for (const k of ["cost", "costMax", "inventory", "weightKg", "dimensionsCm", "deliveryMin", "deliveryMax", "supplier", "listedCount"] as const) assert.equal(p[k], null, k);
  assert.deepEqual(p.images, []); assert.deepEqual(p.variants, []); assert.equal(p.category, "Other");
});
test("a stock total is never a false zero", () => {
  const stock = (...s: Record<string, unknown>[]) => product({ variants: s.map((x, i) => variant({ vid: `V${i}`, stock: x })) }).inventory;
  assert.equal(stock({ US: null }), null);
  assert.equal(stock({ US: 0 }, { US: null }), null);
  assert.equal(stock({ US: 0 }, { CN: 0 }), 0);
  assert.equal(stock({ US: 5 }, { US: null }), 5);
  assert.equal(stock({}), null);
});
test("junk is dropped, not believed", () => {
  assert.equal(catalogToProduct(null), null);
  assert.equal(catalogToProduct(row({ provider: "cj", supplier_product_id: "../x" })), null);
  assert.equal(catalogToProduct(row({ title: "  " })), null);
  assert.equal(catalogToProducts([row(), 7, row({ provider: "cj", supplier_product_id: null })]).length, 1);
  assert.equal(catalogToProducts({}).length, 0);
  const p = product({ availability: "who-knows", weight_g: -5, delivery_min: "5", delivery_max: NaN, variants: [variant({ price: -1, weightG: 0, stock: { US: -3, "x<y": 9 } }), "nope", variant({ vid: "bad id" })] });
  assert.equal(p.availability, "unavailable"); assert.equal(p.deliveryMin, null); assert.equal(p.deliveryMax, null);
  assert.equal(p.variants.length, 1); assert.equal(p.cost, null); assert.equal(p.weightKg, null); assert.deepEqual(p.stockByCountry, { US: null });
});
test("categories map by whole idea, and the rest is Other", () => {
  for (const [path, want] of [["Pet Supplies > Dog > Toys", "Pet Supplies"], ["Home, Garden & Furniture > Kitchen, Dining & Bar", "Kitchen Gadgets"], ["Toys, Kids & Babies", "Baby & Kids"],
    ["Automobiles & Motorcycles > Interior", "Car Accessories"], ["Health, Beauty & Hair > Skin Care", "Beauty & Personal Care"], ["Home Improvement > Lights & Lighting", "Home Decor & Lighting"],
    ["Home Improvement > Hardware", "Home & Cleaning"], ["Women's Clothing > Dresses", "Other"], ["Jewelry & Watches", "Other"], ["Carpets", "Other"], ["", "Other"]] as const)
    assert.equal(mapCategory(path), want, path);
});

// ------------------------------------------------------------------ evaluation

test("no CJ product gets an overall score or is shortlisted", () => {
  const e = evaluateCj(product(), settings());
  assert.equal(e.stage, "review"); assert.equal(e.overall, null);
  assert.deepEqual(Object.keys(e.scores!), ["hook", "logistics"]);
});
test("unknown values warn; they neither pass silently nor reject", () => {
  const p = catalogToProduct({ provider: "cj", supplier_product_id: "P9", title: "Bare thing", availability: "active", image_urls: ["https://img.example/a.jpg"] })!;
  const e = evaluateCj(p, settings());
  assert.equal(e.stage, "review");
  for (const id of ["stock", "supplier", "shipping", "weight", "tracking", "price"]) assert.equal(e.rules.find((r) => r.id === id)?.severity, "warn", id);
  assert.equal(e.profit, null); assert.equal(e.scores!.logistics, null);
});
test("known failures reject", () => {
  const failing = (over: Record<string, unknown>) => evaluateCj(product(over), settings()).rules.filter((r) => !r.passed).map((r) => r.id);
  assert.deepEqual(failing({ availability: "offline" }), ["available"]);
  assert.deepEqual(failing({ variants: [variant({ stock: { US: 0 } })] }), ["stock"]);
  assert.deepEqual(failing({ image_urls: [] }), ["images"]);
  assert.deepEqual(failing({ delivery_min: 20, delivery_max: 30 }), ["shipping"]);
  assert.deepEqual(failing({ weight_g: 5000 }), ["weight"]);
  const rejected = evaluateCj(product({ availability: "offline" }), settings());
  assert.equal(rejected.stage, "rejected"); assert.equal(rejected.scores, null); assert.equal(rejected.profit, null);
});
test("word lists match whole words", () => {
  const flagged = (title: string, description = "") => cjRules(product({ title, description_text: description, category_path: "" }), settings()).filter((r) => !r.passed).map((r) => r.id);
  for (const fine of ["Memory Foam Pillow", "Spill-proof Travel Mug", "Pineapple Corer", "Verbose Notebook", "Ammonia-free Glass Wipe"]) assert.deepEqual(flagged(fine), [], fine);
  assert.deepEqual(flagged("Diet Pills Organiser"), ["restricted"]);
  assert.deepEqual(flagged("Slimming Tea"), ["restricted"]);
  assert.deepEqual(flagged("Stand for Apple Watch"), ["trademark"]);
  assert.deepEqual(flagged("Desk Stand", "Fits all iPhones"), ["trademark"]);
  assert.deepEqual(flagged("Desk Stand", "Compatible with most tablets"), []);
  assert.deepEqual(flagged("Stand compatible with tablets"), ["trademark"]);
});
test("price is (CJ price + your shipping) x your multiplier, and only once you typed shipping", () => {
  assert.equal(sellingPrice(4, settings()), 21);
  assert.equal(sellingPrice(4, settings({ shippingCost: 3, priceMultiplier: 2 })), 14);
  assert.equal(sellingPrice(4, settings({ shippingCost: 0 })), 12);
  assert.equal(sellingPrice(4, DEFAULT_SETTINGS), null);
  assert.equal(sellingPrice(null, settings()), null);
  assert.equal(DEFAULT_SETTINGS.cj.shippingCost, null);
  for (const bad of [-1, 501, NaN, "3" as unknown as number]) assert.equal(cjPricing(settings({ shippingCost: bad })).shippingCost, null, String(bad));
  for (const bad of [0, 0.5, 21, NaN]) assert.equal(cjPricing(settings({ priceMultiplier: bad })).priceMultiplier, 3, String(bad));
  assert.deepEqual(cjPricing({ ...DEFAULT_SETTINGS, cj: undefined as never }), { shippingCost: null, priceMultiplier: 3 });
});
test("profit adds up", () => {
  const pf = cjProfit(4, settings())!;
  assert.equal(pf.expectedPrice, 21); assert.equal(pf.cost, 4); assert.equal(pf.shipping, 3);
  assert.ok(Math.abs(pf.unitProfit - (21 - 4 - 3 - 21 * 0.25 - (21 * 0.029 + 0.3) - 21 * 0.04)) < 1e-9);
  assert.equal(cjProfit(4, DEFAULT_SETTINGS), null);
});
test("logistics uses only what is known", () => {
  assert.equal(cjLogistics(product({ delivery_min: null, delivery_max: null, variants: [] }), settings()), null);
  const cn = cjLogistics(product({ delivery_min: null, delivery_max: null, variants: [variant({ stock: { CN: 5 } })] }), settings())!;
  assert.equal(cn.score, 25); assert.equal(cn.drivers.length, 1);
  assert.equal(cjLogistics(product({ delivery_min: null, delivery_max: null }), settings())!.score, 100);
  assert.equal(cjLogistics(product({ delivery_min: 4, delivery_max: 4, variants: [] }), settings())!.score, 100);
  const eu = { ...settings(), targetRegion: "EU" as const };
  assert.equal(cjLogistics(product({ delivery_min: null, delivery_max: null, variants: [variant({ stock: { DE: 1 } })] }), eu)!.score, 100);
});
test("export blockers say why", () => {
  assert.deepEqual(exportBlockers(product(), settings()), []);
  assert.deepEqual(exportBlockers(product(), DEFAULT_SETTINGS), ["Enter your shipping cost in the Scoring lab"]);
  assert.match(exportBlockers(product({ availability: "unavailable" }), settings()).join(), /unavailable/);
  assert.match(exportBlockers(product({ currency: "EUR" }), settings()).join(), /not USD/);
  assert.match(exportBlockers(product({ variants: [] }), settings()).join(), /no price/);
  const p = product();
  assert.deepEqual(exportBlockers({ ...p, variants: p.variants.map((v) => ({ ...v, cost: null })) }, settings()), ["CJ sent no priced option"]);
});

// ------------------------------------------------------------------ copy and export

const CLAIMS = /return|refund|shipping|ships|delivery|tracked|tracking|free|safe|tested|certified|guarantee|in the box|in stock|InStock|tiktok|rating|was \$/i;

test("listing copy makes no claim the platform has not verified", () => {
  const c = cjCopy(product(), settings());
  assert.doesNotMatch(JSON.stringify(c), CLAIMS);
  assert.match(c.description, /\*\*Weight:\*\* 320 g/); assert.match(c.description, /\*\*Size:\*\* 10 × 8 × 4 cm/); assert.match(c.description, /\*\*Options:\*\* Black, White/);
  assert.doesNotMatch(c.description, /tidy desk/);                      // the supplier's description is not copied
  assert.equal("offers" in cjCopy(product(), DEFAULT_SETTINGS).jsonLd, false);
  const bare = cjCopy(catalogToProduct({ provider: "cj", supplier_product_id: "P9", title: "Bare thing", availability: "active" })!, settings());
  assert.equal(bare.description, "## Bare thing"); assert.deepEqual(bare.tags, []);
});
test("supplier text cannot become markup", () => {
  const evil = product({ title: `Stand <img src=x onerror=alert(1)> </script><script>alert(2)</script>`, variants: [variant({ key: "<b>Red</b>" }), variant({ vid: "V2", key: "Blue" })] });
  const c = cjCopy(evil, settings());
  assert.doesNotMatch(c.description, /<[a-z/]/i);
  const snippet = jsonLdSnippet(c.jsonLd);
  assert.equal(snippet.match(/<\/script>/g)?.length, 1);
  assert.doesNotMatch(snippet.slice(snippet.indexOf("\n"), snippet.lastIndexOf("\n")), /</);
  const csv = shopifyFiles([{ product: evil }], settings(), []).withStock;
  const body = parseCsv(csv)[1]["Body (HTML)"];
  assert.doesNotMatch(body, /<(img|script|b)\b/i); assert.match(body, /&lt;b&gt;Red/);
});

function parseCsv(csv: string): Record<string, string>[] {
  const rows: string[][] = [[]];
  let cell = "", quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i];
    if (quoted) { if (c === '"' && csv[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ",") { rows.at(-1)!.push(cell); cell = ""; }
    else if (c === "\n") { rows.at(-1)!.push(cell); cell = ""; rows.push([]); }
    else cell += c;
  }
  rows.at(-1)!.push(cell);
  const [head, ...body] = rows;
  // header row is returned as index 0 so that data rows are 1-based like the file
  return [Object.fromEntries(head.map((h) => [h, h])), ...body.map((r) => { assert.equal(r.length, head.length); return Object.fromEntries(head.map((h, i) => [h, r[i]])); })];
}

test("the store file has real figures per variant and no invented ones", () => {
  const three = product({ image_urls: ["https://img.example/a.jpg", "https://img.example/b.jpg", "https://img.example/c.jpg"], variants: [variant(), variant({ vid: "V2", sku: "SKU-2", key: "White", price: 6, weightG: null, stock: { US: 0 } })] });
  const files = shopifyFiles([{ product: three }], settings(), []);
  assert.equal(files.withoutStock, "");
  const [, a, b, c, ...rest] = parseCsv(files.withStock);
  assert.equal(rest.length, 0);
  assert.deepEqual([a["Variant SKU"], a["Variant Price"], a["Variant Grams"], a["Variant Inventory Qty"], a["Option1 Value"]], ["SKU-1", "21.00", "300", "112", "Black"]);
  // a reported 0 is a real 0
  assert.deepEqual([b["Variant SKU"], b["Variant Price"], b["Variant Grams"], b["Variant Inventory Qty"], b["Variant Inventory Policy"]], ["SKU-2", "27.00", "320", "0", "deny"]);
  assert.deepEqual([c["Variant SKU"], c["Variant Price"], c["Title"], c["Image Src"], c["Image Position"]], ["", "", "", "https://img.example/c.jpg", "3"]);
  for (const r of [a, b, c]) assert.equal(r["Variant Compare At Price"], "");
  assert.equal(a.Status, "draft"); assert.equal(a.Published, "FALSE"); assert.equal(a.Vendor, "");
  assert.equal(c.Handle, a.Handle);
});
test("unknown stock is never written: the product goes in a file with no inventory columns", () => {
  const inventory = ["Variant Inventory Tracker", "Variant Inventory Qty", "Variant Inventory Policy", "Variant Fulfillment Service"];
  const known = product({ provider: "cj", supplier_product_id: "KNOWN-1" });
  // nothing reported; one variant not reported; 0 in one country and no figure for another
  for (const stock of [[{}, {}], [{ US: 5 }, { US: null }], [{ US: 5 }, { US: 0, CN: null }]]) {
    const unsure = product({ provider: "cj", supplier_product_id: "UNSURE-1", variants: stock.map((s, i) => variant({ vid: `V${i}`, sku: `ZZ-${i}`, stock: s })) });
    const files = shopifyFiles([{ product: known }, { product: unsure }], settings(), []);
    assert.doesNotMatch(files.withStock, /ZZ-\d/);
    const rows = parseCsv(files.withoutStock);
    assert.deepEqual(rows.slice(1).map((r) => r["Variant SKU"]).filter(Boolean), ["ZZ-0", "ZZ-1"]);
    for (const column of inventory) assert.equal(column in rows[0]!, false, column);
    assert.equal(rows[1]!.Status, "draft"); assert.equal(rows[1]!.Published, "FALSE");
    assert.equal(rows[1]!["Variant Price"], "21.00");
    // both files together never reuse a product address
    assert.notEqual(rows[1]!.Handle, parseCsv(files.withStock)[1]!.Handle);
  }
});
test("a variant that is not exported does not decide the file", () => {
  const p = product({ variants: [variant({ price: null, sku: "NOPRICE", stock: {} }), variant({ vid: "V2", sku: "SKU-2" })] });
  const files = shopifyFiles([{ product: p }], settings(), []);
  assert.equal(files.withoutStock, "");
  assert.deepEqual(parseCsv(files.withStock).slice(1).map((r) => r["Variant SKU"]).filter(Boolean), ["SKU-2"]);
});
test("blocked products are not in either file", () => {
  const none = { withStock: "", withoutStock: "" };
  assert.deepEqual(shopifyFiles([{ product: product() }], DEFAULT_SETTINGS, []), none);
  assert.deepEqual(shopifyFiles([{ product: product({ availability: "offline" }) }], settings(), []), none);
  assert.deepEqual(shopifyFiles([{ product: product({ variants: [variant({ price: null })] }) }], settings(), []), none);
});
test("formulas are neutralised, and names never collide", () => {
  const f = product({ title: "=HYPERLINK(\"http://x\")" });
  assert.equal(parseCsv(shopifyFiles([{ product: f }], settings(), []).withStock)[1].Title, "'=HYPERLINK(\"http://x\")");
  assert.deepEqual(optionLabels(product({ variants: [variant(), variant({ vid: "V2" }), variant({ vid: "V3", key: "black" })] })), ["Black", "Black (2)", "black (3)"]);
  const handles = parseCsv(shopifyFiles([{ product: product({ provider: "cj", supplier_product_id: "AAAA-0123456789" }) }, { product: product({ provider: "cj", supplier_product_id: "BBBB-0123456789" }) }], settings(), []).withStock).slice(1).filter((r) => r.Title).map((r) => r.Handle);
  assert.equal(new Set(handles).size, 2, handles.join());
});

// ------------------------------------------------------------------ the demo catalog must not move

test("demo scores, copy and store file are exactly what they were before S5c", () => {
  const h = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
  assert.equal(h(CATALOG.map((p) => evaluate(p, DEFAULT_SETTINGS))), "b803edba87a954d95957bb6715b5ea777f5edf95d79b1956d58248478d114d0f");
  assert.equal(h(CATALOG.map((p) => ({ ...localEnrichment(p, DEFAULT_SETTINGS, CATALOG), generatedAt: "" }))), "285011e49591da309f0e2dd31c24db2b6edd1a3a1b642eb8750f02797be99b4e");
  assert.equal(h(shopifyFiles(CATALOG.map((p) => ({ product: p })), DEFAULT_SETTINGS, CATALOG).withStock), "ee598ee954d8c334cdacd1769449d7342789fbd283eecd40f581d764c0b6e8ce");
});
