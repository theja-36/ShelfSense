"use client";

/**
 * Stockroom scenes: the illustrated "moments" of each screen.
 * Motion only where it says something true: a belt runs while a job runs, a needle swings to a score,
 * crates drop in once when a page loads. All of it stops under prefers-reduced-motion.
 */
import { useId, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { Barcode, Crate, FloorShadow, Forklift, Pallet, ShelfUnit } from "./primitives";

type ArtProps = { className?: string; title?: string };

function Svg({ viewBox, className, title, children, live }: ArtProps & { viewBox: string; children: React.ReactNode; live?: boolean }) {
  return (
    <svg viewBox={viewBox} className={cn("block h-auto w-full", className)} role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-label={title} data-live-motion={live ? "" : undefined}>
      {children}
    </svg>
  );
}

const drop = (i: number): CSSProperties => ({ animation: `box-drop 560ms var(--ease) ${120 + i * 70}ms both` });

/** The big stockroom: shelving full of crates, a pallet stack and a forklift. Landing hero and sign-in. */
export function StockroomScene({ className, title }: ArtProps) {
  return (
    <Svg viewBox="0 0 640 460" className={className} title={title}>
      <rect x={0} y={388} width={640} height={72} fill="var(--floor)" />
      <path d="M0 388 H640" stroke="var(--border)" />
      {/* floor markings */}
      <path d="M40 430 H300 M340 430 H600" stroke="var(--hivis)" strokeWidth={3} strokeDasharray="22 14" opacity={0.55} />

      <FloorShadow cx={270} cy={392} rx={210} ry={10} />
      <ShelfUnit x={90} y={60} w={340} h={330} levels={[150, 250, 350]} d={56} />
      {/* top shelf */}
      <Crate x={110} y={98} w={78} h={52} label style={drop(0)} />
      <Crate x={196} y={112} w={58} h={38} tone="white" tape={false} style={drop(1)} />
      <Crate x={262} y={90} w={92} h={60} style={drop(2)} />
      <Crate x={362} y={116} w={48} h={34} tone="hivis" tape={false} style={drop(3)} />
      {/* middle shelf */}
      <Crate x={108} y={190} w={64} h={60} style={drop(4)} />
      <Crate x={180} y={206} w={86} h={44} label style={drop(5)} />
      <Crate x={274} y={214} w={44} h={36} tone="white" tape={false} style={drop(6)} />
      <Crate x={326} y={196} w={84} h={54} style={drop(7)} />
      {/* bottom shelf */}
      <Crate x={112} y={300} w={100} h={50} label style={drop(8)} />
      <Crate x={222} y={312} w={60} h={38} style={drop(9)} />
      <Crate x={292} y={296} w={70} h={54} tone="white" tape={false} label style={drop(10)} />

      {/* aisle sign */}
      <g>
        <path d="M228 0 V28 M292 0 V28" stroke="var(--steel)" strokeWidth={2} />
        <rect x={214} y={26} width={92} height={28} rx={4} fill="var(--shelf)" />
        <rect x={224} y={36} width={10} height={8} rx={1.5} fill="var(--hivis)" />
        <rect x={240} y={37} width={54} height={6} rx={1.5} fill="var(--steel-light)" opacity={0.8} />
      </g>

      {/* pallet stack on the left */}
      <FloorShadow cx={52} cy={394} rx={52} ry={7} />
      <Pallet x={6} y={384} w={86} d={34} />
      <Crate x={10} y={340} w={74} h={44} d={34} style={drop(11)} />
      <Crate x={18} y={306} w={58} h={34} d={30} tone="white" tape={false} style={drop(12)} />

      {/* forklift lifting a crate toward the shelf */}
      <Forklift x={448} y={286} scale={1.05} lift={0.34} style={{ animation: "forklift-nudge 6s var(--ease) infinite" }} />
    </Svg>
  );
}

/** Conveyor belt with a scan gate. `running` moves crates through the gate; idle shows them waiting. */
export function ConveyorArt({ running = false, className, title, crates = 4 }: ArtProps & { running?: boolean; crates?: number }) {
  const rollers = Array.from({ length: 19 }, (_, i) => 18 + i * 25);
  const n = Math.max(1, Math.min(crates, 5));
  const dur = 7.5;
  const clip = `belt-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <Svg viewBox="0 0 480 150" className={className} title={title} live>
      <FloorShadow cx={240} cy={142} rx={230} ry={5} />
      {/* legs */}
      {[30, 160, 320, 450].map((x) => (
        <rect key={x} x={x} y={112} width={6} height={30} fill="var(--steel-dark)" />
      ))}
      {/* belt body */}
      <rect x={6} y={98} width={468} height={16} rx={8} fill="var(--shelf)" />
      <g>
        {rollers.map((x) => (
          <g key={x} style={running ? { animation: "roller-spin 0.9s linear infinite", transformBox: "fill-box", transformOrigin: "center" } : undefined}>
            <circle cx={x} cy={106} r={5} fill="var(--steel)" />
            <rect x={x - 0.75} y={102} width={1.5} height={8} fill="var(--steel-light)" />
          </g>
        ))}
      </g>
      {/* belt surface with moving ribs */}
      <clipPath id={clip}><rect x={8} y={92} width={464} height={7} rx={3} /></clipPath>
      <rect x={8} y={92} width={464} height={7} rx={3} fill="var(--steel-dark)" />
      <g clipPath={`url(#${clip})`}>
        <g style={running ? ({ animation: "belt-run 0.6s linear infinite", "--belt-step": "24px" } as CSSProperties) : undefined}>
          {Array.from({ length: 22 }, (_, i) => (
            <rect key={i} x={-24 + i * 24} y={92} width={2} height={7} fill="var(--steel)" />
          ))}
        </g>
      </g>

      {/* crates */}
      {running
        ? Array.from({ length: n }, (_, i) => (
            <g key={i} style={{ animation: `parcel-ride ${dur}s linear ${(-dur / n) * i}s infinite`, "--ride-from": "-70px", "--ride-to": "500px" } as CSSProperties}>
              <Crate x={0} y={62 - (i % 2) * 8} w={(i % 2 ? 40 : 52)} h={30 + (i % 2) * 8} d={24} tone={i === 1 ? "white" : "kraft"} tape={i !== 1} label={i % 2 === 0} />
            </g>
          ))
        : [40, 132, 330].slice(0, Math.min(3, n)).map((x, i) => (
            <Crate key={x} x={x} y={62 - (i % 2) * 8} w={i % 2 ? 40 : 52} h={30 + (i % 2) * 8} d={24} tone={i === 1 ? "white" : "kraft"} tape={i !== 1} label={i % 2 === 0} />
          ))}

      {/* scan gate */}
      <g>
        <rect x={222} y={14} width={8} height={86} fill="var(--shelf)" />
        <rect x={270} y={14} width={8} height={86} fill="var(--shelf)" />
        <rect x={216} y={8} width={68} height={14} rx={3} fill="var(--shelf)" />
        <rect x={228} y={22} width={44} height={2} fill={running ? "var(--hivis)" : "var(--steel)"} opacity={running ? 0.9 : 0.5} className={running ? "anim-beacon" : undefined} />
        <circle cx={250} cy={15} r={3.2} fill={running ? "var(--hivis)" : "var(--steel)"} className={running ? "anim-beacon" : undefined} />
      </g>
    </Svg>
  );
}

/** Platform scale weighing a crate; the needle swings to `value` (0–100). Null leaves it at rest. */
/** Trig differs in the last digits between server and browser: round so hydration matches. */
const r2 = (n: number) => Math.round(n * 100) / 100;

export function ScaleArt({ value, className, title }: ArtProps & { value: number | null }) {
  const angle = r2(value == null ? -120 : -120 + (Math.max(0, Math.min(100, value)) / 100) * 240);
  const arc = (from: number, to: number, color: string) => {
    const r = 46, cx = 110, cy = 82;
    const a0 = ((from - 90) * Math.PI) / 180, a1 = ((to - 90) * Math.PI) / 180;
    return <path d={`M${r2(cx + r * Math.cos(a0))} ${r2(cy + r * Math.sin(a0))} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${r2(cx + r * Math.cos(a1))} ${r2(cy + r * Math.sin(a1))}`} stroke={color} strokeWidth={6} fill="none" />;
  };
  return (
    <Svg viewBox="0 0 220 220" className={className} title={title}>
      <FloorShadow cx={110} cy={206} rx={92} ry={7} />
      {/* dial */}
      <rect x={104} y={122} width={12} height={44} fill="var(--steel-dark)" />
      <circle cx={110} cy={82} r={62} fill="var(--shelf)" />
      <circle cx={110} cy={82} r={55} fill="var(--label)" />
      {arc(-120, -24, "var(--score-low)")}
      {arc(-24, 24, "var(--score-mid)")}
      {arc(24, 72, "var(--score-good)")}
      {arc(72, 120, "var(--score-great)")}
      {Array.from({ length: 11 }, (_, i) => {
        const a = ((-120 + i * 24 - 90) * Math.PI) / 180;
        return <line key={i} x1={r2(110 + 36 * Math.cos(a))} y1={r2(82 + 36 * Math.sin(a))} x2={r2(110 + 40 * Math.cos(a))} y2={r2(82 + 40 * Math.sin(a))} stroke="var(--art-line)" strokeOpacity={0.5} strokeWidth={1.5} />;
      })}
      <g style={{ transform: `rotate(${angle}deg)`, transformOrigin: "110px 82px", transition: "transform 900ms var(--ease)" }}>
        <path d="M108 86 L110 38 L112 86 Z" fill="var(--hivis-dark)" />
      </g>
      <circle cx={110} cy={82} r={6} fill="var(--shelf)" />
      {/* platform */}
      <polygon points="30,168 190,168 204,158 44,158" fill="var(--steel-light)" />
      <rect x={30} y={168} width={160} height={14} fill="var(--steel)" />
      <polygon points="190,168 204,158 204,172 190,182" fill="var(--steel-dark)" />
      <rect x={38} y={182} width={10} height={20} fill="var(--shelf)" />
      <rect x={172} y={182} width={10} height={20} fill="var(--shelf)" />
      <Crate x={62} y={124} w={68} h={42} d={26} label />
    </Svg>
  );
}

/** An empty shelf waiting for stock. Empty states. */
export function EmptyShelfArt({ className, title }: ArtProps) {
  return (
    <Svg viewBox="0 0 300 200" className={className} title={title}>
      <FloorShadow cx={150} cy={188} rx={128} ry={6} />
      <ShelfUnit x={44} y={28} w={200} h={160} levels={[84, 136, 184]} d={40} />
      {/* one lone tag hanging from the top shelf */}
      <g>
        <path d="M150 89 V104" stroke="var(--steel-dark)" strokeWidth={1} />
        <path d="M140 104 H160 L164 110 V124 H136 V110 Z" fill="var(--tape)" />
        <circle cx={150} cy={109} r={2} fill="var(--floor)" />
        <rect x={142} y={115} width={16} height={2.5} rx={1} fill="var(--kraft-ink)" opacity={0.6} />
      </g>
      {/* outline where a crate used to sit */}
      <rect x={70} y={150} width={56} height={34} fill="none" stroke="var(--steel)" strokeDasharray="4 4" opacity={0.7} />
    </Svg>
  );
}

export interface Dock {
  label: string;
  state: "open" | "closed" | "empty";
}

/** A row of loading-dock doors: one per supplier connection. Open = connected and receiving. */
export function DockArt({ docks, className, title }: ArtProps & { docks: Dock[] }) {
  const n = Math.max(1, docks.length);
  const dw = 112, gap = 22, pad = 24;
  const width = pad * 2 + n * dw + (n - 1) * gap;
  return (
    <Svg viewBox={`0 0 ${width} 190`} className={className} title={title}>
      {/* wall */}
      <rect x={0} y={18} width={width} height={142} fill="var(--raised)" />
      {Array.from({ length: Math.ceil(width / 40) }, (_, i) => (
        <rect key={i} x={i * 40} y={18} width={1} height={142} fill="var(--border)" />
      ))}
      <rect x={0} y={10} width={width} height={10} fill="var(--shelf)" />
      {/* dock apron */}
      <rect x={0} y={160} width={width} height={30} fill="var(--floor)" />
      <path d={`M0 160 H${width}`} stroke="var(--border)" />
      {docks.map((d, i) => {
        const x = pad + i * (dw + gap);
        return (
          <g key={d.label + i}>
            {/* number plate */}
            <rect x={x + dw / 2 - 14} y={26} width={28} height={14} rx={2} fill="var(--shelf)" />
            <rect x={x + dw / 2 - 8} y={31} width={16} height={4} rx={1} fill={d.state === "open" ? "var(--hivis)" : "var(--steel-light)"} opacity={d.state === "open" ? 1 : 0.6} />
            {/* frame */}
            <rect x={x} y={46} width={dw} height={114} fill="var(--shelf)" />
            <rect x={x + 6} y={52} width={dw - 12} height={108} fill={d.state === "empty" ? "var(--raised)" : "var(--art-line)"} opacity={d.state === "empty" ? 1 : 0.85} />
            {d.state === "open" && (
              <g>
                <Crate x={x + 14} y={126} w={36} h={30} d={20} />
                <Crate x={x + 54} y={132} w={30} h={24} d={18} tone="white" tape={false} />
                <Crate x={x + 22} y={104} w={28} h={22} d={16} label />
              </g>
            )}
            {d.state === "empty" ? (
              <g>
                <rect x={x + 6} y={52} width={dw - 12} height={108} fill="none" stroke="var(--steel)" strokeDasharray="5 5" />
                <path d={`M${x + dw / 2 - 9} 106 H${x + dw / 2 + 9} M${x + dw / 2} 97 V115`} stroke="var(--steel-dark)" strokeWidth={2.5} strokeLinecap="round" />
              </g>
            ) : (
              <g style={{ transformOrigin: `${x}px 52px`, transform: `scaleY(${d.state === "open" ? 0.22 : 1})`, transition: "transform 700ms var(--ease)" }}>
                <rect x={x + 6} y={52} width={dw - 12} height={108} fill="var(--steel-light)" />
                {Array.from({ length: 13 }, (_, k) => (
                  <rect key={k} x={x + 6} y={52 + k * 8.3} width={dw - 12} height={1.4} fill="var(--steel)" />
                ))}
                <rect x={x + dw / 2 - 10} y={150} width={20} height={4} rx={1} fill="var(--steel-dark)" />
              </g>
            )}
            {/* bumpers */}
            <rect x={x - 6} y={140} width={6} height={18} rx={1} fill="var(--art-line)" opacity={0.7} />
            <rect x={x + dw} y={140} width={6} height={18} rx={1} fill="var(--art-line)" opacity={0.7} />
            {/* yellow-black safety stripe on the apron */}
            <rect x={x} y={162} width={dw} height={5} fill="var(--hivis)" opacity={d.state === "open" ? 0.9 : 0.35} />
          </g>
        );
      })}
    </Svg>
  );
}

/** Crates stacked on a pallet up to a capacity line: how much of a budget is used. */
export function PalletMeterArt({ used, cap, className, title }: ArtProps & { used: number; cap: number }) {
  const slots = 12; // 4 columns × 3 rows
  const ratio = cap > 0 ? Math.max(0, Math.min(1, used / cap)) : 0;
  const filled = used > 0 ? Math.max(1, Math.round(ratio * slots)) : 0;
  const cells = Array.from({ length: slots }, (_, i) => ({ col: i % 4, row: Math.floor(i / 4), on: i < filled }));
  return (
    <Svg viewBox="0 0 220 170" className={className} title={title}>
      <FloorShadow cx={104} cy={160} rx={96} ry={6} />
      <Pallet x={14} y={150} w={176} d={28} />
      {/* capacity line */}
      <path d="M6 36 H214" stroke="var(--hivis)" strokeWidth={2} strokeDasharray="6 5" />
      {cells.map(({ col, row, on }, i) =>
        on ? (
          <Crate key={i} x={18 + col * 43} y={112 - row * 38} w={40} h={36} d={16} tone={ratio >= 1 && row === 2 ? "hivis" : "kraft"} tape={ratio < 1 || row !== 2} label={(i * 7) % 5 === 0} style={drop(i)} />
        ) : (
          <rect key={i} x={18 + col * 43} y={112 - row * 38} width={40} height={36} fill="none" stroke="var(--steel)" strokeDasharray="3 4" opacity={0.6} />
        ),
      )}
    </Svg>
  );
}

/** A sealed parcel with its shipping label: exports. */
export function ParcelArt({ className, title, count }: ArtProps & { count?: number }) {
  const stack = Math.max(1, Math.min(count ?? 1, 3));
  return (
    <Svg viewBox="0 0 240 190" className={className} title={title}>
      <FloorShadow cx={114} cy={178} rx={100} ry={7} />
      {stack >= 2 && <Crate x={8} y={134} w={46} h={40} d={24} style={drop(1)} />}
      <Crate x={46} y={74} w={112} h={100} d={52} style={drop(0)}>
        <g>
          <rect x={60} y={104} width={64} height={46} rx={3} fill="var(--label)" />
          <rect x={66} y={110} width={30} height={3} rx={1} fill="var(--art-line)" opacity={0.45} />
          <rect x={66} y={117} width={22} height={3} rx={1} fill="var(--art-line)" opacity={0.3} />
          <Barcode x={66} y={126} w={50} h={18} />
          <path d="M132 134 l8 -8 l8 8 M140 126 V146" stroke="var(--art-line)" strokeOpacity={0.55} strokeWidth={2} fill="none" />
        </g>
      </Crate>
      {stack >= 3 && <Crate x={176} y={126} w={44} h={48} d={22} tone="white" tape={false} style={drop(2)} />}
    </Svg>
  );
}

/** Three crates stacking while something loads. */
export function LoadingStackArt({ className, title = "Loading" }: ArtProps) {
  return (
    <Svg viewBox="0 0 120 110" className={className} title={title} live>
      <FloorShadow cx={58} cy={102} rx={48} ry={5} />
      <g className="anim-stack" style={{ animationDelay: "0ms" }}><Crate x={18} y={66} w={44} h={34} d={20} label /></g>
      <g className="anim-stack" style={{ animationDelay: "260ms" }}><Crate x={64} y={72} w={34} h={28} d={18} tone="white" tape={false} /></g>
      <g className="anim-stack" style={{ animationDelay: "520ms" }}><Crate x={30} y={38} w={36} h={28} d={18} /></g>
    </Svg>
  );
}

/** A misplaced crate with a question-mark tag: not found. */
export function LostCrateArt({ className, title }: ArtProps) {
  return (
    <Svg viewBox="0 0 240 180" className={className} title={title}>
      <FloorShadow cx={118} cy={166} rx={96} ry={7} />
      <g transform="rotate(-9 110 120)">
        <Crate x={62} y={84} w={96} h={78} d={44} />
      </g>
      <path d="M158 64 Q170 74 172 92" stroke="var(--steel-dark)" strokeWidth={1.2} fill="none" />
      <g transform="rotate(12 182 108)">
        <path d="M168 92 H196 L202 100 V124 H168 Z" fill="var(--tape)" />
        <circle cx={176} cy={100} r={2.4} fill="var(--floor)" />
        <path d="M182 104 q0 -6 6 -6 q6 0 6 5 q0 4 -5 6 v3 M189 119 v0.5" stroke="var(--kraft-ink)" strokeWidth={2.2} strokeLinecap="round" fill="none" />
      </g>
      <path d="M22 168 H218" stroke="var(--hivis)" strokeWidth={3} strokeDasharray="18 12" opacity={0.5} />
    </Svg>
  );
}

/** A toppled stack: something went wrong. */
export function SpilledCratesArt({ className, title }: ArtProps) {
  return (
    <Svg viewBox="0 0 260 180" className={className} title={title}>
      <FloorShadow cx={130} cy={166} rx={112} ry={7} />
      <Crate x={36} y={110} w={72} h={56} d={34} label />
      <g transform="rotate(-24 150 130)"><Crate x={118} y={104} w={64} h={50} d={30} /></g>
      <g transform="rotate(38 206 150)"><Crate x={190} y={124} w={40} h={32} d={20} tone="white" tape={false} /></g>
      {/* torn tape */}
      <path d="M118 74 l10 6 l-4 6 l10 4" stroke="var(--tape)" strokeWidth={5} strokeLinecap="round" fill="none" />
      {/* cone */}
      <g transform="translate(214 120)">
        <path d="M0 46 L12 0 L24 46 Z" fill="var(--hivis)" />
        <rect x={4} y={18} width={16} height={5} fill="var(--label)" />
        <rect x={-4} y={44} width={32} height={5} rx={1} fill="var(--hivis-dark)" />
      </g>
    </Svg>
  );
}

/** Small forklift alone, for onboarding and connect prompts. */
export function ForkliftArt({ className, title, lift = 0.4 }: ArtProps & { lift?: number }) {
  return (
    <Svg viewBox="-50 0 190 130" className={className} title={title}>
      <Forklift x={0} y={6} lift={lift} />
    </Svg>
  );
}
