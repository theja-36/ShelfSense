"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { useTheme } from "next-themes";
import { Search, Moon, Sun, Menu, LogOut, LogIn, FlaskConical } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { CommandMenu } from "@/components/command-menu";
import { NAV_GROUPS } from "@/components/nav";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useRows } from "@/lib/store";
import { useWorkspace } from "@/components/workspace-context";

function NavList({ onNavigate, layoutKey }: { onNavigate?: () => void; layoutKey: string }) {
  const path = usePathname();
  const rows = useRows();
  const reduce = useReducedMotion();
  const shortlisted = rows.filter((r) => r.eval.stage === "shortlisted").length;
  const approved = rows.filter((r) => r.approved).length;
  const count: Record<string, number | undefined> = { "/app/products": shortlisted || undefined, "/app/exports": approved || undefined };
  return (
    <nav className="flex flex-col" aria-label="Main">
      {NAV_GROUPS.map((g, gi) => (
        <div key={g.label ?? gi} className={cn(gi > 0 && "mt-6")}>
          {g.label && <p className="mb-2 px-3 text-[12px] text-muted-foreground">{g.label}</p>}
          <ul className="flex flex-col gap-0.5">
            {g.items.map((n) => {
              const active = n.exact ? path === n.href : path.startsWith(n.href);
              return (
                <li key={n.href}>
                  <Link
                    href={n.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "relative flex h-9 items-center gap-2.5 rounded-[10px] px-3 text-[14px] transition-colors duration-150",
                      active ? "text-foreground" : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
                    )}
                  >
                    {active && (
                      <motion.span
                        layoutId={`nav-active-${layoutKey}`}
                        className="absolute inset-0 rounded-[10px] border bg-sidebar-accent shadow-[var(--shadow-card)]"
                        transition={{ duration: reduce ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] }}
                      />
                    )}
                    {active && <span aria-hidden className="absolute bottom-2 left-0 top-2 w-[3px] rounded-r-full bg-primary" />}
                    <n.icon className="relative size-4 shrink-0" strokeWidth={1.75} />
                    <span className="relative">{n.label}</span>
                    {count[n.href] ? <span className="tabular relative ml-auto font-mono text-[12px] text-muted-foreground">{count[n.href]}</span> : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function AccountBlock() {
  const ws = useWorkspace();
  if (ws.mode === "local") return null;
  if (ws.mode === "demo")
    return (
      <div className="rounded-[12px] border bg-card p-3 text-[13px] leading-5 text-muted-foreground">
        <p className="mb-2">Demo mode. Changes stay in this browser</p>
        <Link href="/login" className="inline-flex items-center gap-1.5 font-medium text-foreground transition-colors hover:text-primary"><LogIn className="size-3.5" /> Sign in to save</Link>
      </div>
    );
  const initials = ws.workspaceName.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "W";
  return (
    <div className="rounded-[12px] border bg-card p-3 text-[13px]">
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-[var(--kraft)] font-medium text-[var(--kraft-ink)]">{initials}</span>
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground" title={ws.workspaceName}>{ws.workspaceName}</p>
          <p className="truncate text-muted-foreground" title={ws.email}>{ws.email}</p>
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between border-t pt-2.5 text-muted-foreground">
        <span className="capitalize">{ws.role}</span>
        <form action="/auth/signout" method="post"><button type="submit" className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"><LogOut className="size-3.5" /> Sign out</button></form>
      </div>
    </div>
  );
}

function DemoNote() {
  return (
    <div className="rounded-[12px] border border-dashed p-3 text-[13px] leading-5 text-muted-foreground">
      <p className="mb-1 flex items-center gap-1.5 font-medium text-foreground"><FlaskConical className="size-3.5" /> Demo stock on the shelves</p>
      66 modelled products sit beside your own. Products from your suppliers carry a tag with the supplier name
    </div>
  );
}

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  // The label stays the same on server and client: the theme is only known after hydration.
  return (
    <Button variant="ghost" size="icon" aria-label="Switch between light and dark theme" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>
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
      <aside className="sticky top-0 hidden h-screen w-[248px] shrink-0 flex-col border-r bg-sidebar px-3 pb-4 pt-5 lg:flex">
        <Link href="/app" className="mb-7 px-3" aria-label="Arcatic Inventory overview"><Wordmark /></Link>
        <div className="scrollbar-thin -mx-1 flex-1 overflow-y-auto px-1">
          <NavList layoutKey="side" />
        </div>
        <div className="mt-4 space-y-3">
          <DemoNote />
          <AccountBlock />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/90 px-4 backdrop-blur-sm sm:px-6 lg:px-8">
          <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open menu" onClick={() => setMobile(true)}><Menu className="size-4" /></Button>
          <button onClick={() => setCmd(true)} className="flex h-9 w-full max-w-sm items-center gap-2 rounded-[10px] border bg-card px-3 text-[14px] text-muted-foreground transition-colors duration-150 hover:border-input hover:text-foreground">
            <Search className="size-4" strokeWidth={1.75} />
            <span className="truncate">Search</span>
            <kbd className="ml-auto hidden h-5 items-center rounded-[4px] border bg-raised px-1.5 font-mono text-[11px] text-muted-foreground sm:inline-flex">⌘K</kbd>
          </button>
          <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-[6px] border border-dashed px-2 py-1 text-[12px] text-muted-foreground lg:hidden"><FlaskConical className="size-3.5" /> Demo stock</span>
          <div className="flex items-center gap-1 lg:ml-auto"><ThemeToggle /></div>
        </header>
        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 pb-16 pt-8 sm:px-6 lg:px-8">{children}</main>
      </div>

      <Sheet open={mobile} onOpenChange={setMobile}>
        <SheetContent side="left" className="flex w-[280px] flex-col bg-sidebar p-4">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <div className="mb-6 px-3"><Wordmark /></div>
          <div className="flex-1 overflow-y-auto"><NavList layoutKey="sheet" onNavigate={() => setMobile(false)} /></div>
          <div className="mt-4 space-y-3"><DemoNote /><AccountBlock /></div>
        </SheetContent>
      </Sheet>
      <CommandMenu open={cmd} onOpenChange={setCmd} />
    </div>
  );
}
