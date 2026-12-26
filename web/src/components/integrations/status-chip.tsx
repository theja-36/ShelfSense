"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { AlertTriangle, CheckCircle2, CircleDashed, Clock, Loader2, PauseCircle, PlugZap, ShieldAlert, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";

export type ConnectionStatus =
  | "pending" | "verifying" | "active" | "invalid_credentials" | "token_expired" | "rate_limited"
  | "suspended" | "waiting_capacity" | "error" | "disconnecting" | "disconnected";

const META: Record<ConnectionStatus, { label: string; tone: "great" | "good" | "mid" | "low" | "muted"; icon: React.ComponentType<{ className?: string }> }> = {
  pending: { label: "Not verified", tone: "muted", icon: CircleDashed },
  verifying: { label: "Verifying…", tone: "good", icon: Loader2 },
  active: { label: "Connected", tone: "great", icon: CheckCircle2 },
  invalid_credentials: { label: "Key rejected", tone: "low", icon: XCircle },
  token_expired: { label: "Token expired", tone: "mid", icon: Clock },
  rate_limited: { label: "Paused (rate limit)", tone: "mid", icon: PauseCircle },
  suspended: { label: "Suspended by the supplier", tone: "low", icon: ShieldAlert },
  waiting_capacity: { label: "Waiting for capacity", tone: "mid", icon: Clock },
  error: { label: "Error", tone: "low", icon: AlertTriangle },
  disconnecting: { label: "Disconnecting…", tone: "muted", icon: Loader2 },
  disconnected: { label: "Disconnected", tone: "muted", icon: PlugZap },
};

const COLOR = { great: "var(--score-great)", good: "var(--score-good)", mid: "var(--score-mid)", low: "var(--score-low)", muted: "var(--muted-foreground)" } as const;

export function StatusChip({ status, className }: { status: ConnectionStatus; className?: string }) {
  const reduce = useReducedMotion();
  const m = META[status];
  const color = COLOR[m.tone];
  const spin = status === "verifying" || status === "disconnecting";
  return (
    <span role="status" aria-live="polite" className={cn("relative inline-flex h-7 shrink-0 items-center overflow-hidden rounded-[8px] border bg-raised px-2.5 text-[13px] text-foreground", className)}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span key={status} initial={reduce ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={reduce ? undefined : { opacity: 0, y: -4 }} transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }} className="inline-flex items-center gap-1.5">
          {spin ? <m.icon className="size-3.5 animate-spin text-muted-foreground" /> : <span aria-hidden className="size-2 rounded-full" style={{ background: color }} />}
          {m.label}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
