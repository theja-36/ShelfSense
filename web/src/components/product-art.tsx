import { PawPrint, SprayCan, ChefHat, Droplet, Dumbbell, Car, Cpu, Baby, Tent, Lamp, Package } from "lucide-react";
import type { CategoryOrOther } from "@/lib/types";
import { ProductPhoto } from "@/components/product-photo";
import { cn } from "@/lib/utils";

export const CATEGORY_ICON = {
  "Pet Supplies": PawPrint,
  "Home & Cleaning": SprayCan,
  "Kitchen Gadgets": ChefHat,
  "Beauty & Personal Care": Droplet,
  "Fitness & Wellness": Dumbbell,
  "Car Accessories": Car,
  "Tech Accessories": Cpu,
  "Baby & Kids": Baby,
  "Outdoor & Travel": Tent,
  "Home Decor & Lighting": Lamp,
  Other: Package,
} as const satisfies Record<CategoryOrOther, unknown>;

/** Hue per category, used by the Media Studio canvas templates. */
export const CATEGORY_HUE: Record<CategoryOrOther, number> = {
  "Pet Supplies": 55,
  "Home & Cleaning": 200,
  "Kitchen Gadgets": 30,
  "Beauty & Personal Care": 350,
  "Fitness & Wellness": 160,
  "Car Accessories": 250,
  "Tech Accessories": 275,
  "Baby & Kids": 320,
  "Outdoor & Travel": 140,
  "Home Decor & Lighting": 300,
  Other: 220,
};

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

/**
 * Placeholder product art: a crate stamped with the category. Generated, never a supplier photo.
 * Three crate shapes and two tones vary by id so a list does not look copy-pasted.
 */
export function ProductArt({ id, category, className, iconClassName }: { id: string; category: CategoryOrOther; className?: string; iconClassName?: string }) {
  const Icon = CATEGORY_ICON[category];
  const h = hash(id);
  const shape = [
    { x: 20, y: 40, w: 54, h: 42 },
    { x: 24, y: 34, w: 46, h: 48 },
    { x: 16, y: 46, w: 62, h: 36 },
  ][h % 3]!;
  const white = h % 5 === 0;
  const d = shape.w * 0.5, dx = d * 0.5, dy = d * 0.32;
  const front = white ? "var(--label)" : "var(--kraft)";
  const top = white ? "color-mix(in oklab, var(--label), white 40%)" : "var(--kraft-top)";
  const side = white ? "var(--steel-light)" : "var(--kraft-side)";
  const mid = shape.x + shape.w / 2, tw = shape.w * 0.16;
  const cx = shape.x + shape.w / 2, cy = shape.y + shape.h * 0.6;
  return (
    <div className={cn("relative overflow-hidden rounded-[10px] bg-raised", className)} aria-hidden>
      <svg viewBox="0 0 100 100" className="absolute inset-0 size-full">
        <ellipse cx={52} cy={shape.y + shape.h + 3} rx={40} ry={4} fill="var(--art-shadow)" />
        <polygon points={`${shape.x},${shape.y} ${shape.x + shape.w},${shape.y} ${shape.x + shape.w + dx},${shape.y - dy} ${shape.x + dx},${shape.y - dy}`} fill={top} />
        <polygon points={`${shape.x + shape.w},${shape.y} ${shape.x + shape.w + dx},${shape.y - dy} ${shape.x + shape.w + dx},${shape.y + shape.h - dy} ${shape.x + shape.w},${shape.y + shape.h}`} fill={side} />
        <rect x={shape.x} y={shape.y} width={shape.w} height={shape.h} fill={front} />
        {!white && (
          <>
            <polygon points={`${mid - tw / 2},${shape.y} ${mid + tw / 2},${shape.y} ${mid + tw / 2 + dx},${shape.y - dy} ${mid - tw / 2 + dx},${shape.y - dy}`} fill="var(--tape)" opacity={0.9} />
            <rect x={mid - tw / 2} y={shape.y} width={tw} height={shape.h * 0.22} fill="var(--tape)" opacity={0.9} />
          </>
        )}
      </svg>
      <Icon className={cn("absolute size-[26%] -translate-x-1/2 -translate-y-1/2 text-[var(--kraft-ink)]", white && "text-[var(--steel-dark)]", iconClassName)} style={{ left: `${cx}%`, top: `${cy}%` }} strokeWidth={1.6} />
    </div>
  );
}

/** A real supplier photo when there is one, the crate art otherwise (also when the photo fails to load). */
export function ProductThumb({ id, category, image, alt, className }: { id: string; category: CategoryOrOther; image?: string | null; alt?: string; className?: string }) {
  return <ProductPhoto id={id} category={category} image={image} alt={alt} className={className} />;
}
