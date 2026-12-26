import { cn } from "@/lib/utils";

/** The mark: a crate seen from above-front, drawn flat in the text colour, with one strip of orange packing tape. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 28" className={cn("size-7", className)} aria-hidden>
      <path d="M14 3.5 24 8.5v11L14 24.5 4 19.5v-11L14 3.5Z" fill="currentColor" />
      <path d="M4 8.5 14 13.5 24 8.5M14 13.5v11" fill="none" stroke="var(--background)" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M9 6 19 11v3.2" fill="none" stroke="var(--primary)" strokeWidth="2.4" strokeLinejoin="round" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-foreground", className)}>
      <LogoMark />
      <span className="text-[16px] font-semibold leading-none">
        Arcatic <span className="font-normal text-muted-foreground">Inventory</span>
      </span>
    </span>
  );
}
