import Link from "next/link";
import { Library, Search } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { StatusPoller } from "@/components/integrations/connection-actions";
import { ClearSelectionButton, HydrateSelectedButton, SelectToggle, TrackSelectedButton, SendSelectedButton } from "@/components/catalog/catalog-controls";
import { PAGE_SIZE, SORTS, hrefFor, likeTerm, pageCount, parseQuery, priceText, rangeFor, MAX_SELECTION, MAX_TRACKED } from "@/lib/catalog/catalog";
import { BudgetBanner } from "@/components/budget/budget-banner";
import type { BudgetStatus } from "@/lib/budget/budget";
import { DEFAULT_SUPPLIER, productIdFor } from "@/lib/suppliers/registry";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const metadata = { title: "Catalog" };

const NATIVE_SELECT = "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";
const COLS = "provider, supplier_product_id, title, category_path, sell_price_min, sell_price_max, currency, supplier_name, availability, hydrated_at, list_synced_at";
interface Row { provider: string; supplier_product_id: string; title: string; category_path: string | null; sell_price_min: number | null; sell_price_max: number | null; currency: string; supplier_name: string | null; availability: string; hydrated_at: string | null; list_synced_at: string }

export default async function CatalogPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getSession();
  if (session.mode !== "cloud") {
    return (
      <>
        <PageHeader eyebrow="Catalog" title="Catalog" description="Browse the products synced from your own CJ account." />
        <div className="surface p-6 text-sm">
          <p className="font-medium">Sign in to browse your catalog</p>
          <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted-foreground">You are in demo mode, where nothing is stored on a server. Create an account and connect your CJ account to sync products.</p>
          <Link href="/login?next=/app/catalog" className="mt-4 inline-block text-sm font-medium text-primary hover:underline">Sign in or create an account</Link>
        </div>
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
  const cj = conn.data;
  const hydrateBlocked = !cj ? "Connect your CJ account first." : cj.status !== "active" ? "Your CJ connection isn’t active." : hydrating ? "Details are already being loaded." : undefined;

  return (
    <>
      <PageHeader eyebrow="Catalog" title="Catalog" description="Everything synced from your own CJ account. Select products to load their variants and stock." actions={<Link href="/app/sync" className="text-sm font-medium text-primary hover:underline">Sync more products</Link>} />
      <StatusPoller active={hydrating} />
      {loadFailed ? (
        <div role="alert" className="surface p-5 text-sm"><p className="font-medium text-[var(--score-low)]">We couldn’t load your catalog.</p><p className="mt-1 text-xs text-muted-foreground">Please refresh. If this keeps happening, contact support.</p></div>
      ) : (
        <div className="grid max-w-6xl gap-4">
          <BudgetBanner status={budget.data?.[0] as BudgetStatus | undefined} />
          {q.run && (
            <p role="status" className="surface flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
              Showing only the products one search run found for the first time.
              <Link href={hrefFor(q, { run: undefined, page: 1 })} className="font-medium text-primary hover:underline">Show all</Link>
            </p>
          )}
          <form method="get" action="/app/catalog" className="surface grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-7" role="search" aria-label="Filter the catalog">
            {q.run && <input type="hidden" name="run" value={q.run} />}
            <div className="grid gap-1.5 lg:col-span-2"><Label htmlFor="c-q">Search title</Label><Input id="c-q" name="q" defaultValue={q.q} maxLength={80} autoComplete="off" placeholder="e.g. desk lamp" /></div>
            <div className="grid gap-1.5"><Label htmlFor="c-cat">Category contains</Label><Input id="c-cat" name="category" defaultValue={q.category} maxLength={80} autoComplete="off" /></div>
            <div className="grid grid-cols-2 gap-2">
              <div className="grid gap-1.5"><Label htmlFor="c-min">Min price</Label><Input id="c-min" name="min" defaultValue={q.min ?? ""} inputMode="decimal" autoComplete="off" /></div>
              <div className="grid gap-1.5"><Label htmlFor="c-max">Max price</Label><Input id="c-max" name="max" defaultValue={q.max ?? ""} inputMode="decimal" autoComplete="off" /></div>
            </div>
            <div className="grid gap-1.5"><Label htmlFor="c-det">Details</Label>
              <select id="c-det" name="hydrated" defaultValue={q.hydrated} className={NATIVE_SELECT}><option value="">All</option><option value="yes">Loaded</option><option value="no">Not loaded</option></select></div>
            <div className="grid gap-1.5"><Label htmlFor="c-trk">Tracking</Label>
              <select id="c-trk" name="tracked" defaultValue={q.tracked} className={NATIVE_SELECT}><option value="">All</option><option value="yes">Tracked only</option></select></div>
            <div className="grid gap-1.5"><Label htmlFor="c-sort">Sort by</Label>
              <select id="c-sort" name="sort" defaultValue={q.sort} className={NATIVE_SELECT}>{Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></div>
            <div className="flex items-center gap-3 sm:col-span-2 lg:col-span-7">
              <Button type="submit" size="sm"><Search /> Apply</Button>
              {filtered && <Link href="/app/catalog" className="text-sm text-muted-foreground hover:text-foreground">Clear filters</Link>}
              <span className="tabular ml-auto text-xs text-muted-foreground" aria-live="polite">{total.toLocaleString("en-US")} {total === 1 ? "product" : "products"}</span>
            </div>
          </form>

          {canEdit && selected.size > 0 && (
            <section className="surface flex flex-wrap items-center gap-x-4 gap-y-2 p-3" aria-label="Your shortlist">
              <p className="text-sm"><span className="tabular font-semibold">{selected.size}</span> selected <span className="text-xs text-muted-foreground">(up to {MAX_SELECTION})</span></p>
              {cj ? <HydrateSelectedButton connectionId={cj.id} provider={supplier.key} pending={selectedPending} disabledReason={hydrateBlocked} /> : <span className="text-xs text-muted-foreground">{hydrateBlocked}</span>}
              {hydrateBlocked && cj && <span className="text-xs text-muted-foreground">{hydrateBlocked}</span>}
              <SendSelectedButton provider={supplier.key} />
              <TrackSelectedButton provider={supplier.key} tracked />
              {[...selected].some((pid) => tracked.has(pid)) && <TrackSelectedButton provider={supplier.key} tracked={false} />}
              <div className="ml-auto"><ClearSelectionButton /></div>
            </section>
          )}

          {rows.length === 0 ? (
            <div className="surface flex flex-col items-center gap-2 px-6 py-14 text-center">
              <div className="grid size-12 place-items-center rounded-full bg-accent text-primary"><Library className="size-5" /></div>
              <h2 className="text-base font-semibold">{total === 0 && !filtered ? "Your catalog is empty" : q.page > 1 && total > 0 ? "That page doesn’t exist" : "No products match"}</h2>
              <p className="max-w-sm text-xs text-muted-foreground">{total === 0 && !filtered ? "Run a sync to pull products from your CJ account." : q.page > 1 && total > 0 ? "Go back to the first page." : "Try different words or clear the filters."}</p>
              <Link href={total === 0 && !filtered ? "/app/sync" : hrefFor(q, { page: 1 })} className="text-sm font-medium text-primary hover:underline">{total === 0 && !filtered ? "Go to Sync" : "First page"}</Link>
            </div>
          ) : (
            <div className="surface overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <caption className="sr-only">Products in your catalog</caption>
                  <thead className="text-left text-xs text-muted-foreground"><tr>
                    <th scope="col" className="px-5 py-2 font-medium">Product</th><th scope="col" className="px-3 py-2 font-medium">Category</th><th scope="col" className="px-3 py-2 font-medium">Price</th>
                    <th scope="col" className="px-3 py-2 font-medium">Details</th>{canEdit && <th scope="col" className="px-5 py-2 font-medium"><span className="sr-only">Shortlist</span></th>}
                  </tr></thead>
                  <tbody className="divide-y">
                    {rows.map((p) => (
                      <tr key={p.supplier_product_id}>
                        <td className="max-w-[24rem] px-5 py-2"><Link href={`/app/catalog/${encodeURIComponent(productIdFor(p.provider, p.supplier_product_id))}`} className="block truncate font-medium hover:text-primary hover:underline" title={p.title}>{p.title}</Link>
                          <span className="text-xs text-muted-foreground">{p.supplier_name ?? p.supplier_product_id}{p.availability === "unavailable" ? " · no longer listed by CJ" : ""}{tracked.has(p.supplier_product_id) ? <span className="font-medium text-primary"> · Tracked</span> : null}{inPipeline.has(p.supplier_product_id) ? <span className="font-medium text-primary"> · In pipeline</span> : null}</span></td>
                        <td className="max-w-[14rem] truncate px-3 py-2 text-muted-foreground">{p.category_path ?? "—"}</td>
                        <td className="tabular whitespace-nowrap px-3 py-2">{priceText(p.sell_price_min, p.sell_price_max, p.currency)}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-xs">{p.hydrated_at ? <span className="text-[var(--score-great)]">Loaded</span> : <span className="text-muted-foreground">Not loaded</span>}</td>
                        {canEdit && <td className="whitespace-nowrap px-5 py-2 text-right"><SelectToggle provider={p.provider} pid={p.supplier_product_id} selected={selected.has(p.supplier_product_id)} title={p.title} /></td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <nav className="flex items-center justify-between gap-3 border-t px-5 py-3 text-sm" aria-label="Pages">
                {q.page > 1 ? <Link href={hrefFor(q, { page: q.page - 1 })} rel="prev" className="font-medium text-primary hover:underline">← Previous</Link> : <span className="text-muted-foreground">← Previous</span>}
                <span className="tabular text-xs text-muted-foreground">Page {q.page} of {pages} · {PAGE_SIZE} per page</span>
                {q.page < pages ? <Link href={hrefFor(q, { page: q.page + 1 })} rel="next" className="font-medium text-primary hover:underline">Next →</Link> : <span className="text-muted-foreground">Next →</span>}
              </nav>
            </div>
          )}
        </div>
      )}
    </>
  );
}
