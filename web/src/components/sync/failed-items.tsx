"use client";

import { startTransition, useActionState, useState } from "react";
import { toast } from "sonner";
import { Loader2, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { dismissFailedItems, retryFailedItems } from "@/app/app/sync/actions";
import { retryCost, retryLimit, type FailedGroup } from "@/lib/failures/failures";
import type { ActionState } from "@/lib/integrations/lifecycle";

const IDLE: ActionState = { ok: false };

export interface FailedGroupView extends Omit<FailedGroup, "rows"> { rows: { id: number; label: string; reason: string; when: string }[] }

/** One group = what can be retried together: products, or the pages of one search. */
export function FailedGroupList({ group, canAct, retryBlocked }: { group: FailedGroupView; canAct: boolean; retryBlocked?: string }) {
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  // entries that left the list (fixed, retried) must not stay counted
  const chosen = group.rows.filter((r) => picked.has(r.id)).map((r) => r.id);
  const [, retry, retrying] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await retryFailedItems(prev, fd);
    if (r.ok) { setPicked(new Set()); toast.success("Retrying…"); } else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  const [, dismiss, dismissing] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await dismissFailedItems(prev, fd);
    if (r.ok) { setPicked(new Set()); toast.success("Dismissed."); } else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  const send = (action: (fd: FormData) => void) => {
    const fd = new FormData();
    for (const id of chosen) fd.append("item", String(id));
    startTransition(() => action(fd));
  };
  const limit = retryLimit(group.products);
  const tooMany = chosen.length > limit;
  const busy = retrying || dismissing;
  const noun = group.products ? "product" : "page";
  const all = chosen.length === group.rows.length;
  return (
    <fieldset className="grid gap-2 px-5 py-4">
      <legend className="sr-only">{group.label}</legend>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="mr-auto text-sm font-medium">{group.label} <span className="text-xs font-normal text-muted-foreground">({group.rows.length} {group.rows.length === 1 ? noun : `${noun}s`})</span></h3>
        {canAct && (
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => setPicked(new Set(all ? [] : group.rows.slice(0, limit).map((r) => r.id)))}>
              {all ? "Clear" : group.rows.length > limit ? `Select first ${limit}` : "Select all"}
            </Button>
            <Button type="button" size="sm" disabled={busy || chosen.length === 0 || tooMany || !!retryBlocked} title={retryBlocked} onClick={() => send(retry)}>
              {retrying ? <Loader2 className="animate-spin" /> : <RotateCcw />} Retry {chosen.length || ""} selected
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy || chosen.length === 0} onClick={() => send(dismiss)}>
              {dismissing ? <Loader2 className="animate-spin" /> : <X />} Dismiss
            </Button>
          </>
        )}
      </div>
      {canAct && chosen.length > 0 && (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {tooMany ? `Retry works on up to ${limit} ${noun}s at a time.` : <>Retrying uses up to <span className="tabular font-medium text-foreground">{retryCost(group.products, chosen.length)}</span> CJ points.</>}
          {retryBlocked ? ` ${retryBlocked}` : ""}
        </p>
      )}
      <ul className="grid max-h-72 gap-1 overflow-auto">
        {group.rows.map((r) => (
          <li key={r.id}>
            <label className="flex items-start gap-2 text-xs">
              {canAct && (
                <input type="checkbox" className="mt-0.5 size-3.5 accent-[var(--primary)]" checked={picked.has(r.id)}
                  onChange={(e) => setPicked((prev) => { const next = new Set(prev); if (e.target.checked) next.add(r.id); else next.delete(r.id); return next; })} />
              )}
              <span className="min-w-0">
                <span className="font-medium">{r.label}</span>
                <span className="text-muted-foreground"> · {r.reason} · {r.when}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
