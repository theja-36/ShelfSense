import { cn } from "@/lib/utils";

/**
 * The signature detail: a kraft stock tag with a punched hole.
 * Used only for identifiers a stockroom would tag: product ids, supplier names on products, SKUs.
 */
export function SkuTag({ children, className, title }: { children: React.ReactNode; className?: string; title?: string }) {
  return (
    <span
      title={title}
      className={cn(
        "relative inline-flex h-5 shrink-0 items-center gap-1 rounded-[4px] bg-[var(--tape)] pl-[15px] pr-1.5 font-mono text-[11px] leading-none text-[var(--kraft-ink)]",
        "[clip-path:polygon(5px_0,100%_0,100%_100%,5px_100%,0_70%,0_30%)]",
        className,
      )}
    >
      <span aria-hidden className="absolute left-[6px] top-1/2 size-[5px] -translate-y-1/2 rounded-full bg-background" />
      {children}
    </span>
  );
}
