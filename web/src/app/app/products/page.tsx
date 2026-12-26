"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, Check } from "lucide-react";
import { PageHeader, EmptyState } from "@/components/page-header";
import { ProductThumb } from "@/components/product-art";
import { SupplierBadge, ScorePill, StageBadge } from "@/components/score";
import { EmptyShelfArt } from "@/components/art/scenes";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isCjRow, scoreOf, shipsFrom, useRows, type Row } from "@/lib/store";
import { deliveryText } from "@/lib/pipeline/evaluate";
import { usd } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CategoryOrOther, ScoreKey } from "@/lib/types";

type Tab = "all" | "shortlisted" | "watchlist" | "scored" | "review" | "rejected" | "approved";
type Show = "all" | "cj" | "demo";
const TAB_LABEL: Partial<Record<Tab, string>> = { review: "Needs review" };
type SortKey = "overall" | ScoreKey | "profit" | "cost" | "days";

const COLS: { key: ScoreKey; label: string }[] = [
  { key: "trend", label: "Trend" }, { key: "hook", label: "Hook" }, { key: "profit", label: "Profit" },
  { key: "competition", label: "Openness" }, { key: "satisfaction", label: "Reviews" }, { key: "logistics", label: "Logistics" },
];

function sortValue(r: Row, k: SortKey): number {
  if (k === "overall") return r.eval.overall ?? -1;
  if (k === "profit") return r.eval.profit?.unitProfit ?? -999;
  if (k === "cost") return r.product.cost ?? -1;
  if (k === "days") return -(r.product.provenance === "demo" ? r.product.shippingDaysMax : (r.product.deliveryMax ?? r.product.deliveryMin ?? 9999));
  return scoreOf(r, k) ?? -1;
}

