import Link from "next/link";
import { AlertTriangle, OctagonAlert } from "lucide-react";
import { budgetNotice, type BudgetStatus } from "@/lib/budget/budget";

/** Shown from 80 % of today's limit (or near the reserve for other tools), and while paid work is stopped. */
export function BudgetBanner({ status, link = true }: { status: BudgetStatus | null | undefined; link?: boolean }) {
  const n = budgetNotice(status);
  if (!n) return null;
  const color = n.tone === "bad" ? "var(--score-low)" : "var(--score-mid)";
  const Icon = n.tone === "bad" ? OctagonAlert : AlertTriangle;
  return (
    <div role={n.tone === "bad" ? "alert" : "status"} className="relative flex items-start gap-3 overflow-hidden rounded-[14px] border bg-card p-4 pl-5 shadow-[var(--shadow-card)]">
      <span aria-hidden className="absolute inset-y-0 left-0 w-1" style={{ background: color }} />
      <Icon className="mt-0.5 size-4 shrink-0" style={{ color }} aria-hidden />
      <div className="min-w-0">
        <p className="text-[14px] font-medium">{n.title}</p>
        <p className="mt-1 text-[13px] leading-5 text-muted-foreground">{n.body}</p>
        {link && <Link href="/app/usage" className="mt-2 inline-block text-[13px] font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground">See usage</Link>}
      </div>
    </div>
  );
}
