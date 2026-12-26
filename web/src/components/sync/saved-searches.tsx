"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { toast } from "sonner";
import { Loader2, Play, Save, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { deleteSearch, runSearch, setSearchSchedule } from "@/app/app/sync/actions";
import type { ActionState } from "@/lib/integrations/lifecycle";
import { SEARCH_HOURS, SEARCH_LABEL, searchPointsPerDay } from "@/lib/searches/searches";
import { POINTS_PER_PAGE } from "@/lib/sync/sync";
import { DEFAULT_SUPPLIER } from "@/lib/suppliers/registry";

const IDLE: ActionState = { ok: false };
const NATIVE_SELECT = "h-8 rounded-[8px] border border-input bg-card px-2.5 text-[13px] outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20";
const TONE = { idle: "text-muted-foreground", warn: "text-[var(--score-mid)]", bad: "text-[var(--score-low)]" } as const;

export interface SavedSearchView {
  id: string;
  name: string;
  summary: string;
  pages: number;
  everyHours: number | null;
  line: { tone: "idle" | "warn" | "bad"; text: string };
  last: { when: string; label: string; added: number; jobId: string; finished: boolean } | null;
}

export function SavedSearchRow({ search: s, canManage, runBlocked }: { search: SavedSearchView; canManage: boolean; /** why Run now is off; undefined = on */ runBlocked?: string }) {
  const [choice, setChoice] = useState(s.everyHours ? String(s.everyHours) : "off");
  const [, schedule, saving] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await setSearchSchedule(prev, fd);
    if (r.ok) toast.success("Schedule saved"); else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  const [, run, starting] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await runSearch(prev, fd);
    if (r.ok) toast.success(`Running “${s.name}”`); else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  const cost = choice === "off" ? 0 : searchPointsPerDay(s.pages, Number(choice));
  const unchanged = choice === (s.everyHours ? String(s.everyHours) : "off");
  return (
    <li className="grid gap-2 px-5 py-4 transition-colors hover:bg-raised/30">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 basis-full sm:flex-1">
          <h3 className="truncate text-[14px] font-medium" title={s.name}>{s.name}</h3>
          <p className="mt-0.5 text-[13px] text-muted-foreground">{s.summary}</p>
        </div>
        {canManage ? (
          <form action={schedule} className="flex items-center gap-2">
            <input type="hidden" name="searchId" value={s.id} />
            <select name="searchHours" aria-label={`Schedule for ${s.name}`} value={choice} onChange={(e) => setChoice(e.target.value)} className={NATIVE_SELECT}>
              <option value="off">Off</option>
              {SEARCH_HOURS.map((h) => <option key={h} value={h}>{SEARCH_LABEL[h]}</option>)}
            </select>
            <Button type="submit" size="sm" variant="outline" disabled={saving || unchanged}>{saving ? <Loader2 className="animate-spin" /> : <Save />} Save</Button>
          </form>
        ) : <span className="text-[13px] text-muted-foreground">{s.everyHours ? SEARCH_LABEL[s.everyHours as keyof typeof SEARCH_LABEL] : "Not scheduled"}</span>}
        <form action={run}>
          <input type="hidden" name="searchId" value={s.id} />
          <Button type="submit" size="sm" disabled={starting || !!runBlocked} title={runBlocked ?? `Uses up to ${s.pages * POINTS_PER_PAGE} ${DEFAULT_SUPPLIER.name} points`} aria-label={`Run ${s.name} now`}>{starting ? <Loader2 className="animate-spin" /> : <Play />} Run now</Button>
        </form>
        {canManage && <DeleteSearch id={s.id} name={s.name} />}
      </div>
      <p className={`text-[13px] ${TONE[s.line.tone]}`} role={s.line.tone === "idle" ? undefined : "status"}>
        {s.line.text}{!unchanged && cost > 0 ? ` New schedule: about ${cost.toLocaleString("en-US")} points a day.` : ""}
      </p>
      {s.last && (
        <p className="text-[13px] text-muted-foreground">
          Last run <span className="font-mono text-[12px]">{s.last.when}</span>: {s.last.label.toLowerCase()}.{" "}
          {s.last.added > 0
            ? <Link href={`/app/catalog?run=${s.last.jobId}`} className="font-medium text-foreground underline-offset-4 hover:underline">{s.last.added.toLocaleString("en-US")} {s.last.added === 1 ? "product" : "products"} new to your catalog</Link>
            : s.last.finished ? "Nothing new to your catalog." : null}
        </p>
      )}
    </li>
  );
}

function DeleteSearch({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await deleteSearch(prev, fd);
    if (r.ok) { setOpen(false); toast.success("Saved search deleted"); } else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="ghost" size="sm" aria-label={`Delete ${name}`}><Trash2 /></Button>} />
      <DialogContent className="sm:max-w-sm">
        <form action={run} className="grid gap-4">
          <input type="hidden" name="searchId" value={id} />
          <DialogHeader>
            <DialogTitle>Delete this saved search?</DialogTitle>
            <DialogDescription>“{name}” and its schedule are removed. Products it already found stay in your catalog.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="submit" variant="destructive" disabled={pending}>{pending ? <><Loader2 className="animate-spin" /> Deleting</> : "Delete"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