export default function ProductsPage() {
  const rows = useRows();
  const [tab, setTab] = useState<Tab>("all");
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string>("all");
  const [sort, setSort] = useState<SortKey>("overall");
  const [desc, setDesc] = useState(true);
  // "?show=cj" (from the dashboard) picks the starting view; a click wins after that
  const fromUrl = useSearchParams().get("show");
  const [picked, setShow] = useState<Show | null>(null);
  const show: Show = picked ?? (fromUrl === "cj" || fromUrl === "demo" ? fromUrl : "all");
  const hasCj = rows.some(isCjRow);
  const inView = useMemo(() => rows.filter((r) => show === "all" || (show === "cj") === isCjRow(r)), [rows, show]);

  const categories = useMemo(() => [...new Set(rows.map((r) => r.product.category))].sort() as CategoryOrOther[], [rows]);
  const counts = useMemo(() => ({
    all: inView.length,
    shortlisted: inView.filter((r) => r.eval.stage === "shortlisted").length,
    watchlist: inView.filter((r) => r.eval.stage === "watchlist").length,
    scored: inView.filter((r) => r.eval.stage === "scored").length,
    review: inView.filter((r) => r.eval.stage === "review").length,
    rejected: inView.filter((r) => r.eval.stage === "rejected").length,
    approved: inView.filter((r) => r.approved).length,
  }), [inView]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return inView
      .filter((r) => (tab === "all" ? true : tab === "approved" ? r.approved : r.eval.stage === tab))
      .filter((r) => cat === "all" || r.product.category === cat)
      .filter((r) => !needle || `${r.product.title} ${r.product.category} ${r.product.subcategory} ${r.product.sku}`.toLowerCase().includes(needle))
      .sort((a, b) => (desc ? 1 : -1) * (sortValue(b, sort) - sortValue(a, sort)));
  }, [inView, tab, q, cat, sort, desc]);

  const th = (k: SortKey, label: string, cls?: string) => (
    <TableHead key={k} className={cn("h-10 whitespace-nowrap px-3 text-right text-[12px] font-normal text-muted-foreground", cls)} aria-sort={sort === k ? (desc ? "descending" : "ascending") : "none"}>
      <button className={cn("inline-flex items-center gap-1 transition-colors hover:text-foreground", sort === k && "text-foreground")} onClick={() => (sort === k ? setDesc(!desc) : (setSort(k), setDesc(true)))}>
        {label}{sort === k && (desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
      </button>
    </TableHead>
  );

  return (
    <>
      <PageHeader title="Products" description="Every product, checked and explained. Rejected products stay on the list with the exact rule that stopped them" />

      <div className="mb-4 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
          <TabsList className="h-auto! flex-wrap justify-start gap-0.5 rounded-[10px] bg-raised p-1">
            {(["all", "shortlisted", "watchlist", "scored", ...(hasCj ? ["review"] : []), "rejected", "approved"] as Tab[]).map((t) => (
              <TabsTrigger key={t} value={t} className={cn("h-7 rounded-[7px] px-2.5 text-[13px]", !TAB_LABEL[t] && "capitalize")}>{TAB_LABEL[t] ?? t} <span className="tabular ml-1 font-mono text-[11px] text-muted-foreground">{counts[t]}</span></TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex flex-wrap gap-2">
          {hasCj && (
            <div className="flex h-9 rounded-[10px] border bg-card p-0.5" role="group" aria-label="Which products">
              {([["all", "All"], ["cj", "From my suppliers"], ["demo", "Demo"]] as const).map(([k, label]) => (
                <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)} className={cn("rounded-[8px] px-2.5 text-[13px] transition-colors", show === k ? "bg-raised text-foreground" : "text-muted-foreground hover:text-foreground")}>{label}</button>
              ))}
            </div>
          )}
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by title or SKU" className="w-full sm:w-56" aria-label="Filter products" />
          <Select value={cat} onValueChange={(v) => setCat(v ?? "all")} items={[{ value: "all", label: "All categories" }, ...categories.map((c) => ({ value: c, label: c }))]}>
            <SelectTrigger className="w-full sm:w-52" aria-label="Category"><SelectValue placeholder="All categories" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All categories</SelectItem>
              {categories.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState art={<EmptyShelfArt />} title="Nothing on this shelf" body="No product matches these filters. Clear the filter or switch tabs. Rejected products sit under Rejected" />
      ) : (
        <div className="surface overflow-hidden">
          <div className="overflow-x-auto scrollbar-thin">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-10 min-w-[300px] px-4 text-[12px] font-normal text-muted-foreground">Product</TableHead>
                  {th("overall", "Overall")}
                  {COLS.map((c) => th(c.key, c.label, "hidden xl:table-cell"))}
                  {th("profit", "Profit/unit", "hidden md:table-cell")}
                  {th("days", "Ships", "hidden lg:table-cell")}
                  <TableHead className="h-10 px-4 text-[12px] font-normal text-muted-foreground">Stage</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((r) => (
                  <TableRow key={r.product.id} className="group cursor-pointer hover:bg-raised/50">
                    <TableCell className="px-4 py-2.5">
                      <Link href={`/app/products/${r.product.id}`} className="flex items-center gap-3">
                        <ProductThumb id={r.product.id} category={r.product.category} image={isCjRow(r) ? r.product.images?.[0] : null} alt={r.product.title} className="size-10 shrink-0" />
                        <div className="min-w-0">
                          <p className="flex items-center gap-2 truncate text-[14px] font-medium">
                            <span className="truncate">{r.product.title}</span>
                            {isCjRow(r) && <SupplierBadge productId={r.product.id} />}
                            {r.approved && <Check className="size-3.5 shrink-0 text-[var(--score-great)]" aria-label="Approved" />}
                          </p>
                          <p className="mt-0.5 truncate text-[13px] text-muted-foreground">
                            {r.eval.stage === "rejected" ? <span className="text-[var(--score-low)]">Rejected: {r.eval.rejectReasons.join(" · ")}</span> : `${r.product.category} · ${r.product.cost === null ? "price unknown" : `${usd(r.product.cost)} cost`}`}
                          </p>
                        </div>
                      </Link>
                    </TableCell>
                    <TableCell className="px-3 text-right"><ScorePill score={r.eval.overall} className="text-[14px]" /></TableCell>
                    {COLS.map((c) => <TableCell key={c.key} className="hidden px-3 text-right xl:table-cell"><ScorePill score={scoreOf(r, c.key)} /></TableCell>)}
                    <TableCell className="tabular hidden px-3 text-right font-mono text-[13px] md:table-cell">{r.eval.profit ? usd(r.eval.profit.unitProfit) : "—"}</TableCell>
                    <TableCell className="tabular hidden whitespace-nowrap px-3 text-right font-mono text-[13px] lg:table-cell">{r.product.provenance === "demo" ? `${r.product.shippingDaysMin}–${r.product.shippingDaysMax} d` : deliveryText(r.product)} <span className="text-muted-foreground">{shipsFrom(r.product)}</span></TableCell>
                    <TableCell className="px-4"><StageBadge stage={r.eval.stage} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
      <p className="mt-3 text-[13px] text-muted-foreground"><span className="tabular font-mono">{filtered.length}</span> of <span className="tabular font-mono">{inView.length}</span> products. Scores recompute as soon as you change the Scoring lab.{hasCj && " A dash on a supplier product means it was not measured."}</p>
    </>
  );
}
