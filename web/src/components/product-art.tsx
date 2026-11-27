import { PawPrint, SprayCan, ChefHat, Sparkles, Dumbbell, Car, Cpu, Baby, Tent, Lamp, Package } from "lucide-react";
import type { CategoryOrOther } from "@/lib/types";
import { cn } from "@/lib/utils";

export const CATEGORY_ICON = {
  "Pet Supplies": PawPrint,
  "Home & Cleaning": SprayCan,
  "Kitchen Gadgets": ChefHat,
  "Beauty & Personal Care": Sparkles,
  "Fitness & Wellness": Dumbbell,
  "Car Accessories": Car,
  "Tech Accessories": Cpu,
  "Baby & Kids": Baby,
  "Outdoor & Travel": Tent,
  "Home Decor & Lighting": Lamp,
  Other: Package,
} as const satisfies Record<CategoryOrOther, unknown>;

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

/** Placeholder product art — generated, never a real supplier photo. */
export function ProductArt({ id, category, className, iconClassName }: { id: string; category: CategoryOrOther; className?: string; iconClassName?: string }) {
  const Icon = CATEGORY_ICON[category];
  const h = hash(id);
  const hue = CATEGORY_HUE[category] + (h % 24) - 12;
  const angle = 120 + (h % 90);
  return (
    <div
      className={cn("relative grid place-items-center overflow-hidden rounded-lg", className)}
      style={{ background: `linear-gradient(${angle}deg, oklch(0.36 0.09 ${hue}), oklch(0.22 0.05 ${hue + 30}))` }}
      aria-hidden
    >
      <div className="absolute -right-4 -top-4 size-16 rounded-full opacity-40 blur-xl" style={{ background: `oklch(0.8 0.14 ${hue})` }} />
      <Icon className={cn("relative size-1/2 text-white/85 drop-shadow", iconClassName)} strokeWidth={1.4} />
    </div>
  );
}
