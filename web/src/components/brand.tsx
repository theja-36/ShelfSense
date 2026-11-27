import { cn } from "@/lib/utils";

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-7", className)} aria-hidden>
      <defs>
        <linearGradient id="lg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="oklch(0.86 0.12 205)" />
          <stop offset="0.6" stopColor="oklch(0.72 0.17 280)" />
          <stop offset="1" stopColor="oklch(0.84 0.14 165)" />
        </linearGradient>
      </defs>
      <path d="M16 2.5 28 9.5v13L16 29.5 4 22.5v-13L16 2.5Z" fill="none" stroke="url(#lg)" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M10.5 21.5 16 9l5.5 12.5M12.6 17h6.8" fill="none" stroke="url(#lg)" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark />
      <span className="text-[15px] font-semibold tracking-tight">
        Arcatic <span className="font-display text-[17px] italic text-muted-foreground">Inventory</span>
      </span>
    </span>
  );
}
