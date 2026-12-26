import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/page-header";
import { EmptyShelfArt, SpilledCratesArt } from "@/components/art/scenes";
import { ProductThumb } from "@/components/product-art";
import { SkuTag } from "@/components/sku-tag";
import { buttonVariants } from "@/components/ui/button";
import { StatusPoller } from "@/components/integrations/connection-actions";
import { HydrateOneButton, PipelineToggle, SelectToggle, TrackToggle } from "@/components/catalog/catalog-controls";
import { HYDRATE_POINTS, gramsText, isHttpUrl, mmToCm, priceText } from "@/lib/catalog/catalog";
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
        <EmptyState art={<EmptyShelfArt />} title="Sign in to see this product" body="Products from your suppliers are stored in your workspace, not in this browser." action={<Link href="/login?next=/app/catalog" className={buttonVariants({ size: "sm" })}>Sign in</Link>} />
      </>
    );
  }
  const supabase = await createClient();
  const ws = session.workspace.id;
  const canEdit = session.role !== "viewer";
  const [prod, conn, selected, running, trackedRow, pipelineRow] = await Promise.all([
    supabase.from("catalog_products").select("supplier_product_id, title, category_path, sell_price_min, sell_price_max, currency, supplier_name, availability, sku, description_text, weight_g, package_weight_g, image_urls, main_image, hydrated_at, list_synced_at").eq("workspace_id", ws).eq("provider", provider).eq("supplier_product_id", pid).maybeSingle(),
    supabase.from("connections").select("id, status").eq("workspace_id", ws).eq("provider", provider).neq("status", "disconnected").limit(1).maybeSingle(),
    supabase.from("catalog_selections").select("supplier_product_id").eq("workspace_id", ws).eq("provider", provider).eq("supplier_product_id", pid).maybeSingle(),
    supabase.from("sync_jobs").select("id").eq("workspace_id", ws).eq("kind", "hydrate").in("status", ["queued", "running"]).limit(1),
    supabase.from("catalog_tracked").select("active").eq("workspace_id", ws).eq("provider", provider).eq("supplier_product_id", pid).maybeSingle(),
    supabase.from("pipeline_items").select("supplier_product_id").eq("workspace_id", ws).eq("provider", provider).eq("supplier_product_id", pid).maybeSingle(),
  ]);
  if (prod.error) {
    return <EmptyState art={<SpilledCratesArt />} title="We couldn’t load this product" body="Refresh the page. If it keeps happening, contact support." />;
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
  const notReady = !p.hydrated_at ? "Load details first" : p.availability !== "active" ? `${supplier.name} no longer offers this product` : undefined;
  const conn0 = conn.data;
  const blocked = !conn0 ? `Connect your ${supplier.name} account first` : conn0.status !== "active" ? `Your ${supplier.name} connection isn’t active` : hydrating ? "Details are already being loaded" : undefined;
  const image = [p.main_image, ...(p.image_urls ?? [])].find((u): u is string => !!u && isHttpUrl(u)) ?? null;
  const stockRows = [...stock.values()].flat();
  const stockKnown = stockRows.some((s) => s.total_inventory != null);

  return (
    <>
      <Link href="/app/catalog" className="mb-6 inline-flex items-center gap-1.5 text-[14px] text-muted-foreground transition-colors hover:text-foreground"><ArrowLeft className="size-4" /> Catalog</Link>
      <StatusPoller active={hydrating} />

      <section className="surface mb-6 grid gap-6 p-5 sm:grid-cols-[176px_1fr] sm:p-6" aria-label="Product">
        <ProductThumb id={pid} category="Other" image={image} alt={p.title} className="aspect-square w-full max-w-[176px] rounded-[12px]" />
        <div className="flex min-w-0 flex-col">
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
            <SkuTag title={`${supplier.name} product id`}>{pid}</SkuTag>
            <span>{supplier.title}</span>
            {p.supplier_name && <span>· {p.supplier_name}</span>}
          </div>
          <h1 className="font-display mt-3 break-words text-[26px] leading-[1.2] sm:text-[30px]">{p.title}</h1>
          {p.category_path && <p className="mt-2 text-[14px] text-muted-foreground">{p.category_path}</p>}
          <div className="mt-auto flex flex-wrap items-end justify-between gap-4 pt-5">
            <dl className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-3">
              <Fact label="Price" value={priceText(p.sell_price_min, p.sell_price_max, p.currency)} big />
              <Fact label="Last synced" value={when(p.list_synced_at)} />
              <Fact label="Availability" value={p.availability === "unavailable" ? `No longer listed by ${supplier.name}` : "Listed"} tone={p.availability === "unavailable" ? "bad" : undefined} />
            </dl>
            {canEdit && <SelectToggle provider={provider} pid={pid} selected={!!selected.data} title={p.title} />}
          </div>
        </div>
      </section>

      <div className="grid gap-6">
        <div className="grid gap-4 lg:grid-cols-3">
          {canEdit && (
            <Step n={1} title={p.hydrated_at ? "Details loaded" : "Load details"} done={!!p.hydrated_at}
              body={p.hydrated_at ? `Last loaded ${when(p.hydrated_at)}` : `Variants, stock by country, weight and the description come from one separate ${supplier.name} request.`}>
              {conn0 ? <HydrateOneButton connectionId={conn0.id} provider={provider} pid={pid} refresh={!!p.hydrated_at} disabledReason={blocked} /> : <p className="text-[13px] text-muted-foreground">{blocked}</p>}
            </Step>
          )}
          <Step n={2} title={inPipeline ? "In the pipeline" : "Send to the pipeline"} done={inPipeline}
            body={<>The pipeline checks and prices products using only what {supplier.name} sent and your own cost settings.</>}>
            <div className="flex flex-wrap items-center gap-3">
              {canEdit && <PipelineToggle provider={provider} pid={pid} inPipeline={inPipeline} disabledReason={notReady} />}
              {inPipeline && <Link href={`/app/products/${productIdFor(provider, pid)}`} className="inline-flex items-center gap-1 text-[13px] font-medium text-foreground underline-offset-4 hover:underline">Open it there <ArrowRight className="size-3.5" /></Link>}
            </div>
          </Step>
          <Step n={3} title={tracked ? "Tracked" : "Track for updates"} done={tracked}
            body={<>Tracked products stay current through scheduled updates and {supplier.name} change alerts, once an admin turns those on in <Link href="/app/sync" className="font-medium text-foreground underline-offset-4 hover:underline">Supplier sync</Link>.</>}>
            {canEdit && <TrackToggle provider={provider} pid={pid} tracked={tracked} />}
          </Step>
        </div>

        {p.hydrated_at ? (
          <>
            <section className="surface grid gap-6 p-5 sm:p-6 lg:grid-cols-[1fr_2fr]" aria-label="Weight and description">
              <dl className="grid grid-cols-3 content-start gap-4 lg:grid-cols-1">
                <Fact label="Product weight" value={gramsText(p.weight_g)} />
                <Fact label="Packed weight" value={gramsText(p.package_weight_g)} />
                <Fact label="Images stored" value={`${(p.image_urls ?? []).length}`} />
              </dl>
              <div className="min-w-0 lg:border-l lg:pl-6">
                <h2 className="mb-2 text-[13px] text-muted-foreground">Description</h2>
                {/* plain text only: stored with tags removed and rendered as text, never as HTML */}
                <p className="max-w-3xl whitespace-pre-line break-words text-[14px] leading-[22px]">{p.description_text || `${supplier.name} did not provide a description.`}</p>
              </div>
            </section>

            <section className="surface overflow-hidden" aria-labelledby="var-h">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-5 py-4">
                <h2 id="var-h" className="text-[16px] font-medium">Variants <span className="tabular ml-1 font-mono text-[13px] font-normal text-muted-foreground">{variants.length}</span></h2>
                {!stockKnown && variants.length > 0 && <p className="text-[13px] text-muted-foreground">{supplier.name} reported no stock, so stock is unknown, not zero</p>}
              </div>
              {variants.length === 0 ? <p className="p-5 text-[14px] text-muted-foreground">{supplier.name} listed no variants for this product.</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full text-[14px]">
                    <caption className="sr-only">Variants and stock by country</caption>
                    <thead className="border-b bg-raised/50 text-left text-[13px] text-muted-foreground"><tr>
                      <th scope="col" className="h-10 px-5 font-normal">Variant</th><th scope="col" className="h-10 px-3 font-normal">SKU</th><th scope="col" className="h-10 px-3 text-right font-normal">Price</th>
                      <th scope="col" className="h-10 px-3 font-normal">Size (L × W × H)</th><th scope="col" className="h-10 px-3 text-right font-normal">Weight</th><th scope="col" className="h-10 px-5 font-normal">Stock by country</th>
                    </tr></thead>
                    <tbody className="divide-y">
                      {variants.map((v) => {
                        const rows = stock.get(v.supplier_variant_id) ?? [];
                        return (
                          <tr key={v.supplier_variant_id} className="align-top">
                            <td className="px-5 py-3">{v.variant_key ?? "—"}<div className="mt-1 font-mono text-[12px] text-muted-foreground">{v.supplier_variant_id}</div></td>
                            <td className="px-3 py-3">{v.sku ? <SkuTag>{v.sku}</SkuTag> : <span className="text-muted-foreground">—</span>}</td>
                            <td className="tabular whitespace-nowrap px-3 py-3 text-right font-mono text-[13px]">{priceText(v.sell_price, v.sell_price, p.currency)}</td>
                            <td className="tabular whitespace-nowrap px-3 py-3 font-mono text-[13px] text-muted-foreground">{v.length_mm == null ? "—" : `${mmToCm(v.length_mm)} × ${mmToCm(v.width_mm)} × ${mmToCm(v.height_mm)}`}</td>
                            <td className="tabular whitespace-nowrap px-3 py-3 text-right font-mono text-[13px] text-muted-foreground">{gramsText(v.weight_g)}</td>
                            <td className="px-5 py-3">
                              {rows.length === 0 ? <Unknown /> : (
                                <ul className="flex flex-wrap gap-1.5">
                                  {rows.map((s) => (
                                    <li key={s.country_code} className="inline-flex h-6 items-center gap-1.5 rounded-[6px] bg-raised px-2 font-mono text-[12px]" title={s.total_inventory == null ? "Unknown" : `${qty(s.supplier_inventory)} supplier + ${qty(s.factory_inventory)} factory`}>
                                      <span className="text-muted-foreground">{s.country_code}</span>
                                      {s.total_inventory == null ? <span className="text-muted-foreground">unknown</span> : <span className="tabular">{qty(s.total_inventory)}</span>}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        ) : (
          <EmptyState art={<EmptyShelfArt />} title="Details not loaded yet"
            body={canEdit ? <>Load details to see variants, stock and the description. It uses {HYDRATE_POINTS} {supplier.name} points.</> : "Details have not been loaded for this product yet."} />
        )}
      </div>
    </>
  );
}

const qty = (n: number | null | undefined) => (n == null ? "unknown" : Number(n).toLocaleString("en-US"));

function Unknown() {
  return <span className="inline-flex h-6 items-center gap-1.5 rounded-[6px] border border-dashed px-2 text-[12px] text-muted-foreground" title="The supplier did not report stock for this variant">Unknown</span>;
}

function Fact({ label, value, big, tone }: { label: string; value: string; big?: boolean; tone?: "bad" }) {
  return (
    <div className="min-w-0">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className={`tabular mt-1 break-words ${big ? "font-mono text-[20px]" : "text-[14px]"} ${tone === "bad" ? "text-[var(--score-low)]" : ""}`}>{value}</dd>
    </div>
  );
}

function Step({ n, title, body, done, children }: { n: number; title: string; body: React.ReactNode; done: boolean; children?: React.ReactNode }) {
  return (
    <section className="surface flex flex-col gap-3 p-5" aria-label={title}>
      <div className="flex items-center gap-2.5">
        <span aria-hidden className={`grid size-6 place-items-center rounded-[6px] font-mono text-[12px] ${done ? "bg-[var(--kraft)] text-[var(--kraft-ink)]" : "border text-muted-foreground"}`}>{n}</span>
        <h2 className="text-[15px] font-medium">{title}</h2>
      </div>
      <p className="text-[13px] leading-5 text-muted-foreground">{body}</p>
      {children && <div className="mt-auto pt-1">{children}</div>}
    </section>
  );
}
