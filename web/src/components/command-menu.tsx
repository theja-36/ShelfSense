"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Home } from "lucide-react";
import { NAV_GROUPS } from "@/components/nav";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { isCjRow, useRows } from "@/lib/store";
import { CjBadge, ScorePill } from "@/components/score";

const PAGES = [...NAV_GROUPS.flatMap((g) => g.items), { href: "/", label: "Public site", icon: Home }];

export function CommandMenu({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const rows = useRows();
  const [q, setQ] = useState("");
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [open, onOpenChange]);

  const go = (href: string) => {
    onOpenChange(false);
    setQ("");
    router.push(href);
  };
  const mine = rows.filter(isCjRow);
  const products = rows
    .filter((r) => !isCjRow(r) && r.eval.stage !== "rejected")
    .sort((a, b) => (b.eval.overall ?? 0) - (a.eval.overall ?? 0))
    .slice(0, 80);

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Command palette" description="Jump to a page or product">
      {/* CommandDialog is only the dialog: the search box and list need this provider or they crash on open */}
      <Command>
        <CommandInput placeholder="Search pages and products" value={q} onValueChange={setQ} />
        <CommandList>
          <CommandEmpty>No results.</CommandEmpty>
          <CommandGroup heading="Pages">
            {PAGES.map((p) => (
              <CommandItem key={p.href} value={p.label} onSelect={() => go(p.href)}>
                <p.icon strokeWidth={1.75} /> {p.label}
              </CommandItem>
            ))}
          </CommandGroup>
          {mine.length > 0 && (
            <CommandGroup heading="From your suppliers">
              {mine.map((r) => (
                <CommandItem key={r.product.id} value={`${r.product.title} ${r.product.category} ${r.product.id}`} onSelect={() => go(`/app/products/${r.product.id}`)}>
                  <span className="truncate">{r.product.title}</span>
                  <CjBadge productId={r.product.id} className="ml-auto" />
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          <CommandGroup heading="Demo products by score">
            {products.map((r) => (
              <CommandItem key={r.product.id} value={`${r.product.title} ${r.product.category}`} onSelect={() => go(`/app/products/${r.product.id}`)}>
                <span className="truncate">{r.product.title}</span>
                <span className="ml-auto"><ScorePill score={r.eval.overall} /></span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
