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

const IDLE: ActionState = { ok: false };
const NATIVE_SELECT = "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

export function ScheduleForm({ connectionId, hours, tracked, dailyLimit, disabledReason }: { connectionId: string; hours: number | null; tracked: number; dailyLimit: number | null; disabledReason?: string }) {
  const [choice, setChoice] = useState(hours ? String(hours) : "off");
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await setRefreshSchedule(prev, fd);
    if (r.ok) toast.success("Schedule saved."); else if (r.message) toast.error(r.message);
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
      <p id="upd-cost" className={`text-xs ${over ? "text-[var(--score-mid)]" : "text-muted-foreground"}`}>
        {disabledReason ?? (choice === "off" ? "Re-reading uses no points while it is off."
          : tracked === 0 ? "Nothing is tracked yet, so nothing would be re-read."
          : <>About <span className="tabular font-medium">{cost.toLocaleString("en-US")}</span> CJ points a day for {tracked} tracked{dailyLimit !== null ? <> (your daily limit here is <span className="tabular">{dailyLimit.toLocaleString("en-US")}</span>)</> : null}.{over ? " That is more than the limit, so some products would wait for the next day." : ""}</>)}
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
  const [state, run, pending] = useAlertsAction("Turning on change alerts…", () => setOpen(false));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="sm"><Bell /> Turn on alerts</Button>} />
      <DialogContent className="sm:max-w-md">
        <form action={run} className="grid gap-4">
          <input type="hidden" name="connectionId" value={connectionId} />
          <input type="hidden" name="enabled" value="true" />
          <DialogHeader>
            <DialogTitle>Turn on CJ change alerts?</DialogTitle>
            <DialogDescription>This changes your CJ account: we register Arcatic’s address for product and stock alerts, and subscribe your tracked products.</DialogDescription>
          </DialogHeader>
          <ul className="grid list-disc gap-1.5 pl-4 text-xs leading-relaxed text-muted-foreground">
            <li><span className="font-medium text-foreground">CJ keeps one alert address per topic.</span> If another tool receives product or stock alerts from your CJ account, this replaces its address and it stops receiving them.</li>
            <li>Subscribing uses 10 CJ points per request (up to 100 products). Re-reading a product after an alert uses 10 points.</li>
            <li>You can turn alerts off again here.</li>
          </ul>
          {!state.ok && state.message && <p role="alert" className="text-sm text-[var(--score-low)]">{state.message}</p>}
          <DialogFooter>
            <Button type="submit" disabled={pending}>{pending ? <><Loader2 className="animate-spin" /> Saving…</> : "Turn on alerts"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DisableAlertsButton({ connectionId }: { connectionId: string }) {
  const [, run, pending] = useAlertsAction("Turning off change alerts…");
  return (
    <form action={run}>
      <input type="hidden" name="connectionId" value={connectionId} />
      <input type="hidden" name="enabled" value="false" />
      <Button type="submit" variant="outline" size="sm" disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <BellOff />} Turn off alerts</Button>
    </form>
  );
}
