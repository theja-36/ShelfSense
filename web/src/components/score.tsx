"use client";

import { motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";
import { scoreColor } from "@/lib/format";
import type { Stage } from "@/lib/types";
import { SkuTag } from "@/components/sku-tag";
import { parseProductId, supplierName } from "@/lib/suppliers/registry";

export function ScoreRing({ score, size = 56, stroke = 5, label, className }: { score: number | null; size?: number; stroke?: number; label?: string; className?: string }) {
  const reduce = useReducedMotion();
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = score ?? 0;
  const color = score == null ? "var(--muted-foreground)" : scoreColor(v);
  return (
    <div className={cn("relative inline-grid place-items-center", className)} style={{ width: size, height: size }} role="img" aria-label={`${label ?? "Score"}: ${score ?? "not scored"}`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border)" strokeWidth={stroke} />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          initial={{ strokeDashoffset: reduce ? c * (1 - v / 100) : c }}
          animate={{ strokeDashoffset: c * (1 - v / 100) }}
          transition={{ duration: reduce ? 0 : 0.9, ease: [0.22, 1, 0.36, 1] }}
        />
      </svg>
      <span className="tabular absolute font-medium text-foreground" style={{ fontSize: size * 0.3 }}>
        {score == null ? "—" : Math.round(v)}
      </span>
    </div>
  );
}

/** Marks a product that came from one of the workspace's own suppliers (not the demo set). */
export function SupplierBadge({ productId, className }: { productId?: string; className?: string }) {
  const key = productId ? parseProductId(productId)?.provider : undefined;
  return <SkuTag className={className} title={key ? `From your ${supplierName(key)} catalog` : "From your supplier catalog"}>{key ? supplierName(key) : "Supplier"}</SkuTag>;
}
/** @deprecated kept for older call sites; shows the supplier's name from the product id */
export const CjBadge = SupplierBadge;

export function ScoreBar({ score, className }: { score: number; className?: string }) {
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-muted", className)}>
      <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${score}%`, background: scoreColor(score) }} />
    </div>
  );
}

export function ScorePill({ score, className }: { score: number | null; className?: string }) {
  if (score == null) return <span className={cn("tabular text-muted-foreground", className)}>—</span>;
  return (
    <span className={cn("tabular inline-flex min-w-10 items-center justify-end gap-1.5 font-mono text-[13px] text-foreground", className)}>
      <span aria-hidden className="size-1.5 rounded-full" style={{ background: scoreColor(score) }} />
      {Math.round(score)}
    </span>
  );
}

const STAGES: Record<Stage, { label: string; color: string }> = {
  shortlisted: { label: "Shortlisted", color: "var(--score-great)" },
  watchlist: { label: "Watchlist", color: "var(--score-good)" },
  scored: { label: "Scored", color: "var(--steel)" },
  rejected: { label: "Rejected", color: "var(--score-low)" },
  review: { label: "Needs review", color: "var(--score-mid)" },
};

export function StageBadge({ stage, className }: { stage: Stage; className?: string }) {
  const s = STAGES[stage];
  return (
    <span className={cn("inline-flex h-6 items-center gap-1.5 rounded-[6px] bg-raised px-2 text-[12px] text-secondary-foreground", className)}>
      <span aria-hidden className="size-1.5 rounded-full" style={{ background: s.color }} />
      {s.label}
    </span>
  );
}
