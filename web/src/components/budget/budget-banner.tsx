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
    <div role={n.tone === "bad" ? "alert" : "status"} className="flex items-start gap-3 rounded-xl border p-4 text-sm"
      style={{ borderColor: `color-mix(in oklch, ${color} 35%, transparent)`, background: `color-mix(in oklch, ${color} 8%, transparent)` }}>
      <Icon className="mt-0.5 size-4 shrink-0" style={{ color }} aria-hidden />
      <div className="min-w-0">
        <p className="font-medium">{n.title}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{n.body}</p>
        {link && <Link href="/app/usage" className="mt-2 inline-block text-xs font-medium text-primary hover:underline">See usage</Link>}
      </div>
    </div>
  );
}
