/**
 * Stockroom art primitives. Flat 2.5D inventory objects drawn in SVG with theme variables,
 * so every illustration follows light and night-shift (dark) mode.
 * Projection: front face is a plain rectangle, depth goes up and to the right.
 */
import type { CSSProperties, ReactNode } from "react";

export type Tone = "kraft" | "white" | "hivis" | "steel";

const TONES: Record<Tone, { front: string; top: string; side: string }> = {
  kraft: { front: "var(--kraft)", top: "var(--kraft-top)", side: "var(--kraft-side)" },
  white: { front: "var(--label)", top: "color-mix(in oklab, var(--label), white 40%)", side: "var(--steel-light)" },
  hivis: { front: "var(--hivis)", top: "color-mix(in oklab, var(--hivis), white 22%)", side: "var(--hivis-dark)" },
  steel: { front: "var(--steel)", top: "var(--steel-light)", side: "var(--steel-dark)" },
};

export const depth = (d: number) => ({ dx: d * 0.5, dy: d * 0.32 });

export interface CrateProps {
  x: number;
  y: number;
  w: number;
  h: number;
  /** depth of the box; defaults to half its width */
  d?: number;
  tone?: Tone;
  tape?: boolean;
  label?: boolean;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

/** A cardboard crate: front, top and right side, with packing tape and an optional shipping label. */
export function Crate({ x, y, w, h, d = w * 0.5, tone = "kraft", tape = true, label = false, className, style, children }: CrateProps) {
  const { dx, dy } = depth(d);
  const c = TONES[tone];
  const tw = Math.max(3, w * 0.16);
  const mid = x + w / 2;
  return (
    <g className={className} style={style}>
      <polygon points={`${x},${y} ${x + w},${y} ${x + w + dx},${y - dy} ${x + dx},${y - dy}`} fill={c.top} />
      <polygon points={`${x + w},${y} ${x + w + dx},${y - dy} ${x + w + dx},${y + h - dy} ${x + w},${y + h}`} fill={c.side} />
      <rect x={x} y={y} width={w} height={h} fill={c.front} />
      {tape && tone !== "steel" && (
        <>
          <polygon points={`${mid - tw / 2},${y} ${mid + tw / 2},${y} ${mid + tw / 2 + dx},${y - dy} ${mid - tw / 2 + dx},${y - dy}`} fill="var(--tape)" opacity={tone === "kraft" ? 0.9 : 0.55} />
          <rect x={mid - tw / 2} y={y} width={tw} height={h * 0.24} fill="var(--tape)" opacity={tone === "kraft" ? 0.9 : 0.55} />
        </>
      )}
      {label && <ShippingLabel x={x + w * 0.1} y={y + h * 0.44} w={w * 0.42} h={h * 0.4} />}
      <path d={`M${x},${y} H${x + w} V${y + h}`} fill="none" stroke="var(--art-line)" strokeOpacity={0.14} strokeWidth={0.8} />
      {children}
    </g>
  );
}

/** White label with address lines and a barcode. */
export function ShippingLabel({ x, y, w, h }: { x: number; y: number; w: number; h: number }) {
  const bars = [0.6, 1.6, 0.6, 0.6, 1.2, 0.6, 1.8, 0.6, 1, 0.6, 1.4, 0.6];
  let bx = x + w * 0.1;
  const step = (w * 0.8) / bars.reduce((a, b) => a + b + 0.8, 0);
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={Math.min(2, w * 0.06)} fill="var(--label)" />
      <rect x={x + w * 0.1} y={y + h * 0.14} width={w * 0.5} height={Math.max(1, h * 0.07)} fill="var(--art-line)" opacity={0.35} />
      <rect x={x + w * 0.1} y={y + h * 0.28} width={w * 0.34} height={Math.max(1, h * 0.07)} fill="var(--art-line)" opacity={0.22} />
      {bars.map((b, i) => {
        const r = <rect key={i} x={bx} y={y + h * 0.5} width={b * step} height={h * 0.36} fill="var(--art-line)" opacity={0.7} />;
        bx += (b + 0.8) * step;
        return r;
      })}
    </g>
  );
}

/** A wooden pallet seen from the front. */
export function Pallet({ x, y, w, d = 30 }: { x: number; y: number; w: number; d?: number }) {
  const { dx, dy } = depth(d);
  const h = 9;
  return (
    <g>
      <polygon points={`${x},${y} ${x + w},${y} ${x + w + dx},${y - dy} ${x + dx},${y - dy}`} fill="color-mix(in oklab, var(--pallet), white 18%)" />
      <rect x={x} y={y} width={w} height={3} fill="var(--pallet)" />
      {[0, 0.5, 1].map((f) => (
        <rect key={f} x={x + f * (w - 10)} y={y + 3} width={10} height={h - 3} fill="var(--pallet)" />
      ))}
      <rect x={x} y={y + h - 2} width={w} height={2} fill="color-mix(in oklab, var(--pallet), black 18%)" />
      <polygon points={`${x + w},${y} ${x + w + dx},${y - dy} ${x + w + dx},${y + h - dy} ${x + w},${y + h}`} fill="color-mix(in oklab, var(--pallet), black 22%)" />
    </g>
  );
}

