import { cn } from "@/lib/utils";
import { Crate, FloorShadow } from "@/components/art/primitives";

/**
 * Hard filters: two crates leave inspection. One gets a green "passed" tag and moves on,
 * the other is set aside with an orange tag that names the reason.
 */
export function FilterArt({ className, title }: { className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 260 150" className={cn("block h-auto w-full", className)} role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      <FloorShadow cx={128} cy={136} rx={118} ry={6} />
      {/* inspection table */}
      <rect x={16} y={110} width={150} height={8} rx={2} fill="var(--steel)" />
      <rect x={24} y={118} width={6} height={20} fill="var(--steel-dark)" />
      <rect x={152} y={118} width={6} height={20} fill="var(--steel-dark)" />

      {/* passed crate with a green tag */}
      <Crate x={34} y={66} w={62} h={44} d={28} label />
      <path d="M96 74 Q104 76 106 84" stroke="var(--steel-dark)" strokeWidth={1} fill="none" />
      <g transform="rotate(8 112 92)">
        <path d="M100 84 H122 L127 90 V104 H100 Z" fill="var(--label)" stroke="var(--border)" />
        <circle cx={106} cy={90} r={1.8} fill="var(--floor)" />
        <path d="M108 96 l4 4 l8 -9" stroke="var(--score-great)" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      </g>

      {/* set-aside crate, tipped, with an orange reason tag */}
      <g transform="rotate(-10 204 112)">
        <Crate x={178} y={92} w={50} h={40} d={24} tone="white" tape={false} />
      </g>
      <path d="M226 74 Q236 80 236 92" stroke="var(--steel-dark)" strokeWidth={1} fill="none" />
      <g transform="rotate(-6 238 96)">
        <path d="M226 90 H248 L253 96 V110 H226 Z" fill="var(--hivis)" />
        <circle cx={232} cy={96} r={1.8} fill="var(--floor)" />
        <path d="M236 98 l8 8 M244 98 l-8 8" stroke="var(--label)" strokeWidth={2.2} strokeLinecap="round" />
      </g>
    </svg>
  );
}
