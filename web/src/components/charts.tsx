"use client";

import { useEffect, useRef, useState } from "react";
import { animate, motion, useInView, useReducedMotion } from "motion/react";
import { PolarAngleAxis, PolarGrid, Radar, RadarChart, ResponsiveContainer } from "recharts";
import { cn } from "@/lib/utils";
import { scoreColor } from "@/lib/format";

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

export interface FunnelStep { label: string; value: number; hint?: string; color?: string }

export function Funnel({ steps, className }: { steps: FunnelStep[]; className?: string }) {
  const max = Math.max(1, steps[0]?.value ?? 1);
  const reduce = useReducedMotion();
  return (
    <ol className={cn("space-y-2.5", className)}>
      {steps.map((s, i) => {
        const w = Math.max(2, (s.value / max) * 100);
        const drop = i > 0 && steps[i - 1].value > 0 ? Math.round((1 - s.value / steps[i - 1].value) * 100) : null;
        return (
          <li key={s.label} className="grid grid-cols-[110px_1fr_auto] items-center gap-3 text-sm sm:grid-cols-[150px_1fr_auto]">
            <span className="truncate text-muted-foreground">{s.label}</span>
            <div className="relative h-7 overflow-hidden rounded-md bg-muted/60">
              <motion.div
                className="h-full rounded-md"
                style={{ background: s.color ?? "var(--primary)", opacity: 0.35 + 0.65 * (1 - i / Math.max(1, steps.length)) }}
                initial={{ width: reduce ? `${w}%` : 0 }}
                animate={{ width: `${w}%` }}
                transition={{ duration: reduce ? 0 : 0.8, delay: reduce ? 0 : i * 0.08, ease: [0.22, 1, 0.36, 1] }}
              />
            </div>
            <span className="tabular w-16 text-right font-semibold">
              {s.value}
              {drop != null && drop > 0 && <span className="ml-1 text-[11px] font-normal text-muted-foreground">−{drop}%</span>}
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
  const id = `sp-${Math.round(data[0] * 7 + data.length)}-${Math.round(max)}`;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className={className} preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.35" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${width},${height} L0,${height} Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function ScoreRadar({ data, overall }: { data: { key: string; label: string; value: number }[]; overall: number | null }) {
  const color = overall == null ? "var(--primary)" : scoreColor(overall);
  return (
    <div className="h-[280px] w-full" role="img" aria-label="Radar chart of the seven scores">
      <ResponsiveContainer>
        <RadarChart data={data} outerRadius="72%">
          <PolarGrid stroke="var(--border)" />
          <PolarAngleAxis dataKey="label" tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} />
          <Radar dataKey="value" stroke={color} fill={color} fillOpacity={0.22} strokeWidth={2} isAnimationActive />
        </RadarChart>
      </ResponsiveContainer>
    </div>
  );
}
