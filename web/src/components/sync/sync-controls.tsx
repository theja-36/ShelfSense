"use client";

import { startTransition, useActionState, useRef, useState } from "react";
import { toast } from "sonner";
import { BookmarkPlus, Loader2, Play, RotateCcw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cancelRun, retryFailedPages, saveSearch, startDiscovery } from "@/app/app/sync/actions";
import type { ActionState } from "@/lib/integrations/lifecycle";
import { MAX_PAGES, POINTS_PER_PAGE, PAGE_SIZES } from "@/lib/sync/sync";
import { MAX_SAVED, SEARCH_HOURS, SEARCH_LABEL, searchPointsPerDay } from "@/lib/searches/searches";

const IDLE: ActionState = { ok: false };
const NATIVE_SELECT = "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

export function RunForm({ connectionId, disabledReason, save }: {
  connectionId: string;
  disabledReason?: string;
  /** Only for admins and owners; `saved` is how many searches the workspace already keeps. */
  save?: { saved: number; canSchedule: boolean };
}) {
  const [pages, setPages] = useState(2);
  const [state, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await startDiscovery(prev, fd);
    if (r.ok) toast.success("Sync started."); else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  const blocked = !!disabledReason;
  // someone who may save can still fill in the fields while a sync runs
  const fieldsOff = blocked && !save;
  const form = useRef<HTMLFormElement>(null);
  const [name, setName] = useState("");
  const [every, setEvery] = useState("off");
  const [, store, storing] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await saveSearch(prev, fd);
    if (r.ok) { setName(""); setEvery("off"); toast.success("Search saved."); } else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  const full = !!save && save.saved >= MAX_SAVED;
  // a click, not a form submit, so the typed search stays in place afterwards
  const onSave = () => { if (form.current) { const fd = new FormData(form.current); startTransition(() => store(fd)); } };
  return (
    <form ref={form} action={run} className="grid gap-4" aria-describedby={blocked ? "run-blocked" : undefined}>
      <input type="hidden" name="connectionId" value={connectionId} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="grid gap-1.5 sm:col-span-2">
          <Label htmlFor="sync-keyword">Search words <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Input id="sync-keyword" name="keyWord" maxLength={80} autoComplete="off" placeholder="e.g. desk lamp" disabled={fieldsOff} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="sync-country">Ships to <span className="font-normal text-muted-foreground">(optional)</span></Label>
          <Input id="sync-country" name="countryCode" maxLength={2} autoComplete="off" placeholder="US" className="uppercase" disabled={fieldsOff} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="grid gap-1.5"><Label htmlFor="sync-min">Min price</Label><Input id="sync-min" name="minPrice" inputMode="decimal" autoComplete="off" placeholder="0" disabled={fieldsOff} /></div>
          <div className="grid gap-1.5"><Label htmlFor="sync-max">Max price</Label><Input id="sync-max" name="maxPrice" inputMode="decimal" autoComplete="off" placeholder="any" disabled={fieldsOff} /></div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="sync-pages">Pages to fetch</Label>
          <select id="sync-pages" name="maxPages" value={pages} onChange={(e) => setPages(Number(e.target.value))} className={NATIVE_SELECT} disabled={fieldsOff}>
            {Array.from({ length: MAX_PAGES }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n} {n === 1 ? "page" : "pages"}</option>)}
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="sync-size">Products per page</Label>
          <select id="sync-size" name="pageSize" defaultValue="100" className={NATIVE_SELECT} disabled={fieldsOff}>
            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || blocked}>{pending ? <><Loader2 className="animate-spin" /> Starting…</> : <><Play /> Start sync</>}</Button>
        <p className="text-xs text-muted-foreground">Uses up to <span className="tabular font-medium text-foreground">{pages * POINTS_PER_PAGE}</span> of your CJ points ({POINTS_PER_PAGE} per page). Nothing is changed in your CJ account.</p>
      </div>
      {blocked && <p id="run-blocked" className="text-xs text-muted-foreground">{disabledReason}</p>}
      {!state.ok && state.message && <p role="alert" className="text-sm text-[var(--score-low)]">{state.message}</p>}
      {save && (
        <fieldset className="grid gap-2 border-t pt-4">
          <legend className="sr-only">Save this search</legend>
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid min-w-48 flex-1 gap-1.5 sm:max-w-72">
              <Label htmlFor="save-name">Save this search as</Label>
              <Input id="save-name" name="searchName" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="off" placeholder="e.g. Lamps for the US" disabled={full}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onSave(); } }} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="save-hours">Run it</Label>
              <select id="save-hours" name="searchHours" value={every} onChange={(e) => setEvery(e.target.value)} className={NATIVE_SELECT} disabled={full} aria-describedby="save-cost">
                <option value="off">Only by hand</option>
                {SEARCH_HOURS.map((h) => <option key={h} value={h} disabled={!save.canSchedule}>{SEARCH_LABEL[h]}</option>)}
              </select>
            </div>
            <Button type="button" variant="outline" disabled={storing || full || name.trim() === ""} onClick={onSave}>{storing ? <Loader2 className="animate-spin" /> : <BookmarkPlus />} Save search</Button>
          </div>
          <p id="save-cost" className="text-xs text-muted-foreground">
            {full ? `You have ${MAX_SAVED} saved searches, the most you can keep. Delete one to save another.`
              : every === "off" ? "Saving uses no points."
              : <>About <span className="tabular font-medium text-foreground">{searchPointsPerDay(pages, Number(every)).toLocaleString("en-US")}</span> CJ points a day ({POINTS_PER_PAGE} per page, per run). Scheduled runs list the newest products first; the first one starts right away.</>}
          </p>
        </fieldset>
      )}
    </form>
  );
}

export function CancelRunButton({ jobId, stopping }: { jobId: string; stopping: boolean }) {
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await cancelRun(prev, fd);
    if (r.ok) toast.success("Stopping the sync…"); else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  return (
    <form action={run}>
      <input type="hidden" name="jobId" value={jobId} />
      <Button type="submit" variant="outline" size="sm" disabled={pending || stopping}>{pending ? <Loader2 className="animate-spin" /> : <Square />} {stopping ? "Stopping…" : "Stop"}</Button>
    </form>
  );
}

export function RetryFailedButton({ jobId, count, noun = "page" }: { jobId: string; count: number; noun?: "page" | "product" }) {
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await retryFailedPages(prev, fd);
    if (r.ok) toast.success(`Retrying the failed ${noun}s…`); else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  return (
    <form action={run}>
      <input type="hidden" name="jobId" value={jobId} />
      <Button type="submit" variant="outline" size="sm" disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <RotateCcw />} Retry {count} failed {count === 1 ? noun : `${noun}s`}</Button>
    </form>
  );
}
