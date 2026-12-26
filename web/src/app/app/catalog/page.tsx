import Link from "next/link";
import { ArrowLeft, ArrowRight, RefreshCw, Search } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/page-header";
import { EmptyShelfArt, SpilledCratesArt } from "@/components/art/scenes";
import { ProductThumb } from "@/components/product-art";
import { SkuTag } from "@/components/sku-tag";
import { StatusPoller } from "@/components/integrations/connection-actions";
import { ClearSelectionButton, HydrateSelectedButton, SelectToggle, TrackSelectedButton, SendSelectedButton } from "@/components/catalog/catalog-controls";
import { HYDRATE_POINTS, PAGE_SIZE, SORTS, hrefFor, isHttpUrl, likeTerm, pageCount, parseQuery, priceText, rangeFor, MAX_SELECTION, MAX_TRACKED } from "@/lib/catalog/catalog";
import { BudgetBanner } from "@/components/budget/budget-banner";
import type { BudgetStatus } from "@/lib/budget/budget";
import { DEFAULT_SUPPLIER, productIdFor } from "@/lib/suppliers/registry";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/workspace";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const metadata = { title: "Catalog" };

const NATIVE_SELECT = "h-9 w-full rounded-[10px] border border-input bg-card px-3 text-[14px] outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20";
const COLS = "provider, supplier_product_id, title, category_path, sell_price_min, sell_price_max, currency, supplier_name, availability, hydrated_at, list_synced_at, main_image";
interface Row { provider: string; supplier_product_id: string; title: string; category_path: string | null; sell_price_min: number | null; sell_price_max: number | null; currency: string; supplier_name: string | null; availability: string; hydrated_at: string | null; list_synced_at: string; main_image: string | null }

