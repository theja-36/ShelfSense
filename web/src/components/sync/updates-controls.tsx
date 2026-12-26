"use client";

import { useActionState, useState } from "react";
import { toast } from "sonner";
import { Bell, BellOff, Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { setAlerts, setRefreshSchedule } from "@/app/app/sync/actions";
import type { ActionState } from "@/lib/integrations/lifecycle";
import { REFRESH_HOURS, REFRESH_LABEL, refreshPointsPerDay } from "@/lib/updates/updates";
import { DEFAULT_SUPPLIER } from "@/lib/suppliers/registry";

const S = DEFAULT_SUPPLIER.name;

const IDLE: ActionState = { ok: false };
const NATIVE_SELECT = "h-9 w-full rounded-[10px] border border-input bg-card px-3 text-[14px] outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 disabled:opacity-50";

export function ScheduleForm({ connectionId, hours, tracked, dailyLimit, disabledReason }: { connectionId: string; hours: number | null; tracked: number; dailyLimit: number | null; disabledReason?: string }) {
  const [choice, setChoice] = useState(hours ? String(hours) : "off");
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await setRefreshSchedule(prev, fd);
    if (r.ok) toast.success("Schedule saved"); else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  const cost = choice === "off" ? 0 : refreshPointsPerDay(tracked, Number(choice));
  const over = dailyLimit !== null && cost > dailyLimit;
  return (
    <form action={run} className="grid gap-2">
      <input type="hidden" name="connectionId" value={connectionId} />
      <Label htmlFor="upd-hours">Re-read tracked products</Label>
      <div className="flex flex-wrap items-center gap-2">
        <select id="upd-hours" name="hours" value={choice} onChange={(e) => setChoice(e.target.value)} className={`${NATIVE_SELECT} max-w-52`} disabled={!!disabledReason} aria-describedby="upd-cost">
          <option value="off">Off</option>
          {REFRESH_HOURS.map((h) => <option key={h} value={h}>{REFRESH_LABEL[h]}</option>)}
        </select>
        <Button type="submit" size="sm" disabled={pending || !!disabledReason || choice === (hours ? String(hours) : "off")}>{pending ? <Loader2 className="animate-spin" /> : <Save />} Save</Button>
      </div>
      <p id="upd-cost" className={`text-[13px] leading-5 ${over ? "text-[var(--score-mid)]" : "text-muted-foreground"}`}>
        {disabledReason ?? (choice === "off" ? "Re-reading uses no points while it is off"
          : tracked === 0 ? "Nothing is tracked yet, so nothing would be re-read"
          : <>About <span className="tabular font-mono text-foreground">{cost.toLocaleString("en-US")}</span> {S} points a day for {tracked} tracked{dailyLimit !== null ? <> (your daily limit here is <span className="tabular font-mono">{dailyLimit.toLocaleString("en-US")}</span>)</> : null}.{over ? " That is more than the limit, so some products would wait for the next day." : ""}</>)}
      </p>
    </form>
  );
}

function useAlertsAction(success: string, after?: () => void) {
  return useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await setAlerts(prev, fd);
    if (r.ok) { after?.(); toast.success(success); } else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
}

export function EnableAlertsDialog({ connectionId }: { connectionId: string }) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useAlertsAction("Turning on change alerts", () => setOpen(false));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="sm"><Bell /> Turn on alerts</Button>} />
      <DialogContent className="sm:max-w-md">
        <form action={run} className="grid gap-4">
          <input type="hidden" name="connectionId" value={connectionId} />
          <input type="hidden" name="enabled" value="true" />
          <DialogHeader>
            <DialogTitle>Turn on {S} change alerts?</DialogTitle>
            <DialogDescription>This changes your {S} account: Arcatic registers its address for product and stock alerts, and subscribes your tracked products.</DialogDescription>
          </DialogHeader>
          <ul className="grid list-disc gap-2 pl-4 text-[13px] leading-5 text-muted-foreground">
            <li><span className="font-medium text-foreground">{S} keeps one alert address per topic.</span> If another tool receives product or stock alerts from your {S} account, this replaces its address and it stops receiving them.</li>
            <li>Subscribing uses 10 {S} points a request (up to 100 products). Re-reading a product after an alert uses 10 points.</li>
            <li>You can turn alerts off again here.</li>
          </ul>
          {!state.ok && state.message && <p role="alert" className="text-sm text-[var(--score-low)]">{state.message}</p>}
          <DialogFooter>
            <Button type="submit" disabled={pending}>{pending ? <><Loader2 className="animate-spin" /> Saving</> : "Turn on alerts"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DisableAlertsButton({ connectionId }: { connectionId: string }) {
  const [, run, pending] = useAlertsAction("Turning off change alerts");
  return (
    <form action={run}>
      <input type="hidden" name="connectionId" value={connectionId} />
      <input type="hidden" name="enabled" value="false" />
      <Button type="submit" variant="outline" size="sm" disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <BellOff />} Turn off alerts</Button>
    </form>
  );
}
