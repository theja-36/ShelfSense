"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Braces, FileSpreadsheet, FileJson } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/page-header";
import { ProductThumb } from "@/components/product-art";
import { ScorePill, SupplierBadge } from "@/components/score";
import { EmptyShelfArt, ParcelArt } from "@/components/art/scenes";
import { Button, buttonVariants } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { downloadText, listingFor, shopifyFiles, stockUnknown, type ExportItem } from "@/lib/export";
import { exportableDraft } from "@/lib/ai/copy";
import { reloadDrafts } from "@/lib/cloud-sync";
import { useWorkspace } from "@/components/workspace-context";
import { localSeo } from "@/lib/enrich";
import { isCjRow, useRows, useStore } from "@/lib/store";
import { exportBlockers } from "@/lib/pipeline/evaluate";
import { CATALOG } from "@/lib/seed";
import { cn } from "@/lib/utils";

export default function ExportsPage() {
  const rows = useRows();
  const settings = useStore((s) => s.settings);
  const enrichments = useStore((s) => s.enrichments);
  const [includeShortlist, setIncludeShortlist] = useState(false);
  /** the unknown-stock products the person confirmed; a different set has to be confirmed again */
  const [confirmed, setConfirmed] = useState("");
  const drafts = useStore((s) => s.aiDrafts);
  const session = useWorkspace();
  const workspaceId = session.mode === "cloud" ? session.workspaceId : "";
  // someone else, or another tab, may have approved or withdrawn a draft since the workspace was loaded
  useEffect(() => { if (workspaceId) reloadDrafts(workspaceId).catch(() => toast.error("Claude drafts could not be refreshed. Reload the page before exporting.")); }, [workspaceId]);

  const picked = useMemo(() => rows.filter((r) => r.approved || (includeShortlist && r.eval.stage === "shortlisted" && !r.approved)), [rows, includeShortlist]);
  // Supplier products that are not ready (rejected, offline, no shipping cost, no options) stay listed with the reason, and out of every file
  const held = new Map(picked.flatMap((r) => {
    if (!isCjRow(r)) return [];
    const why = exportBlockers(r.product, settings);
    return why.length ? [[r.product.id, why] as const] : [];
  }));
  const items: ExportItem[] = picked.filter((r) => !held.has(r.product.id)).map((r) => (isCjRow(r) ? { product: r.product, draft: exportableDraft(drafts[r.product.id]) } : { product: r.product, enrichment: enrichments[r.product.id] }));
  const { withStock, withoutStock } = shopifyFiles(items, settings, CATALOG);
  const unknownStock = new Set(items.flatMap(({ product }) => (product.provenance === "cj-live" && stockUnknown(product, settings) ? [product.id] : [])));
  const unknownKey = [...unknownStock].sort().join();
  const stockConfirmed = unknownStock.size > 0 && confirmed === unknownKey;
  const preview = withStock || withoutStock;
  const hasSupplier = picked.some(isCjRow);
  const approvedCount = rows.filter((r) => r.approved).length;

  const jsonLd = () => items.map(({ product, enrichment, draft }) => (product.provenance === "cj-live" ? listingFor(product, settings, draft).jsonLd : (enrichment?.seo ?? localSeo(product, settings, CATALOG)).jsonLd));
  const fullData = () => items.map(({ product, enrichment, draft }) => (product.provenance === "cj-live" ? { product: { ...product, description: undefined }, listing: listingFor(product, settings, draft), writtenBy: draft ? "claude" : "factual" } : { product, enrichment: enrichment ?? null }));

  return (
    <>
      <PageHeader eyebrow="Ship" title="Ship to your store" description="Approved products export as a Shopify CSV that imports them as drafts, plus JSON-LD for your theme. Nothing is published automatically." />

      {picked.length === 0 ? (
        <EmptyState
          art={<EmptyShelfArt />}
          title="Nothing packed yet"
          body="Open a shortlisted product and press Approve for listing. Approved products wait here, ready to export."
          action={<div className="flex flex-wrap justify-center gap-2"><Link href="/app/products" className={buttonVariants()}>Review the shortlist</Link><Button variant="outline" onClick={() => setIncludeShortlist(true)}>Include shortlisted</Button></div>}
        />
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
          <section className="surface min-w-0 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4 sm:px-6">
              <h2 className="text-[15px] font-medium">
                <span className="tabular font-mono">{picked.length}</span> product{picked.length === 1 ? "" : "s"} picked
                {held.size > 0 && <span className="font-normal text-muted-foreground"> · <span className="tabular font-mono">{held.size}</span> not ready</span>}
              </h2>
              <label className="flex items-center gap-2.5 text-[13px] text-muted-foreground">Include unapproved shortlist <Switch checked={includeShortlist} onCheckedChange={setIncludeShortlist} aria-label="Include shortlisted" /></label>
            </div>
            <ul className="divide-y">
              {picked.map((r) => {
                const copyLabel = isCjRow(r)
                  ? exportableDraft(drafts[r.product.id]) ? "Claude copy" : drafts[r.product.id]?.inExports ? "Factual copy, Claude draft is out of date" : "Factual copy"
                  : enrichments[r.product.id]?.source === "claude" ? "AI copy" : "Template copy";
                const isHeld = held.has(r.product.id);
                return (
                  <li key={r.product.id} className={cn("flex items-center gap-4 px-5 py-3 sm:px-6", isHeld && "bg-raised/40")}>
                    <ProductThumb id={r.product.id} category={r.product.category} image={r.product.images[0]} alt="" className={cn("size-11 shrink-0", isHeld && "opacity-60")} />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-2">
                        <Link href={`/app/products/${r.product.id}`} className="truncate text-[14px] font-medium transition-colors hover:text-primary">{r.product.title}</Link>
                        {isCjRow(r) && <SupplierBadge productId={r.product.id} />}
                      </span>
                      {isHeld && <span className="mt-0.5 block text-[13px] leading-5 text-[var(--score-low)]">Left out: {held.get(r.product.id)!.join(" · ")}</span>}
                      {unknownStock.has(r.product.id) && <span className="mt-0.5 block text-[13px] leading-5 text-[var(--score-mid)]">Stock unknown: goes in the separate file</span>}
                      {!isHeld && !unknownStock.has(r.product.id) && <span className="mt-0.5 block text-[13px] text-muted-foreground sm:hidden">{copyLabel}</span>}
                    </span>
                    <span className="hidden shrink-0 text-[13px] text-muted-foreground sm:block">{copyLabel}</span>
                    <ScorePill score={r.eval.overall} className="shrink-0" />
                  </li>
                );
              })}
            </ul>
            <div className="border-t p-5 sm:p-6">
              <p className="mb-2 text-[13px] text-muted-foreground">CSV preview, first rows</p>
              <pre className="scrollbar-thin max-h-56 overflow-auto rounded-[10px] bg-raised p-4 font-mono text-[11px] leading-5">{preview ? `${preview.split("\n").slice(0, 4).join("\n")}…` : "Nothing is ready to export yet."}</pre>
            </div>
          </section>

          <aside className="min-w-0 space-y-4">
            <div className="surface overflow-hidden">
              <div className="flex items-end gap-4 bg-raised px-5 pb-4 pt-5">
                <div className="w-32 shrink-0"><ParcelArt count={items.length} title={`${items.length} products packed for export`} /></div>
                <div className="pb-1">
                  <p className="tabular font-mono text-[32px] leading-none">{items.length}</p>
                  <p className="mt-1.5 text-[13px] text-muted-foreground">ready to ship</p>
                </div>
              </div>
              <div className="space-y-2 p-5">
                <Button className="w-full justify-start" disabled={!withStock} onClick={() => { downloadText("arcatic-shopify-products.csv", withStock, "text/csv"); toast.success("Shopify CSV downloaded"); }}><FileSpreadsheet /> Shopify products CSV</Button>
                {unknownStock.size > 0 && (
                  <div className="relative space-y-3 overflow-hidden rounded-[12px] border py-4 pl-5 pr-4">
                    <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-[var(--score-mid)]" />
                    <p className="text-[13px] leading-5 text-muted-foreground"><span className="tabular font-mono text-foreground">{unknownStock.size}</span> {unknownStock.size === 1 ? "product has" : "products have"} unknown stock. Their file has no stock columns, so no stock figure is sent to your store. Check each product&apos;s stock and tracking there before publishing.</p>
                    <label className="flex items-start gap-2.5 text-[13px] leading-5">
                      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--primary)]" checked={stockConfirmed} onChange={(e) => setConfirmed(e.target.checked ? unknownKey : "")} />
                      I will check and set stock in my store before publishing these.
                    </label>
                    <Button variant="outline" className="w-full justify-start" disabled={!stockConfirmed} onClick={() => { downloadText("arcatic-shopify-stock-unknown.csv", withoutStock, "text/csv"); toast.success("Shopify CSV downloaded"); }}><FileSpreadsheet /> CSV, stock unknown</Button>
                  </div>
                )}
                <Button variant="outline" className="w-full justify-start" disabled={!items.length} onClick={() => { downloadText("arcatic-jsonld.json", JSON.stringify(jsonLd(), null, 2), "application/json"); toast.success("JSON-LD downloaded"); }}><Braces /> JSON-LD, Product schema</Button>
                <Button variant="outline" className="w-full justify-start" disabled={!items.length} onClick={() => { downloadText("arcatic-products.json", JSON.stringify(fullData(), null, 2), "application/json"); toast.success("Full JSON downloaded"); }}><FileJson /> Full data, JSON</Button>
              </div>
            </div>
            <div className="surface p-5 text-[13px] leading-5 text-muted-foreground">
              <p className="mb-3 text-[15px] font-medium text-foreground">Before you import</p>
              <ul className="list-disc space-y-1.5 pl-4">
                <li>Products import as drafts. Review price and copy first.</li>
                <li>Image columns are empty for demo data. Attach your processed images from the Media Studio.</li>
                <li>Demo prices come from the profit model, with a 35% compare-at price you can remove.</li>
                {hasSupplier && <li>Supplier products carry the supplier’s image links for your store to fetch, your price per option, and no compare-at price or vendor. Check you may use the images. Unknown stock is never written as a number.</li>}
                {unknownStock.size > 0 && <li>Importing over a product already in your store, with overwrite on, replaces its price and copy and makes it a draft. The stock-unknown file has no stock columns, and Shopify’s help says values for missing columns stay as they were.</li>}
                <li><span className="tabular font-mono text-foreground">{approvedCount}</span> approved.</li>
              </ul>
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
