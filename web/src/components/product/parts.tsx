"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Check, Copy, HelpCircle, X } from "lucide-react";
import { ProductArt } from "@/components/product-art";
import { usd } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CategoryOrOther } from "@/lib/types";

export function copyText(text: string, label = "Copied") {
  navigator.clipboard.writeText(text).then(() => toast.success(label), () => toast.error("Clipboard unavailable"));
}

export function BackLink({ href = "/app/products", children = "Products" }: { href?: string; children?: React.ReactNode }) {
  return (
    <Link href={href} className="mb-5 inline-flex h-8 items-center gap-1.5 rounded-[8px] pr-2 text-[14px] text-muted-foreground transition-colors hover:text-foreground">
      <ArrowLeft className="size-4" strokeWidth={1.75} /> {children}
    </Link>
  );
}

/** A card with a plain title row. */
export function Section({ title, description, action, className, children, id }: { title?: React.ReactNode; description?: React.ReactNode; action?: React.ReactNode; className?: string; children: React.ReactNode; id?: string }) {
  return (
    <section id={id} className={cn("surface p-5 sm:p-6", className)}>
      {(title || action) && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {title && <h2 className="text-[15px] font-medium">{title}</h2>}
            {description && <p className="mt-1 max-w-2xl text-[13px] leading-5 text-muted-foreground">{description}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** Label, figure, one line of context. Numbers only, no decoration. */
export function Stat({ label, value, sub, className }: { label: string; value: React.ReactNode; sub?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-[12px] border bg-card p-4", className)}>
      <p className="text-[13px] text-muted-foreground">{label}</p>
      <p className="tabular mt-2 font-mono text-[22px] leading-none text-foreground">{value}</p>
      {sub && <p className="mt-2 text-[12px] leading-4 text-muted-foreground">{sub}</p>}
    </div>
  );
}

/** A copyable field of listing copy. */
export function CopyField({ label, value, mono, multiline, count }: { label: string; value: string; mono?: boolean; multiline?: boolean; count?: boolean }) {
  return (
    <div className="group rounded-[12px] border bg-card p-4">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-[13px] text-muted-foreground">{label}</span>
        <span className="flex items-center gap-2">
          {count && <span className="tabular font-mono text-[12px] text-muted-foreground">{value.length} chars</span>}
          <button type="button" aria-label={`Copy ${label}`} onClick={() => copyText(value, `${label} copied`)} className="grid size-7 place-items-center rounded-[6px] text-muted-foreground transition-colors hover:bg-raised hover:text-foreground">
            <Copy className="size-3.5" strokeWidth={1.75} />
          </button>
        </span>
      </div>
      <p className={cn("break-words text-[14px] leading-[22px]", mono && "font-mono text-[12px] leading-5", multiline && "whitespace-pre-wrap")}>{value || "—"}</p>
    </div>
  );
}

/** A quiet notice with a coloured edge. `low` for a stop, `mid` for something to check. */
export function Notice({ tone, title, icon, children, className, role }: { tone: "low" | "mid" | "neutral"; title?: React.ReactNode; icon?: React.ReactNode; children?: React.ReactNode; className?: string; role?: "alert" | "status" }) {
  const color = tone === "low" ? "var(--score-low)" : tone === "mid" ? "var(--score-mid)" : "var(--steel)";
  return (
    <div role={role} className={cn("relative overflow-hidden rounded-[12px] border bg-card py-4 pl-5 pr-4 text-[14px] leading-[22px]", className)}>
      <span aria-hidden className="absolute inset-y-0 left-0 w-[3px]" style={{ background: color }} />
      {title && (
        <p className="mb-1 flex items-center gap-2 font-medium" style={{ color: tone === "neutral" ? undefined : color }}>
          {icon}
          {title}
        </p>
      )}
      {children}
    </div>
  );
}

/** One rule of the hard-filter checklist. */
export function CheckRow({ passed, unknown, label, detail }: { passed: boolean; unknown?: boolean; label: string; detail: string }) {
  return (
    <li className="flex items-start gap-3 py-2.5 text-[14px]">
      <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-[6px] bg-raised">
        {!passed ? <X aria-label="Failed" className="size-3.5 text-[var(--score-low)]" strokeWidth={2} /> : unknown ? <HelpCircle aria-label="Unknown" className="size-3.5 text-[var(--score-mid)]" strokeWidth={2} /> : <Check aria-label="Passed" className="size-3.5 text-[var(--score-great)]" strokeWidth={2} />}
      </span>
      <span className="min-w-0">
        <span className="font-medium">{label}</span>
        <span className="block break-words text-[13px] leading-5 text-muted-foreground">{detail}</span>
      </span>
    </li>
  );
}

/** Reasons behind a score, each with a small dot for its tone. */
export function Drivers({ drivers, limit = 5 }: { drivers: { label: string; detail: string; tone?: string }[]; limit?: number }) {
  return (
    <ul className="space-y-2">
      {drivers.slice(0, limit).map((d, i) => (
        <li key={`${d.label}-${i}`} className="flex items-start gap-2.5 text-[13px] leading-5">
          <span aria-hidden className={cn("mt-[7px] size-1.5 shrink-0 rounded-full", d.tone === "good" ? "bg-[var(--score-great)]" : d.tone === "bad" ? "bg-[var(--score-low)]" : "bg-[var(--steel)]")} />
          <span><span className="font-medium text-foreground">{d.label}</span> <span className="text-muted-foreground">{d.detail}</span></span>
        </li>
      ))}
    </ul>
  );
}

/** A small neutral chip for lists of words (interests, tags, keywords). */
export function Chip({ children, outline }: { children: React.ReactNode; outline?: boolean }) {
  return <span className={cn("inline-flex min-h-7 items-center rounded-[8px] px-2.5 py-1 text-[13px] leading-5", outline ? "border text-foreground" : "bg-raised text-secondary-foreground")}>{children}</span>;
}

/** Real supplier photos when there are any, the stamped crate otherwise. */
export function Gallery({ id, category, images, alt, className }: { id: string; category: CategoryOrOther; images: string[]; alt: string; className?: string }) {
  const [i, setI] = useState(0);
  const [broken, setBroken] = useState<readonly string[]>([]);
  const drop = (src: string) => setBroken((b) => (b.includes(src) ? b : [...b, src]));
  // only real web images that loaded: demo products carry demo:// placeholders that have no picture behind them
  const list = images.filter((u) => /^https?:\/\//i.test(u) && !broken.includes(u)).slice(0, 8);
  if (list.length === 0) return <ProductArt id={id} category={category} className={cn("aspect-square w-full", className)} />;
  const current = list[Math.min(i, list.length - 1)]!;
  return (
    <div className={cn("w-full", className)}>
      <div className="relative aspect-square overflow-hidden rounded-[12px] border bg-raised">
        {/* Supplier images load straight from the supplier: no image proxy holds a workspace's catalogue. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={current} alt={`${alt}, image ${i + 1} of ${list.length}`} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => drop(current)} className="absolute inset-0 size-full object-contain" />
      </div>
      {list.length > 1 && (
        <div className="mt-2 grid grid-cols-4 gap-2">
          {list.slice(0, 4).map((src, k) => (
            <button key={src} type="button" onClick={() => setI(k)} aria-label={`Show image ${k + 1}`} aria-pressed={k === i} className={cn("relative aspect-square overflow-hidden rounded-[8px] border bg-raised transition-colors", k === i ? "border-foreground" : "hover:border-input")}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => drop(src)} className="absolute inset-0 size-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Where each sale goes, as a waterfall: the price on top, each cost taking its bite, profit last.
 * Costs are neutral steps; only the profit carries the accent (or the negative colour when it is a loss).
 */
export function ProfitWaterfall({ price, parts, profit }: { price: number; parts: [string, number][]; profit: number }) {
  const scale = Math.max(price, 0.01);
  const rows = parts.map(([label, v], i) => {
    const left = price - parts.slice(0, i + 1).reduce((a, [, x]) => a + x, 0);
    return { label, v, start: Math.max(0, left), width: Math.max(0, Math.min(v, price)) };
  });
  const loss = profit <= 0;
  return (
    <div role="img" aria-label={`Of a ${usd(price)} sale: ${parts.map(([l, v]) => `${l} ${usd(v)}`).join(", ")}, profit ${usd(profit)}`}>
      <ul className="space-y-1.5">
        <Bar label="Selling price" value={usd(price)} start={0} width={100} fill="var(--foreground)" opacity={0.85} />
        {rows.map((r, i) => (
          <Bar key={r.label} label={r.label} value={`−${usd(r.v)}`} start={(r.start / scale) * 100} width={(r.width / scale) * 100} fill={`color-mix(in oklab, var(--kraft), var(--raised) ${Math.round((i / Math.max(1, rows.length)) * 50)}%)`} />
        ))}
        <Bar label={loss ? "Loss per sale" : "Profit per sale"} value={usd(profit)} start={0} width={(Math.abs(profit) / scale) * 100} fill={loss ? "var(--score-low)" : "var(--primary)"} strong />
      </ul>
    </div>
  );
}

function Bar({ label, value, start, width, fill, opacity = 1, strong }: { label: string; value: string; start: number; width: number; fill: string; opacity?: number; strong?: boolean }) {
  return (
    <li className="grid grid-cols-[112px_1fr_88px] items-center gap-3 text-[13px] sm:grid-cols-[136px_1fr_96px]">
      <span className={cn("truncate", strong ? "font-medium text-foreground" : "text-muted-foreground")}>{label}</span>
      <span className="relative h-6 rounded-[6px] bg-raised">
        <span className="absolute inset-y-0 rounded-[6px] transition-[left,width] duration-500 ease-stock" style={{ left: `${Math.min(100, Math.max(0, start))}%`, width: `${Math.max(0.8, Math.min(100, width))}%`, background: fill, opacity }} />
      </span>
      <span className={cn("tabular text-right font-mono", strong ? "text-foreground" : "text-muted-foreground")}>{value}</span>
    </li>
  );
}

/** Two-column key/value list with hairlines. */
export function KeyValues({ items, highlight }: { items: [string, React.ReactNode][]; highlight?: string }) {
  return (
    <dl className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k} className="flex items-baseline justify-between gap-3 border-b py-2.5 text-[14px] last:border-b-0 sm:[&:nth-last-child(2)]:border-b-0">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className={cn("tabular text-right font-mono text-[13px]", k === highlight ? "text-foreground" : "text-secondary-foreground")}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Block of preformatted text (Markdown, JSON-LD). */
export function Pre({ children, mono, className }: { children: React.ReactNode; mono?: boolean; className?: string }) {
  return <pre className={cn("scrollbar-thin max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-[10px] bg-raised p-4 text-[13px] leading-[22px]", mono && "whitespace-pre font-mono text-[12px] leading-5", className)}>{children}</pre>;
}