export default async function CatalogPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getSession();
  if (session.mode !== "cloud") {
    return (
      <>
        <PageHeader eyebrow="Bring in" title="Catalog" description="The products synced from the suppliers you connect, with your own keys." />
        <EmptyState
          art={<EmptyShelfArt />}
          title="Sign in to fill these shelves"
          body={<>Demo mode stores nothing on a server. Create an account, connect a supplier such as {DEFAULT_SUPPLIER.title}, and its products land here.</>}
          action={<Link href="/login?next=/app/catalog" className={buttonVariants({ size: "sm" })}>Sign in or create an account</Link>}
        />
      </>
    );
  }

  const q = parseQuery(await searchParams);
  const supabase = await createClient();
  const ws = session.workspace.id;
  const supplier = DEFAULT_SUPPLIER;
  const canEdit = session.role !== "viewer";

  // at most MAX_TRACKED rows, so the "tracked only" filter can pass the ids straight to the product query
  const trackedRes = await supabase.from("catalog_tracked").select("supplier_product_id").eq("workspace_id", ws).eq("provider", supplier.key).eq("active", true).limit(MAX_TRACKED);
  const tracked = new Set((trackedRes.data ?? []).map((r) => r.supplier_product_id));

  const inPipelineRes = await supabase.from("pipeline_items").select("supplier_product_id").eq("workspace_id", ws).eq("provider", supplier.key).limit(MAX_SELECTION);
  const inPipeline = new Set((inPipelineRes.data ?? []).map((r) => r.supplier_product_id));

  const filtered$ = <T extends { in: (c: string, v: string[]) => T; ilike: (c: string, v: string) => T; gte: (c: string, v: number) => T; lte: (c: string, v: number) => T; not: (c: string, op: string, v: null) => T; is: (c: string, v: null) => T; eq: (c: string, v: string) => T }>(qb: T): T => {
    if (q.run) qb = qb.eq("first_seen_job", q.run);
    if (q.q) qb = qb.ilike("title", `%${likeTerm(q.q)}%`);
    if (q.category) qb = qb.ilike("category_path", `%${likeTerm(q.category)}%`);
    if (q.min !== undefined) qb = qb.gte("sell_price_min", q.min);
    if (q.max !== undefined) qb = qb.lte("sell_price_min", q.max);
    if (q.hydrated === "yes") qb = qb.not("hydrated_at", "is", null);
    if (q.hydrated === "no") qb = qb.is("hydrated_at", null);
    if (q.tracked === "yes") qb = qb.in("supplier_product_id", [...tracked]);
    return qb;
  };
  const qb = filtered$(supabase.from("catalog_products").select(COLS, { count: "exact" }).eq("workspace_id", ws).eq("provider", supplier.key));
  const sort = SORTS[q.sort];
  const [from, to] = rangeFor(q.page);
  const [res, conn, selRes, nodes, budget] = await Promise.all([
    qb.order(sort.column, { ascending: sort.ascending, nullsFirst: false }).order("supplier_product_id").range(from, to),
    supabase.from("connections").select("id, status").eq("workspace_id", ws).eq("provider", supplier.key).neq("status", "disconnected").limit(1).maybeSingle(),
    supabase.from("catalog_selections").select("supplier_product_id").eq("workspace_id", ws).eq("provider", supplier.key).limit(MAX_SELECTION),
    supabase.from("sync_jobs").select("id").eq("workspace_id", ws).eq("kind", "hydrate").in("status", ["queued", "running"]).limit(1),
    supabase.rpc("budget_status", { p_workspace: ws, p_provider: supplier.key }),
  ]);
  const rows = (res.data ?? []) as Row[];
  // a page past the last one comes back as an error without a count: count separately so the message is right
  const beyond = res.error?.code === "PGRST103";
  const total = beyond ? ((await filtered$(supabase.from("catalog_products").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("provider", supplier.key))).count ?? 0) : (res.count ?? 0);
  const pages = pageCount(total);
  const selected = new Set((selRes.data ?? []).map((r) => r.supplier_product_id));
  const selectedPending = selRes.data && selRes.data.length
    ? ((await supabase.from("catalog_products").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("provider", supplier.key).in("supplier_product_id", [...selected]).is("hydrated_at", null)).count ?? 0)
    : 0;
  const loadFailed = !!(res.error && !beyond);
  const filtered = !!(q.q || q.category || q.min !== undefined || q.max !== undefined || q.hydrated || q.tracked || q.run);
  const hydrating = (nodes.data ?? []).length > 0;
  const conn0 = conn.data;
  const hydrateBlocked = !conn0 ? `Connect your ${supplier.name} account first` : conn0.status !== "active" ? `Your ${supplier.name} connection isn’t active` : hydrating ? "Details are already being loaded" : undefined;
  const emptyShelf = total === 0 && !filtered;

  return (
    <>
      <PageHeader
        eyebrow="Bring in"
        title="Catalog"
        description={<>Everything synced from your own {supplier.title} account. Pick the products worth a closer look, load their details, then send them to the pipeline.</>}
        actions={<Link href="/app/sync" className={buttonVariants({ variant: "outline", size: "sm" })}><RefreshCw /> Sync more products</Link>}
      />
      <StatusPoller active={hydrating} />
      {loadFailed ? (
        <EmptyState art={<SpilledCratesArt />} title="We couldn’t load your catalog" body="Refresh the page. If it keeps happening, contact support." action={<Link href="/app/catalog" className={buttonVariants({ variant: "outline", size: "sm" })}>Try again</Link>} />
      ) : (
        <div className="grid gap-4">
          <BudgetBanner status={budget.data?.[0] as BudgetStatus | undefined} />
          {q.run && (
            <p role="status" className="flex flex-wrap items-center gap-3 rounded-[12px] border border-dashed px-4 py-3 text-[14px] text-muted-foreground">
              Showing only the products one search run found for the first time
              <Link href={hrefFor(q, { run: undefined, page: 1 })} className="font-medium text-foreground underline-offset-4 hover:underline">Show all</Link>
            </p>
          )}
          <form method="get" action="/app/catalog" className="surface grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-8" role="search" aria-label="Filter the catalog">
            {q.run && <input type="hidden" name="run" value={q.run} />}
            <div className="grid gap-2 lg:col-span-2"><Label htmlFor="c-q">Title</Label><Input id="c-q" name="q" defaultValue={q.q} maxLength={80} autoComplete="off" placeholder="Desk lamp" /></div>
            <div className="grid gap-2"><Label htmlFor="c-cat">Category</Label><Input id="c-cat" name="category" defaultValue={q.category} maxLength={80} autoComplete="off" /></div>
            <div className="grid grid-cols-2 gap-2 xl:col-span-2">
              <div className="grid gap-2"><Label htmlFor="c-min">Min price</Label><Input id="c-min" name="min" defaultValue={q.min ?? ""} inputMode="decimal" autoComplete="off" className="font-mono" /></div>
              <div className="grid gap-2"><Label htmlFor="c-max">Max price</Label><Input id="c-max" name="max" defaultValue={q.max ?? ""} inputMode="decimal" autoComplete="off" className="font-mono" /></div>
            </div>
            <div className="grid gap-2"><Label htmlFor="c-det">Details</Label>
              <select id="c-det" name="hydrated" defaultValue={q.hydrated} className={NATIVE_SELECT}><option value="">All</option><option value="yes">Loaded</option><option value="no">Not loaded</option></select></div>
            <div className="grid gap-2"><Label htmlFor="c-trk">Tracking</Label>
              <select id="c-trk" name="tracked" defaultValue={q.tracked} className={NATIVE_SELECT}><option value="">All</option><option value="yes">Tracked only</option></select></div>
            <div className="grid gap-2"><Label htmlFor="c-sort">Sort by</Label>
              <select id="c-sort" name="sort" defaultValue={q.sort} className={NATIVE_SELECT}>{Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></div>
            <div className="flex items-center gap-3 border-t pt-4 sm:col-span-2 lg:col-span-4 xl:col-span-8">
              <Button type="submit" size="sm" variant="ink"><Search /> Apply</Button>
              {filtered && <Link href="/app/catalog" className="text-[14px] text-muted-foreground transition-colors hover:text-foreground">Clear filters</Link>}
              <span className="tabular ml-auto font-mono text-[13px] text-muted-foreground" aria-live="polite">{total.toLocaleString("en-US")} {total === 1 ? "product" : "products"}</span>
            </div>
          </form>

          {rows.length === 0 ? (
            <EmptyState
              art={<EmptyShelfArt />}
              title={emptyShelf ? "These shelves are empty" : q.page > 1 && total > 0 ? "That page doesn’t exist" : "Nothing on the shelves matches"}
              body={emptyShelf ? <>Run a sync to pull products from your {supplier.title} account onto these shelves.</> : q.page > 1 && total > 0 ? "Go back to the first page." : "Try other words or clear the filters."}
              action={<Link href={emptyShelf ? "/app/sync" : hrefFor(q, { page: 1 })} className={buttonVariants({ size: "sm", variant: emptyShelf ? "default" : "outline" })}>{emptyShelf ? <><RefreshCw /> Start a sync</> : "First page"}</Link>}
            />
          ) : (
            <div className="surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-[14px]">
                  <caption className="sr-only">Products in your catalog</caption>
                  <thead className="border-b bg-raised/50 text-left text-[13px] text-muted-foreground"><tr>
                    <th scope="col" className="h-10 px-5 font-normal">Product</th>
                    <th scope="col" className="hidden h-10 px-3 font-normal md:table-cell">Category</th>
                    <th scope="col" className="h-10 px-3 text-right font-normal">Price</th>
                    <th scope="col" className="h-10 px-3 font-normal">Details</th>
                    {canEdit && <th scope="col" className="h-10 px-5 font-normal"><span className="sr-only">Select</span></th>}
                  </tr></thead>
                  <tbody className="divide-y">
                    {rows.map((p) => {
                      const isSelected = selected.has(p.supplier_product_id);
                      return (
                        <tr key={p.supplier_product_id} className={isSelected ? "bg-raised/60" : "transition-colors hover:bg-raised/40"}>
                          <td className="px-5 py-3">
                            <div className="flex min-w-[16rem] max-w-[30rem] items-center gap-3">
                              <ProductThumb id={p.supplier_product_id} category="Other" image={p.main_image && isHttpUrl(p.main_image) ? p.main_image : null} className="size-11 shrink-0" />
                              <div className="min-w-0">
                                <Link href={`/app/catalog/${encodeURIComponent(productIdFor(p.provider, p.supplier_product_id))}`} className="block truncate font-medium transition-colors hover:text-primary" title={p.title}>{p.title}</Link>
                                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground">
                                  <SkuTag title={`${supplier.name} product id`}>{p.supplier_product_id}</SkuTag>
                                  {p.availability === "unavailable" && <span className="text-[var(--score-low)]">No longer listed by {supplier.name}</span>}
                                  {tracked.has(p.supplier_product_id) && <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-1.5 rounded-full bg-[var(--score-good)]" />Tracked</span>}
                                  {inPipeline.has(p.supplier_product_id) && <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-1.5 rounded-full bg-primary" />In pipeline</span>}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="hidden max-w-[14rem] truncate px-3 py-3 text-muted-foreground md:table-cell" title={p.category_path ?? undefined}>{p.category_path ?? "—"}</td>
                          <td className="tabular whitespace-nowrap px-3 py-3 text-right font-mono text-[13px]">{priceText(p.sell_price_min, p.sell_price_max, p.currency)}</td>
                          <td className="whitespace-nowrap px-3 py-3 text-[13px]">
                            {p.hydrated_at
                              ? <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-1.5 rounded-full bg-[var(--score-great)]" />Loaded</span>
                              : <span className="inline-flex items-center gap-1.5 text-muted-foreground"><span aria-hidden className="size-1.5 rounded-full border border-[var(--steel)]" />Not loaded</span>}
                          </td>
                          {canEdit && <td className="whitespace-nowrap px-5 py-3 text-right"><SelectToggle provider={p.provider} pid={p.supplier_product_id} selected={isSelected} title={p.title} /></td>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <nav className="flex items-center justify-between gap-3 border-t px-5 py-3 text-[14px]" aria-label="Pages">
                {q.page > 1 ? <Link href={hrefFor(q, { page: q.page - 1 })} rel="prev" className={buttonVariants({ variant: "outline", size: "sm" })}><ArrowLeft /> Previous</Link> : <span className={buttonVariants({ variant: "outline", size: "sm", className: "pointer-events-none opacity-40" })} aria-disabled><ArrowLeft /> Previous</span>}
                <span className="tabular font-mono text-[12px] text-muted-foreground">Page {q.page} of {pages} · {PAGE_SIZE} a page</span>
                {q.page < pages ? <Link href={hrefFor(q, { page: q.page + 1 })} rel="next" className={buttonVariants({ variant: "outline", size: "sm" })}>Next <ArrowRight /></Link> : <span className={buttonVariants({ variant: "outline", size: "sm", className: "pointer-events-none opacity-40" })} aria-disabled>Next <ArrowRight /></span>}
              </nav>
            </div>
          )}

          {canEdit && selected.size > 0 && (
            <section className="sticky bottom-4 z-20 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[14px] border bg-card p-3 pl-5 shadow-[var(--shadow-float)]" aria-label="Your selection">
              <p className="text-[14px]">
                <span className="tabular font-mono font-medium">{selected.size}</span> selected <span className="text-muted-foreground">of up to {MAX_SELECTION}</span>
                <span className="ml-3 hidden text-[13px] text-muted-foreground sm:inline">Details cost {HYDRATE_POINTS} points a product</span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {conn0 ? <HydrateSelectedButton connectionId={conn0.id} provider={supplier.key} pending={selectedPending} disabledReason={hydrateBlocked} /> : null}
                {hydrateBlocked && <span className="text-[13px] text-muted-foreground">{hydrateBlocked}</span>}
                <SendSelectedButton provider={supplier.key} />
                <TrackSelectedButton provider={supplier.key} tracked />
                {[...selected].some((pid) => tracked.has(pid)) && <TrackSelectedButton provider={supplier.key} tracked={false} />}
              </div>
              <div className="ml-auto"><ClearSelectionButton /></div>
            </section>
          )}
        </div>
      )}
    </>
  );
}
