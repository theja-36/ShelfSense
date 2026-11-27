import type { CjProduct, Enrichment, Product, Settings } from "./types";
import { localSeo, localEnrichment } from "./enrich";
import { profitBreakdown } from "./scoring";
import { cjCopy, optionLabels } from "./pipeline/copy";
import { draftListing, type DraftContent } from "./ai/copy";
import { exportBlockers, sellingPrice } from "./pipeline/evaluate";

// Supplier-derived text is untrusted: neutralise spreadsheet formulas (=, +, -, @) so a malicious title
// cannot execute when the CSV is opened in Excel/Sheets (CSV injection). Plain numbers are left alone.
const esc = (v: unknown) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const SHOPIFY_HEADERS = [
  "Handle", "Title", "Body (HTML)", "Vendor", "Product Category", "Type", "Tags", "Published",
  "Option1 Name", "Option1 Value", "Variant SKU", "Variant Grams", "Variant Inventory Tracker",
  "Variant Inventory Qty", "Variant Inventory Policy", "Variant Fulfillment Service", "Variant Price",
  "Variant Compare At Price", "Variant Requires Shipping", "Variant Taxable", "Image Src", "Image Position",
  "Image Alt Text", "SEO Title", "SEO Description", "Status",
];

/** Minimal Markdown -> HTML for our generated descriptions (h2/h3/ul/p/**bold**). */
export function mdToHtml(md: string): string {
  const lines = md.split("\n");
  const out: string[] = [];
  let inList = false;
  const inline = (t: string) => t.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  for (const raw of lines) {
    const l = raw.trimEnd();
    if (l.startsWith("- ")) {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push(`<li>${inline(l.slice(2))}</li>`);
      continue;
    }
    if (inList) { out.push("</ul>"); inList = false; }
    if (l.startsWith("### ")) out.push(`<h3>${inline(l.slice(4))}</h3>`);
    else if (l.startsWith("## ")) out.push(`<h2>${inline(l.slice(3))}</h2>`);
    else if (l.trim()) out.push(`<p>${inline(l)}</p>`);
  }
  if (inList) out.push("</ul>");
  return out.join("");
}

/** `draft` is Claude copy the person approved (CJ products only); without it a CJ product gets its factual copy. */
export type ExportItem = { product: Product | CjProduct; enrichment?: Enrichment; draft?: DraftContent };

export function listingFor(p: CjProduct, settings: Settings, draft?: DraftContent) {
  const factual = cjCopy(p, settings);
  return draft ? draftListing(factual, draft) : factual;
}

/** Rows for one CJ product: its own price per variant, no "was" price, CJ's image links for the store to fetch. */
function cjRows(p: CjProduct, settings: Settings, handles: Set<string>, draft?: DraftContent): unknown[][] {
  if (exportBlockers(p, settings).length) return [];
  const copy = listingFor(p, settings, draft);
  const labels = optionLabels(p);
  const variants = p.variants.map((v, i) => ({ v, label: labels[i], price: sellingPrice(v.cost, settings) })).filter((x) => x.price !== null);
  if (!variants.length) return [];
  let handle = copy.slug;
  for (let i = 2; handles.has(handle); i++) handle = `${copy.slug}-${i}`;
  handles.add(handle);
  return Array.from({ length: Math.max(variants.length, p.images.length) }, (_, i) => {
    const first = i === 0;
    const x = variants[i];
    const img = p.images[i] ?? "";
    const kg = x ? (x.v.weightKg ?? p.weightKg) : null;
    return [
      handle, first ? copy.title : "", first ? mdToHtml(copy.description) : "", "", "", first ? p.subcategory : "", first ? copy.tags.join(", ") : "", first ? "FALSE" : "",
      x ? "Option" : "", x?.label ?? "", x?.v.sku ?? "", kg === null ? "" : Math.round(kg * 1000), x ? "shopify" : "",
      // unknown stock imports as 0 so the store can never sell what nobody counted
      x ? (x.v.stock ?? 0) : "", x ? "deny" : "", x ? "manual" : "",
      x ? x.price!.toFixed(2) : "", "", x ? "TRUE" : "", x ? "TRUE" : "", img, img ? i + 1 : "", img ? copy.imageAlts[i] : "",
      first ? copy.metaTitle : "", first ? copy.metaDescription : "", first ? "draft" : "",
    ];
  });
}

export function shopifyCsv(
  items: ExportItem[],
  settings: Settings,
  peers: Product[],
): string {
  const rows: string[] = [SHOPIFY_HEADERS.join(",")];
  const handles = new Set<string>();
  for (const { product: p, enrichment, draft } of items) {
    if (p.provenance === "cj-live") {
      rows.push(...cjRows(p, settings, handles, draft).map((r) => r.map(esc).join(",")));
      continue;
    }
    const e = enrichment ?? localEnrichment(p, settings, peers);
    const seo = e.seo ?? localSeo(p, settings, peers);
    const price = profitBreakdown(p, settings).expectedPrice;
    const compareAt = Math.round(price * 1.35 * 100) / 100;
    p.variants.forEach((v, i) => {
      const first = i === 0;
      const img = p.images[i]?.startsWith("http") ? p.images[i] : "";
      rows.push(
        [
          seo.slug, first ? seo.productTitle : "", first ? mdToHtml(seo.description) : "", first ? "Arcatic" : "",
          first ? p.category : "", first ? p.subcategory : "", first ? seo.tags.join(", ") : "", first ? "FALSE" : "",
          "Option", v.label, v.sku, Math.round(p.weightKg * 1000), "shopify", v.stock, "deny", "manual",
          price.toFixed(2), compareAt.toFixed(2), "TRUE", "TRUE", img, img ? i + 1 : "", img ? seo.imageAlts[i] ?? "" : "",
          first ? seo.metaTitle : "", first ? seo.metaDescription : "", first ? "draft" : "",
        ].map(esc).join(","),
      );
    });
  }
  return rows.join("\n");
}

export function downloadText(filename: string, text: string, mime = "text/plain") {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
