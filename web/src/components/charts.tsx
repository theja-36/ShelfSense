"use client";

import { useEffect, useRef, useState } from "react";
import { animate, motion, useInView, useReducedMotion } from "motion/react";
import { PolarAngleAxis, PolarGrid, Radar, RadarChart, ResponsiveContainer } from "recharts";
import { cn } from "@/lib/utils";

export function CountUp({ value, decimals = 0, prefix = "", suffix = "", className }: { value: number; decimals?: number; prefix?: string; suffix?: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true });
  const reduce = useReducedMotion();
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (!inView || reduce) return;
    const c = animate(0, value, { duration: 0.9, ease: [0.22, 1, 0.36, 1], onUpdate: setShown });
    return () => c.stop();
  }, [value, inView, reduce]);
  const display = reduce ? value : shown;
  return <span ref={ref} className={cn("tabular", className)}>{prefix}{display.toFixed(decimals)}{suffix}</span>;
}

export interface FunnelStep { label: string; value: number; hint?: string; color?: string; highlight?: boolean }

export function Funnel({ steps, className }: { steps: FunnelStep[]; className?: string }) {
  const max = Math.max(1, steps[0]?.value ?? 1);
  const reduce = useReducedMotion();
  return (
    <ol className={cn("space-y-2", className)}>
      {steps.map((s, i) => {
        const w = Math.max(2, (s.value / max) * 100);
        const drop = i > 0 && steps[i - 1].value > 0 ? Math.round((1 - s.value / steps[i - 1].value) * 100) : null;
        return (
          <li key={s.label} className="grid grid-cols-[112px_1fr_auto] items-center gap-3 text-[14px] sm:grid-cols-[152px_1fr_auto]">
            <span className="truncate text-muted-foreground">{s.label}</span>
            <div className="relative h-8 overflow-hidden rounded-[8px] bg-raised">
              <motion.div
                className="h-full rounded-[8px]"
                style={{ background: s.color ?? (s.highlight || i === steps.length - 1 ? "var(--primary)" : `color-mix(in oklab, var(--kraft), var(--raised) ${Math.round((i / Math.max(1, steps.length)) * 55)}%)`) }}
                initial={{ width: reduce ? `${w}%` : 0 }}
                animate={{ width: `${w}%` }}
                transition={{ duration: reduce ? 0 : 0.8, delay: reduce ? 0 : i * 0.08, ease: [0.22, 1, 0.36, 1] }}
              />
            </div>
            <span className="tabular w-20 text-right font-mono text-[13px]">
              {s.value}
              {drop != null && drop > 0 && <span className="ml-1.5 text-[12px] text-muted-foreground">−{drop}%</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function Sparkline({ data, width = 160, height = 40, className, color = "var(--primary)" }: { data: number[]; width?: number; height?: number; className?: string; color?: string }) {
  if (data.length < 2) return null;
  const min = Math.min(...data), max = Math.max(...data);
  const pts = data.map((v, i) => [(i / (data.length - 1)) * width, height - 3 - ((v - min) / Math.max(1, max - min)) * (height - 6)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className={className} preserveAspectRatio="none" aria-hidden>
      <path d={`${line} L${width},${height} L0,${height} Z`} fill={color} fillOpacity={0.08} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function ScoreRadar({ data }: { data: { key: string; label: string; value: number }[]; overall?: number | null }) {
  const color = "var(--primary)";
  return (
    <div className="h-[280px] w-full" role="img" aria-label="Radar chart of the seven scores">
      <ResponsiveContainer>
        <RadarChart data={data} outerRadius="72%">
          <PolarGrid stroke="var(--border)" />
          <PolarAngleAxis dataKey="label" tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
          <Radar dataKey="value" stroke={color} fill={color} fillOpacity={0.12} strokeWidth={1.75} isAnimationActive />
        </RadarChart>
      </ResponsiveContainer>
    </div>
  );
}