/** Steel shelving: uprights plus shelf boards at the given heights (y of each board's top edge). */
export function ShelfUnit({ x, y, w, h, levels, d = 44 }: { x: number; y: number; w: number; h: number; levels: number[]; d?: number }) {
  const { dx, dy } = depth(d);
  return (
    <g>
      {/* back uprights */}
      <rect x={x + dx} y={y - dy} width={5} height={h} fill="var(--steel-dark)" opacity={0.55} />
      <rect x={x + w + dx - 5} y={y - dy} width={5} height={h} fill="var(--steel-dark)" opacity={0.55} />
      {levels.map((ly) => (
        <g key={ly}>
          <polygon points={`${x},${ly} ${x + w},${ly} ${x + w + dx},${ly - dy} ${x + dx},${ly - dy}`} fill="var(--steel-light)" />
          <rect x={x} y={ly} width={w} height={5} fill="var(--steel)" />
          <polygon points={`${x + w},${ly} ${x + w + dx},${ly - dy} ${x + w + dx},${ly + 5 - dy} ${x + w},${ly + 5}`} fill="var(--steel-dark)" />
        </g>
      ))}
      {/* front uprights */}
      <rect x={x - 2} y={y} width={6} height={h} fill="var(--shelf)" />
      <rect x={x + w - 4} y={y} width={6} height={h} fill="var(--shelf)" />
      {Array.from({ length: Math.floor(h / 14) }).map((_, i) => (
        <g key={i} fill="var(--steel-light)" opacity={0.5}>
          <rect x={x} y={y + 6 + i * 14} width={2} height={4} />
          <rect x={x + w - 2} y={y + 6 + i * 14} width={2} height={4} />
        </g>
      ))}
    </g>
  );
}

/** Soft contact shadow on the floor. */
export function FloorShadow({ cx, cy, rx, ry = rx * 0.12 }: { cx: number; cy: number; rx: number; ry?: number }) {
  return <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill="var(--art-shadow)" />;
}

/** A forklift facing left with its forks at `lift` (0 floor .. 1 top of mast), optionally carrying a crate. */
export function Forklift({ x, y, scale = 1, lift = 0.2, load = true, flip = false, className, style }: { x: number; y: number; scale?: number; lift?: number; load?: boolean; flip?: boolean; className?: string; style?: CSSProperties }) {
  const forkY = 92 - lift * 70;
  return (
    <g className={className} style={style}>
    <g transform={`translate(${x} ${y}) scale(${flip ? -scale : scale} ${scale})`}>
      <FloorShadow cx={64} cy={112} rx={62} ry={6} />
      {/* mast */}
      <rect x={22} y={10} width={6} height={98} fill="var(--steel-dark)" />
      <rect x={32} y={10} width={6} height={98} fill="var(--shelf)" />
      <rect x={20} y={10} width={20} height={4} fill="var(--shelf)" />
      {/* forks and carriage */}
      <rect x={14} y={forkY - 16} width={26} height={18} rx={1} fill="var(--shelf)" />
      <rect x={-34} y={forkY} width={52} height={4} fill="var(--shelf)" />
      {load && <Crate x={-32} y={forkY - 30} w={44} h={30} d={22} label />}
      {/* body */}
      <path d="M40 66 H104 Q112 66 112 74 V102 H40 Z" fill="var(--hivis)" />
      <rect x={40} y={92} width={72} height={10} fill="var(--hivis-dark)" />
      <rect x={96} y={52} width={22} height={50} rx={3} fill="var(--shelf)" />
      {/* cab */}
      <path d="M48 66 V24 H92 L100 66" fill="none" stroke="var(--shelf)" strokeWidth={4} strokeLinejoin="round" />
      <rect x={46} y={20} width={50} height={5} rx={2} fill="var(--shelf)" />
      <path d="M70 66 V48 Q70 42 76 42 H86 V66 Z" fill="var(--steel-dark)" />
      <circle cx={92} cy={16} r={3.4} fill="var(--hivis)" className="anim-beacon" />
      {/* wheels */}
      <circle cx={56} cy={104} r={11} fill="var(--shelf)" />
      <circle cx={56} cy={104} r={4.5} fill="var(--steel-light)" />
      <circle cx={100} cy={106} r={8} fill="var(--shelf)" />
      <circle cx={100} cy={106} r={3} fill="var(--steel-light)" />
    </g>
    </g>
  );
}

/** Thin barcode strip, used as a quiet signature inside art. */
export function Barcode({ x, y, w, h, opacity = 0.75 }: { x: number; y: number; w: number; h: number; opacity?: number }) {
  const pattern = [1, 2, 1, 1, 3, 1, 2, 1, 1, 2, 3, 1, 1, 2, 1, 3];
  const total = pattern.reduce((a, b) => a + b + 1, 0);
  const u = w / total;
  let cx = x;
  return (
    <g opacity={opacity}>
      {pattern.map((p, i) => {
        const r = <rect key={i} x={cx} y={y} width={p * u} height={h} fill="var(--art-line)" />;
        cx += (p + 1) * u;
        return r;
      })}
    </g>
  );
}
