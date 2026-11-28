import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { StatusPoller } from "@/components/integrations/connection-actions";
import { HydrateOneButton, PipelineToggle, SelectToggle, TrackToggle } from "@/components/catalog/catalog-controls";
import { gramsText, mmToCm, priceText, stockText } from "@/lib/catalog/catalog";
import { createClient } from "@/lib/supabase/server";
import { parseProductId, productIdFor, supplierByKey } from "@/lib/suppliers/registry";
import { getSession } from "@/lib/workspace";

export const metadata = { title: "Product" };
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "—");

export default async function ProductPage({ params }: { params: Promise<{ pid: string }> }) {
  // the address names the supplier and its product id: /app/catalog/<provider>-<id>
  const { pid: raw } = await params;
  const parsed = parseProductId(decodeURIComponent(raw));
  const supplier = parsed && supplierByKey(parsed.provider);
  if (!parsed || !supplier) notFound();
  const { provider, pid } = parsed;
  const session = await getSession();
  if (session.mode !== "cloud") {
    return (
      <>
        <PageHeader eyebrow="Catalog" title="Product" />
        <div className="surface p-6 text-sm"><Link href={`/login?next=/app/catalog`} className="font-medium text-primary hover:underline">Sign in to see this product</Link></div>
      </>
    );
  }
  const supabase = await createClient();
  const ws = session.workspace.id;
  const canEdit = session.role !== "viewer";
  const [prod, conn, selected, running, trackedRow, pipelineRow] = await Promise.all([
    supabase.from("catalog_products").select("supplier_product_id, title, category_path, sell_price_min, sell_price_max, currency, supplier_name, availability, sku, description_text, weight_g, package_weight_g, image_urls, hydrated_at, list_synced_at").eq("workspace_id", ws).eq("provider", provider).eq("supplier_product_id", pid).maybeSingle(),
    supabase.from("connections").select("id, status").eq("workspace_id", ws).eq("provider", provider).neq("status", "disconnected").limit(1).maybeSingle(),
    supabase.from("catalog_selections").select("supplier_product_id").eq("workspace_id", ws).eq("provider", provider).eq("supplier_product_id", pid).maybeSingle(),
    supabase.from("sync_jobs").select("id").eq("workspace_id", ws).eq("kind", "hydrate").in("status", ["queued", "running"]).limit(1),
    supabase.from("catalog_tracked").select("active").eq("workspace_id", ws).eq("provider", provider).eq("supplier_product_id", pid).maybeSingle(),
    supabase.from("pipeline_items").select("supplier_product_id").eq("workspace_id", ws).eq("provider", provider).eq("supplier_product_id", pid).maybeSingle(),
  ]);
  if (prod.error) {
    return <div role="alert" className="surface p-5 text-sm"><p className="font-medium text-[var(--score-low)]">We couldn’t load this product.</p><p className="mt-1 text-xs text-muted-foreground">Please refresh. If this keeps happening, contact support.</p></div>;
  }
  const p = prod.data;
  if (!p) notFound();
  const variants = (await supabase.from("catalog_variants").select("supplier_variant_id, sku, variant_key, sell_price, weight_g, length_mm, width_mm, height_mm").eq("workspace_id", ws).eq("provider", provider).eq("supplier_product_id", pid).order("supplier_variant_id").limit(200)).data ?? [];
  const inv = variants.length ? ((await supabase.from("catalog_inventory").select("supplier_variant_id, country_code, total_inventory, supplier_inventory, factory_inventory").eq("workspace_id", ws).eq("provider", provider).in("supplier_variant_id", variants.map((v) => v.supplier_variant_id)).order("country_code").limit(2000)).data ?? []) : [];
  const stock = new Map<string, typeof inv>();
  for (const r of inv) stock.set(r.supplier_variant_id, [...(stock.get(r.supplier_variant_id) ?? []), r]);
  const hydrating = (running.data ?? []).length > 0;
  const tracked = !!trackedRow.data?.active;
  const inPipeline = !!pipelineRow.data;
  const notReady = !p.hydrated_at ? "Load details first." : p.availability !== "active" ? "CJ no longer offers this product." : undefined;
  const cj = conn.data;
  const blocked = !cj ? "Connect your CJ account first." : cj.status !== "active" ? "Your CJ connection isn’t active." : hydrating ? "Details are already being loaded." : undefined;

  return (
    <>
      <Link href="/app/catalog" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3.5" /> Catalog</Link>
      <PageHeader eyebrow={p.supplier_name ?? "Catalog"} title={<span className="break-words">{p.title}</span>} description={p.category_path ?? undefined}
        actions={canEdit ? <SelectToggle provider={provider} pid={pid} selected={!!selected.data} title={p.title} /> : undefined} />
      <StatusPoller active={hydrating} />
      <div className="grid max-w-5xl gap-6">
        <section className="surface grid gap-4 p-5 sm:grid-cols-4" aria-label="Summary">
          <Fact label="Price" value={priceText(p.sell_price_min, p.sell_price_max, p.currency)} />
          <Fact label={`${supplier.name} product id`} value={pid} />
          <Fact label="Last synced" value={when(p.list_synced_at)} />
          <Fact label="Availability" value={p.availability === "unavailable" ? "No longer listed by CJ" : "Listed"} />
        </section>

        {canEdit && (
          <section className="surface p-5" aria-label="Details from CJ">
            <h2 className="mb-1 text-base font-semibold">{p.hydrated_at ? "Details loaded" : "Details not loaded yet"}</h2>
            <p className="mb-3 text-xs text-muted-foreground">{p.hydrated_at ? `Last loaded ${when(p.hydrated_at)}.` : "Variants, stock by country, weight and description come from a separate CJ request."}</p>
            {cj ? <HydrateOneButton connectionId={cj.id} provider={provider} pid={pid} refresh={!!p.hydrated_at} disabledReason={blocked} /> : <p className="text-xs text-muted-foreground">{blocked}</p>}
          </section>
        )}

        <section className="surface flex flex-wrap items-center justify-between gap-3 p-5" aria-label="Pipeline">
          <div className="min-w-0">
            <h2 className="mb-1 text-base font-semibold">{inPipeline ? "In the pipeline" : "Not in the pipeline"}</h2>
            <p className="max-w-xl text-xs leading-relaxed text-muted-foreground">The pipeline checks and prices products using only what CJ sent and your own cost settings.{inPipeline && <> <Link href={`/app/products/${productIdFor(provider, pid)}`} className="font-medium text-primary hover:underline">Open it there</Link></>}</p>
          </div>
          {canEdit && <PipelineToggle provider={provider} pid={pid} inPipeline={inPipeline} disabledReason={notReady} />}
        </section>

        <section className="surface flex flex-wrap items-center justify-between gap-3 p-5" aria-label="Tracking">
          <div className="min-w-0">
            <h2 className="mb-1 text-base font-semibold">{tracked ? "Tracked" : "Not tracked"}</h2>
            <p className="max-w-xl text-xs leading-relaxed text-muted-foreground">Tracked products are the ones scheduled updates and CJ change alerts keep current, once an admin turns those on under <Link href="/app/sync" className="font-medium text-primary hover:underline">Sync</Link>.</p>
          </div>
          {canEdit && <TrackToggle provider={provider} pid={pid} tracked={tracked} />}
        </section>

        {p.hydrated_at ? (
          <>
            <section className="surface grid gap-4 p-5 sm:grid-cols-3" aria-label="Weight and description">
              <Fact label="Product weight" value={gramsText(p.weight_g)} />
              <Fact label="Packed weight" value={gramsText(p.package_weight_g)} />
              <Fact label="Images stored" value={`${(p.image_urls ?? []).length}`} />
              <div className="sm:col-span-3">
                <h2 className="mb-1 text-xs font-medium text-muted-foreground">Description</h2>
                {/* plain text only: stored with tags removed and rendered as text, never as HTML */}
                <p className="max-w-3xl whitespace-pre-line break-words text-sm leading-relaxed">{p.description_text || "CJ did not provide a description."}</p>
              </div>
            </section>

            <section className="surface overflow-hidden" aria-labelledby="var-h">
              <h2 id="var-h" className="border-b px-5 py-3 text-base font-semibold">Variants <span className="tabular text-xs font-normal text-muted-foreground">({variants.length})</span></h2>
              {variants.length === 0 ? <p className="p-5 text-sm text-muted-foreground">CJ listed no variants for this product.</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <caption className="sr-only">Variants and stock by country</caption>
                    <thead className="text-left text-xs text-muted-foreground"><tr>
                      <th scope="col" className="px-5 py-2 font-medium">Variant</th><th scope="col" className="px-3 py-2 font-medium">SKU</th><th scope="col" className="px-3 py-2 font-medium">Price</th>
                      <th scope="col" className="px-3 py-2 font-medium">Size (L×W×H)</th><th scope="col" className="px-3 py-2 font-medium">Weight</th><th scope="col" className="px-5 py-2 font-medium">Stock (CJ + factory)</th>
                    </tr></thead>
                    <tbody className="divide-y">
                      {variants.map((v) => (
                        <tr key={v.supplier_variant_id} className="align-top">
                          <td className="px-5 py-2">{v.variant_key ?? "—"}<div className="text-xs text-muted-foreground">{v.supplier_variant_id}</div></td>
                          <td className="px-3 py-2 text-muted-foreground">{v.sku ?? "—"}</td>
                          <td className="tabular whitespace-nowrap px-3 py-2">{priceText(v.sell_price, v.sell_price, p.currency)}</td>
                          <td className="tabular whitespace-nowrap px-3 py-2 text-muted-foreground">{v.length_mm == null ? "—" : `${mmToCm(v.length_mm)} × ${mmToCm(v.width_mm)} × ${mmToCm(v.height_mm)}`}</td>
                          <td className="tabular whitespace-nowrap px-3 py-2 text-muted-foreground">{gramsText(v.weight_g)}</td>
                          <td className="px-5 py-2">
                            {(stock.get(v.supplier_variant_id) ?? []).length === 0 ? <span className="text-xs text-muted-foreground">No stock reported</span> : (
                              <ul className="grid gap-0.5 text-xs">
                                {(stock.get(v.supplier_variant_id) ?? []).map((s) => <li key={s.country_code} className="tabular"><span className="font-medium">{s.country_code}</span> {stockText(s.total_inventory)} <span className="text-muted-foreground">({stockText(s.supplier_inventory)} + {stockText(s.factory_inventory)})</span></li>)}
                              </ul>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{canEdit ? "Load details to see variants, stock and the description." : "Details have not been loaded for this product yet."}</p>
        )}
      </div>
    </>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><h2 className="text-xs font-medium text-muted-foreground">{label}</h2><p className="tabular mt-0.5 break-words text-sm font-medium">{value}</p></div>;
}
