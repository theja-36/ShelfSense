import { cn } from "@/lib/utils";

export function PageHeader({ eyebrow, title, description, actions, art, className }: { eyebrow?: string; title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; art?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("mb-8 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between", className)}>
      <div className="flex min-w-0 items-end gap-5">
        {art && <div className="hidden w-28 shrink-0 sm:block">{art}</div>}
        <div className="min-w-0">
          {eyebrow && <p className="mb-2 text-[13px] text-muted-foreground">{eyebrow}</p>}
          <h1 className="font-display text-[28px] leading-[1.15] sm:text-[32px]">{title}</h1>
          {description && <p className="mt-2 max-w-2xl text-[14px] leading-[22px] text-muted-foreground">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Empty state: a piece of stockroom art, a plain title, one line, one action. */
export function EmptyState({ icon, art, title, body, action, className }: { icon?: React.ReactNode; art?: React.ReactNode; title: string; body: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("surface flex flex-col items-center gap-3 px-6 py-12 text-center", className)}>
      {art ? <div className="mb-2 w-full max-w-[220px]">{art}</div> : icon ? <div className="grid size-12 place-items-center rounded-[12px] bg-raised text-muted-foreground">{icon}</div> : null}
      <h3 className="text-[16px] font-medium">{title}</h3>
      <div className="max-w-sm text-[14px] leading-[22px] text-muted-foreground">{body}</div>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
