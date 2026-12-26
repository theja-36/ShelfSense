"use client";

import { useActionState } from "react";
import { toast } from "sonner";
import { Check, Download, Eye, EyeOff, Loader2, Plus, Workflow, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { clearSelection, hydrateOne, hydrateSelected, sendSelected, setInPipeline, setSelected, setTracked, trackSelected } from "@/app/app/catalog/actions";
import { useWorkspace } from "@/components/workspace-context";
import { reloadPipeline } from "@/lib/cloud-sync";
import type { ActionState } from "@/lib/integrations/lifecycle";
import { HYDRATE_POINTS, MAX_HYDRATE } from "@/lib/catalog/catalog";
import { supplierName } from "@/lib/suppliers/registry";

const IDLE: ActionState = { ok: false };

/** Add to / remove from the shortlist. A plain form post, so it works without client state and the page re-renders from the database. */
export function SelectToggle({ provider, pid, selected, title }: { provider: string; pid: string; selected: boolean; title: string }) {
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await setSelected(prev, fd);
    if (!r.ok && r.message) toast.error(r.message);
    return r;
  }, IDLE);
  return (
    <form action={run}>
      <input type="hidden" name="provider" value={provider} />
      <input type="hidden" name="pid" value={pid} />
      <input type="hidden" name="selected" value={selected ? "false" : "true"} />
      <Button type="submit" variant={selected ? "secondary" : "outline"} size="sm" disabled={pending} aria-pressed={selected} aria-label={`${selected ? "Remove" : "Select"} ${title}`}>
        {pending ? <Loader2 className="animate-spin" /> : selected ? <Check /> : <Plus />} {selected ? "Selected" : "Select"}
      </Button>
    </form>
  );
}

export function HydrateSelectedButton({ connectionId, provider, pending: toLoad, disabledReason }: { connectionId: string; provider: string; pending: number; disabledReason?: string }) {
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await hydrateSelected(prev, fd);
    if (r.ok) toast.success(r.message ?? "Loading details."); else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  const n = Math.min(toLoad, MAX_HYDRATE);
  return (
    <form action={run} className="flex items-center gap-2">
      <input type="hidden" name="connectionId" value={connectionId} />
      <input type="hidden" name="provider" value={provider} />
      <Button type="submit" size="sm" disabled={pending || !!disabledReason || toLoad === 0} title={disabledReason}>
        {pending ? <Loader2 className="animate-spin" /> : <Download />} Load details{toLoad > 0 ? ` for ${n}` : ""}
      </Button>
      {toLoad > 0 && !disabledReason && <span className="text-[13px] text-muted-foreground">Uses up to <span className="tabular font-mono text-foreground">{n * HYDRATE_POINTS}</span> {supplierName(provider)} points{toLoad > MAX_HYDRATE ? ` (${MAX_HYDRATE} at a time)` : ""}</span>}
    </form>
  );
}

export function ClearSelectionButton() {
  const [, run, pending] = useActionState(async (prev: ActionState) => {
    const r = await clearSelection();
    if (!r.ok && r.message) toast.error(r.message);
    return r.ok ? r : prev;
  }, IDLE);
  return (
    <form action={run}>
      <Button type="submit" variant="ghost" size="sm" disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <X />} Clear</Button>
    </form>
  );
}

export function HydrateOneButton({ connectionId, provider, pid, refresh, disabledReason }: { connectionId: string; provider: string; pid: string; refresh: boolean; disabledReason?: string }) {
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await hydrateOne(prev, fd);
    if (r.ok) toast.success(r.message ?? "Loading details."); else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  return (
    <form action={run} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="connectionId" value={connectionId} />
      <input type="hidden" name="provider" value={provider} />
      <input type="hidden" name="pid" value={pid} />
      <Button type="submit" disabled={pending || !!disabledReason} title={disabledReason}>{pending ? <Loader2 className="animate-spin" /> : <Download />} {refresh ? "Refresh details" : "Load details"}</Button>
      <span className="max-w-md text-[13px] leading-5 text-muted-foreground">{disabledReason ?? <>Uses <span className="tabular font-mono text-foreground">{HYDRATE_POINTS}</span> {supplierName(provider)} points. Nothing changes in your {supplierName(provider)} account</>}</span>
    </form>
  );
}

export function TrackToggle({ provider, pid, tracked }: { provider: string; pid: string; tracked: boolean }) {
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await setTracked(prev, fd);
    if (!r.ok && r.message) toast.error(r.message);
    return r;
  }, IDLE);
  return (
    <form action={run}>
      <input type="hidden" name="provider" value={provider} />
      <input type="hidden" name="pid" value={pid} />
      <input type="hidden" name="tracked" value={tracked ? "false" : "true"} />
      <Button type="submit" variant={tracked ? "secondary" : "outline"} size="sm" disabled={pending} aria-pressed={tracked}>
        {pending ? <Loader2 className="animate-spin" /> : tracked ? <EyeOff /> : <Eye />} {tracked ? "Stop tracking" : "Track this product"}
      </Button>
    </form>
  );
}

/** Track (or stop tracking) the whole shortlist. */
export function TrackSelectedButton({ provider, tracked }: { provider: string; tracked: boolean }) {
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await trackSelected(prev, fd);
    if (r.ok) toast.success(r.message ?? "Saved."); else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  return (
    <form action={run}>
      <input type="hidden" name="provider" value={provider} />
      <input type="hidden" name="tracked" value={tracked ? "true" : "false"} />
      <Button type="submit" variant={tracked ? "outline" : "ghost"} size="sm" disabled={pending}>
        {pending ? <Loader2 className="animate-spin" /> : tracked ? <Eye /> : <EyeOff />} {tracked ? "Track selected" : "Untrack selected"}
      </Button>
    </form>
  );
}

/** The pipeline screens keep their own copy of these products in the browser, so they are re-read after every change. */
function useReloadPipeline() {
  const ws = useWorkspace();
  return () => { if (ws.mode === "cloud") void reloadPipeline(ws.workspaceId).catch(() => toast.error("Reload the page to see the change in the pipeline.")); };
}

export function PipelineToggle({ provider, pid, inPipeline, disabledReason }: { provider: string; pid: string; inPipeline: boolean; disabledReason?: string }) {
  const reload = useReloadPipeline();
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await setInPipeline(prev, fd);
    if (r.ok) { toast.success(r.message ?? "Saved."); reload(); } else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  const blocked = !inPipeline && disabledReason;
  return (
    <form action={run} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="provider" value={provider} />
      <input type="hidden" name="pid" value={pid} />
      <input type="hidden" name="on" value={inPipeline ? "false" : "true"} />
      <Button type="submit" variant={inPipeline ? "secondary" : "default"} size="sm" disabled={pending || !!blocked}>
        {pending ? <Loader2 className="animate-spin" /> : inPipeline ? <X /> : <Workflow />} {inPipeline ? "Remove from pipeline" : "Send to pipeline"}
      </Button>
      {blocked && <span className="text-[13px] text-muted-foreground">{blocked}</span>}
    </form>
  );
}

export function SendSelectedButton({ provider }: { provider: string }) {
  const reload = useReloadPipeline();
  const [, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await sendSelected(prev, fd);
    if (r.ok) { toast.success(r.message ?? "Saved."); reload(); } else if (r.message) toast.error(r.message);
    return r.ok ? r : prev;
  }, IDLE);
  return (
    <form action={run}>
      <input type="hidden" name="provider" value={provider} />
      <Button type="submit" variant="outline" size="sm" disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <Workflow />} Send to pipeline</Button>
    </form>
  );
}
