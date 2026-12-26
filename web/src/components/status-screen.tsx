import { cn } from "@/lib/utils";

/** Full-area message with a piece of stockroom art: not found, errors, empty routes. */
export function StatusScreen({ art, code, title, body, actions, className }: { art: React.ReactNode; code?: string; title: string; body: React.ReactNode; actions?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("mx-auto flex w-full max-w-xl flex-col items-center px-4 py-16 text-center anim-rise", className)}>
      <div className="mb-8 w-full max-w-[280px]">{art}</div>
      {code && <p className="mb-3 font-mono text-[12px] text-muted-foreground">{code}</p>}
      <h1 className="font-display text-[28px] leading-[1.15]">{title}</h1>
      <div className="mt-3 max-w-md text-[15px] leading-[22px] text-muted-foreground">{body}</div>
      {actions && <div className="mt-8 flex flex-wrap items-center justify-center gap-2">{actions}</div>}
    </div>
  );
}
