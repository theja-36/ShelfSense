import type { CjProduct, Settings } from "../types";
import { sellingPrice } from "./evaluate";

/**
 * Listing text for CJ products. It states only facts the catalog holds (name, options, weight, size). No shipping, tracking,
 * returns, safety, box-contents, popularity or "was" price claims: the platform has verified none of them. The supplier's own
 * description is not copied either, since it usually contains exactly such claims.
 */

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const trunc = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…");
const slugify = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** A `<script>` snippet that supplier text cannot break out of. */
export const jsonLdSnippet = (data: unknown) => `<script type="application/ld+json">\n${JSON.stringify(data, null, 2).replace(/</g, "\\u003c")}\n</script>`;

/** Option names must be unique within a product, or the store import merges or rejects them. */
export function optionLabels(p: CjProduct): string[] {
  const seen = new Set<string>();
  return p.variants.map((v) => {
    const base = oneLine(v.label) || v.vid;
    let label = base;
    for (let i = 2; seen.has(label.toLowerCase()); i++) label = `${base} (${i})`;
    seen.add(label.toLowerCase());
    return label;
  });
}

export interface CjCopy {
  title: string;
  slug: string;
  /** Markdown with every supplier string already HTML-escaped (it is turned into HTML for the store) */
  description: string;
  metaTitle: string;
  metaDescription: string;
  tags: string[];
  imageAlts: string[];
  jsonLd: Record<string, unknown>;
}

export function cjCopy(p: CjProduct, s: Settings): CjCopy {
  const title = oneLine(p.title);
  const slug = `${slugify(title).slice(0, 60).replace(/-+$/, "") || "product"}-${slugify(p.pid).slice(-10).replace(/^-+/, "")}`;
  const labels = optionLabels(p);
  const facts: [string, string][] = [];
  if (labels.length > 1) facts.push(["Options", labels.slice(0, 30).join(", ") + (labels.length > 30 ? ", …" : "")]);
  if (p.weightKg !== null) facts.push(["Weight", `${Math.round(p.weightKg * 1000)} g`]);
  if (p.dimensionsCm) facts.push(["Size", `${p.dimensionsCm.join(" × ")} cm`]);
  const description = [`## ${escapeHtml(title)}`, ...(facts.length ? [`### Details\n${facts.map(([k, v]) => `- **${k}:** ${escapeHtml(v)}`).join("\n")}`] : [])].join("\n\n");
  const price = sellingPrice(p.cost, s);
  const category = p.category === "Other" ? "" : p.category;
  const domain = s.storeDomain || "yourstore.com";
  return {
    title,
    slug,
    description,
    metaTitle: trunc(title, 60),
    metaDescription: trunc([title, ...facts.map(([k, v]) => `${k}: ${v}`)].join(". "), 155),
    tags: [...new Set([category, p.subcategory].map((t) => oneLine(t).replace(/,/g, " ").toLowerCase()).filter(Boolean))],
    imageAlts: p.images.map((_, i) => (i ? `${title} — image ${i + 1}` : title)),
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "Product",
      name: title,
      sku: p.sku,
      ...(category ? { category } : {}),
      ...(price !== null ? { offers: { "@type": "Offer", priceCurrency: "USD", price: price.toFixed(2), url: `https://${domain}/products/${slug}` } } : {}),
    },
  };
}
