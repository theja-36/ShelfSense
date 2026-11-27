"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { motion } from "motion/react";
import { useTheme } from "next-themes";
import { LayoutDashboard, Workflow, Boxes, SlidersHorizontal, PackageCheck, RefreshCw, Settings, Search, Moon, Sun, Menu, FlaskConical, Library, Gauge } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { CommandMenu } from "@/components/command-menu";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useRows } from "@/lib/store";
import { useWorkspace } from "@/components/workspace-context";
import { LogOut, LogIn } from "lucide-react";

const NAV = [
  { href: "/app", label: "Dashboard", icon: LayoutDashboard, exact: true },
  { href: "/app/pipeline", label: "Pipeline", icon: Workflow },
  { href: "/app/products", label: "Products", icon: Boxes },
  { href: "/app/scoring", label: "Scoring lab", icon: SlidersHorizontal },
  { href: "/app/exports", label: "Exports", icon: PackageCheck },
  { href: "/app/catalog", label: "Catalog", icon: Library },
  { href: "/app/sync", label: "Sync", icon: RefreshCw },
  { href: "/app/usage", label: "Usage", icon: Gauge },
  { href: "/app/settings", label: "Settings", icon: Settings },
];

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const path = usePathname();
  const rows = useRows();
  const shortlisted = rows.filter((r) => r.eval.stage === "shortlisted").length;
  const badge: Record<string, number | undefined> = { "/app/products": shortlisted, "/app/exports": rows.filter((r) => r.approved).length || undefined };
  return (
    <nav className="flex flex-col gap-0.5" aria-label="Main">
      {NAV.map((n) => {
        const active = n.exact ? path === n.href : path.startsWith(n.href);
        return (
          <Link key={n.href} href={n.href} onClick={onNavigate} aria-current={active ? "page" : undefined}
            className={cn("relative flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors", active ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
            {active && <motion.span layoutId="nav-pill" className="absolute inset-0 rounded-lg bg-sidebar-accent ring-1 ring-border" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
            <n.icon className={cn("relative size-4", active && "text-primary")} />
            <span className="relative">{n.label}</span>
            {badge[n.href] ? <span className="tabular relative ml-auto rounded-full bg-primary/15 px-1.5 text-[11px] font-semibold text-primary">{badge[n.href]}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}

function AccountBlock() {
  const ws = useWorkspace();
  if (ws.mode === "local") return null;
  if (ws.mode === "demo")
    return (
      <div className="rounded-xl border bg-card/60 p-3 text-xs text-muted-foreground">
        <p className="mb-2">Demo mode: changes stay in this browser.</p>
        <Link href="/login" className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"><LogIn className="size-3.5" /> Sign in to save</Link>
      </div>
    );
  return (
    <div className="rounded-xl border bg-card/60 p-3 text-xs">
      <p className="truncate font-medium text-foreground" title={ws.workspaceName}>{ws.workspaceName}</p>
      <p className="truncate text-muted-foreground" title={ws.email}>{ws.email} · {ws.role}</p>
      <form action="/auth/signout" method="post" className="mt-2"><button type="submit" className="inline-flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground"><LogOut className="size-3.5" /> Sign out</button></form>
    </div>
  );
}

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <Button variant="ghost" size="icon" aria-label="Toggle theme" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>
      <Sun className="hidden size-4 dark:block" />
      <Moon className="size-4 dark:hidden" />
    </Button>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const [cmd, setCmd] = useState(false);
  const [mobile, setMobile] = useState(false);
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r bg-sidebar px-3 py-4 lg:flex">
        <Link href="/app" className="mb-6 px-2" aria-label="Arcatic Inventory home"><Wordmark /></Link>
        <NavList />
        <div className="mt-auto space-y-3">
          <AccountBlock />
          <div className="rounded-xl border bg-card/60 p-3 text-xs text-muted-foreground">
            <div className="mb-1 flex items-center gap-1.5 font-medium text-foreground"><FlaskConical className="size-3.5 text-primary" /> Demo dataset</div>
            66 modelled demo products. Send products from your Catalog to see your own CJ products beside them.
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="glass sticky top-0 z-30 flex h-14 items-center gap-2 border-b px-4 sm:px-6">
          <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open menu" onClick={() => setMobile(true)}><Menu className="size-4" /></Button>
          <button onClick={() => setCmd(true)} className="group flex h-9 w-full max-w-md items-center gap-2 rounded-lg border bg-background/60 px-3 text-sm text-muted-foreground transition-colors hover:border-ring/50">
            <Search className="size-4" />
            <span className="truncate">Search products, jump to a page…</span>
            <kbd className="ml-auto hidden rounded border bg-muted px-1.5 font-mono text-[10px] sm:block">⌘K</kbd>
          </button>
          <div className="ml-auto flex items-center gap-1"><ThemeToggle /></div>
        </header>
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 sm:px-6 lg:px-8">{children}</main>
      </div>

      <Sheet open={mobile} onOpenChange={setMobile}>
        <SheetContent side="left" className="w-72 p-4">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <div className="mb-4 px-2"><Wordmark /></div>
          <NavList onNavigate={() => setMobile(false)} />
          <div className="mt-auto"><AccountBlock /></div>
        </SheetContent>
      </Sheet>
      <CommandMenu open={cmd} onOpenChange={setCmd} />
    </div>
  );
}
