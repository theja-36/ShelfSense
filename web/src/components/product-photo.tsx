"use client";

import { useState } from "react";
import type { CategoryOrOther } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ProductArt } from "@/components/product-art";

/** Remote supplier photo; falls back to the crate art when there is none or it fails to load. */
export function ProductPhoto({ id, category, image, alt, className }: { id: string; category: CategoryOrOther; image?: string | null; alt?: string; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!image || !/^https?:\/\//i.test(image) || failed === image) return <ProductArt id={id} category={category} className={className} />;
  return (
    <div className={cn("relative overflow-hidden rounded-[10px] bg-raised", className)}>
      {/* Supplier images are remote and unoptimised on purpose: no image proxy holds a workspace's catalogue. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={image} alt={alt ?? ""} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(image)} className="absolute inset-0 size-full object-cover" />
    </div>
  );
}
