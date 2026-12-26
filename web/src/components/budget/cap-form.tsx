"use client";

import { startTransition, useActionState, useState } from "react";
import { toast } from "sonner";
import { Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { setCap } from "@/app/app/usage/actions";
import type { ActionState } from "@/lib/integrations/lifecycle";
import { CAP_CHOICES } from "@/lib/budget/budget";

const IDLE: ActionState = { ok: false };
const NATIVE_SELECT = "h-9 w-full rounded-[10px] border border-input bg-card px-3 text-[14px] outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20";

export function CapForm({ capPct, standardLabel, supplierName = "supplier" }: { capPct: number | null; standardLabel: string; supplierName?: string }) {
  const saved = capPct === null ? "standard" : String(capPct);
  const [choice, setChoice] = useState(saved);
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await setCap(prev, fd);
    if (r.ok) toast.success("Cap saved"); else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  // a value saved elsewhere that is not one of the choices (set directly in the database) still shows as itself
  const extra = capPct !== null && !(CAP_CHOICES as readonly number[]).includes(capPct) ? [capPct] : [];
  return (
    // onSubmit keeps the chosen value: a form `action` would reset the select after the save
    <form onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); startTransition(() => run(fd)); }} className="grid gap-2">
      <Label htmlFor="cap-pct" className="text-[13px] font-normal text-muted-foreground">Most of your {supplierName} points Arcatic may use in a day</Label>
      <div className="flex flex-wrap items-center gap-2">
        <select id="cap-pct" name="pct" value={choice} onChange={(e) => setChoice(e.target.value)} className={`${NATIVE_SELECT} max-w-64`}>
          <option value="standard">{standardLabel}</option>
          {[...extra, ...CAP_CHOICES].map((p) => <option key={p} value={p}>{p} %</option>)}
        </select>
        <Button type="submit" variant="outline" disabled={pending || choice === saved}>{pending ? <Loader2 className="animate-spin" /> : <Save />} Save</Button>
      </div>
    </form>
  );
}
