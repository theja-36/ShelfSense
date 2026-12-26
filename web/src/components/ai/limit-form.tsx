"use client";

import { startTransition, useActionState, useState } from "react";
import { toast } from "sonner";
import { Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setAiLimit } from "@/app/app/usage/actions";
import type { ActionState } from "@/lib/integrations/lifecycle";

export function LimitForm({ limitCents }: { limitCents: number }) {
  const saved = (limitCents / 100).toFixed(limitCents % 100 ? 2 : 0);
  const [value, setValue] = useState(saved);
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await setAiLimit(prev, fd);
    if (r.ok) toast.success("Limit saved"); else if (r.message) toast.error(r.message);
    return r;
  }, { ok: false } as ActionState);
  return (
    <form onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); startTransition(() => run(fd)); }} className="grid gap-2">
      <Label htmlFor="ai-limit" className="text-[13px] font-normal text-muted-foreground">Most Claude may cost this workspace in a month, in dollars (0 to 100)</Label>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative max-w-36">
          <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono text-[13px] text-muted-foreground">$</span>
          <Input id="ai-limit" name="dollars" type="number" inputMode="decimal" min={0} max={100} step="0.01" required value={value} onChange={(e) => setValue(e.target.value)} className="tabular pl-7 font-mono" />
        </div>
        <Button type="submit" variant="outline" disabled={pending || value === saved}>{pending ? <Loader2 className="animate-spin" /> : <Save />} Save</Button>
      </div>
    </form>
  );
}
