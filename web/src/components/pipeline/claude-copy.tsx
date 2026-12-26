"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { AlertTriangle, Check, Loader2, PenLine, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/components/workspace-context";
import { askForCopy, setDraftUse } from "@/app/app/products/actions";
import { ESTIMATE_TEXT, FLAG_TEXT, askBlocker, countedMicro, dollars, isOpen, parseUsage, requestText, spendLevel, type AiRequestRow, type AiUsage } from "@/lib/ai/copy";
import { reloadDrafts } from "@/lib/cloud-sync";
import { supabaseBrowser } from "@/lib/supabase/client";
import { useStore } from "@/lib/store";
import { productIdFor } from "@/lib/suppliers/registry";

const POLL_MS = 2500;

/** Ask Claude for a listing draft, read it, and decide whether exports use it. Cloud workspaces only. */
export function ClaudeCopy({ provider, pid }: { provider: string; pid: string }) {
  const session = useWorkspace();
  if (session.mode !== "cloud") return null;
  return <Panel key={`${session.workspaceId}:${productIdFor(provider, pid)}`} provider={provider} pid={pid} workspaceId={session.workspaceId} canWrite={session.role !== "viewer"} />;
}

function Panel({ provider, pid, workspaceId, canWrite }: { provider: string; pid: string; workspaceId: string; canWrite: boolean }) {
  const draft = useStore((s) => s.aiDrafts[productIdFor(provider, pid)]);
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [last, setLast] = useState<AiRequestRow | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [busy, start] = useTransition();

  const load = useCallback(async () => {
    const db = supabaseBrowser();
    const [u, r] = await Promise.all([
      db.rpc("ai_usage", { p_workspace: workspaceId }),
      db.from("ai_requests").select("id, provider, supplier_product_id, status, outcome, charged_micro, reserved_micro, input_tokens, output_tokens, created_at")
        .eq("workspace_id", workspaceId).eq("provider", provider).eq("supplier_product_id", pid).order("created_at", { ascending: false }).limit(1),
      reloadDrafts(workspaceId),
    ]);
    const parsed = parseUsage(u.data);
    if (u.error || r.error || !parsed) throw new Error("load failed");
    return { usage: parsed, last: (r.data[0] ?? null) as AiRequestRow | null };
  }, [workspaceId, provider, pid]);

  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = (open: boolean) => { if (!gone && open) timer = setTimeout(() => setTick((n) => n + 1), POLL_MS); };
    load().then(
      (d) => { if (gone) return; setUsage(d.usage); setLast(d.last); setFailed(false); again(!!d.last && isOpen(d.last.status)); },
      () => { if (gone) return; setFailed(true); again(true); },
    );
    return () => { gone = true; clearTimeout(timer); };
  }, [load, tick]);

  const refresh = () => setTick((n) => n + 1);
  const ask = () => start(async () => {
    const r = await askForCopy(provider, pid).catch(() => ({ ok: false, message: "The request did not go through. Please try again." }));
    if (!r.ok) toast.error(r.message ?? "That did not work.");
    refresh();
  });
  const use = (on: boolean) => start(async () => {
    if (!draft) return;
    const r = await setDraftUse(provider, pid, draft.requestId, on).catch(() => ({ ok: false, message: "The change did not go through. Please try again." }));
    if (r.ok) toast.success(on ? "Exports will use this draft." : "Exports will use the factual copy."); else toast.error(r.message ?? "That did not work.");
    refresh();
  });

  const open = !!last && isOpen(last.status);
  const blocker = usage ? askBlocker(usage, canWrite) : null;
  const spend = usage ? spendLevel(usage) : null;

  const state = !draft ? null : draft.flags.length > 0 ? "flagged" : draft.stale ? "stale" : draft.inExports ? "used" : "draft";
  const STATE: Record<NonNullable<typeof state>, { label: string; color: string }> = {
    draft: { label: "Draft, not used in exports", color: "var(--steel)" },
    flagged: { label: "Flagged, cannot be used", color: "var(--score-low)" },
    stale: { label: "Out of date, not used", color: "var(--score-mid)" },
    used: { label: "Approved, used in exports", color: "var(--score-great)" },
  };

  return (
    <section className="surface mb-8 overflow-hidden" aria-labelledby="claude-h">
      <div className="flex flex-wrap items-start justify-between gap-4 p-5 sm:p-6">
        <div className="min-w-0 max-w-2xl">
          <h2 id="claude-h" className="text-[17px] font-medium">Claude copy</h2>
          <p className="mt-1 text-[14px] leading-[22px] text-muted-foreground">
            Optional. Claude suggests an audience and writes listing copy from the product name, category, option names, weight and size. Nothing else about the product or your workspace is sent. It is a draft until you choose to use it.
          </p>
        </div>
        <Button onClick={ask} disabled={!usage || !!blocker || open || busy}>
          {open || busy ? <Loader2 className="animate-spin" /> : <PenLine />} {draft ? "Write again" : "Write with Claude"}
        </Button>
      </div>

      <div className="space-y-2 border-t bg-raised/50 px-5 py-4 text-[13px] leading-5 sm:px-6">
        {failed && <p role="alert" className="text-[var(--score-low)]">We couldn’t check Claude’s status. Trying again</p>}
        {usage && (
          <p className="text-muted-foreground">
            Estimated cost: {ESTIMATE_TEXT}, billed by Anthropic to your own key. Up to <span className="tabular font-mono text-foreground">{dollars(usage.reserveMicro)}</span> is held until the real cost is known.
            {" "}This month: <span className="tabular font-mono text-foreground">{dollars(usage.usedMicro + usage.heldMicro)}</span> of <span className="tabular font-mono text-foreground">{dollars(usage.limitCents * 10_000)}</span>.{spend?.level === "near" ? " You are close to the limit." : ""}
            {" "}<Link href="/app/usage#claude" className="font-medium text-foreground underline underline-offset-4">Usage</Link>
            {draft ? " Writing again replaces this draft, and the new one is not used in exports until you approve it." : ""}
          </p>
        )}
        {blocker && !open && (
          <p className="text-[14px]">
            {blocker.text}
            {blocker.link && <> <Link href={blocker.link === "usage" ? "/app/usage#claude" : "/app/settings/integrations"} className="font-medium underline underline-offset-4">{blocker.link === "usage" ? "Open Usage" : "Open Integrations"}</Link></>}
          </p>
        )}
        <p role="status" className="flex items-center gap-2 text-[14px] empty:hidden">
          {open ? <><span aria-hidden className="size-1.5 rounded-full bg-primary anim-beacon" />{last.status === "reserved" ? "Waiting for the sync engine" : "Claude is writing"}</> : ""}
        </p>
        {last && !open && last.status !== "done" && (
          <p className="text-[14px] text-[var(--score-mid)]">
            Last request: {requestText(last)} {countedMicro(last) > 0 ? `Counted: ${dollars(countedMicro(last))}.` : "Nothing was charged."}
          </p>
        )}
      </div>

      {draft && state && (
        <div className="border-t p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-[15px] font-medium">Draft</h3>
            <span className="inline-flex h-6 items-center gap-1.5 rounded-[6px] bg-raised px-2 text-[12px]">
              <span aria-hidden className="size-1.5 rounded-full" style={{ background: STATE[state].color }} />
              {STATE[state].label}
            </span>
            <span className="text-[13px] text-muted-foreground">
              Written {new Date(draft.createdAt).toLocaleString()} by {draft.model || "Claude"}
              {last && last.status === "done" && last.id === draft.requestId ? <> · cost <span className="tabular font-mono">{dollars(last.charged_micro)}</span></> : ""}
            </span>
          </div>

          {draft.flags.length > 0 && (
            <div role="alert" className="relative mt-4 overflow-hidden rounded-[12px] border py-4 pl-5 pr-4 text-[14px]">
              <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-[var(--score-low)]" />
              <p className="flex items-center gap-2 font-medium text-[var(--score-low)]"><AlertTriangle className="size-4" aria-hidden /> This draft cannot be used in exports</p>
              <ul className="mt-2 list-disc space-y-0.5 pl-5">
                {draft.flags.map((f, i) => <li key={i}>{FLAG_TEXT[f.code] ?? "Needs checking"} in the {f.field}: <span className="break-words font-medium">“{f.text}”</span></li>)}
              </ul>
              <p className="mt-2 text-[13px] text-muted-foreground">Write it again, or keep the factual copy below.</p>
            </div>
          )}
          {draft.stale && <p className="mt-4 text-[14px] text-[var(--score-mid)]">The product details changed after this was written, so exports use the factual copy. Write it again to use Claude’s.</p>}

          <dl className="mt-4 grid gap-3 text-[14px] leading-[22px] lg:grid-cols-2">
            <Part label="Audience suggestion, for you and not published" wide>{draft.content.audience || "—"}</Part>
            <Part label="Product title" wide>{draft.content.title}</Part>
            <Part label="Description" wide>
              {draft.content.paragraphs.map((p, i) => <p key={i} className="mb-2">{p}</p>)}
              {draft.content.bullets.length > 0 && <ul className="list-disc pl-5">{draft.content.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>}
            </Part>
            <Part label="Search title">{draft.content.searchTitle}</Part>
            <Part label="Search description">{draft.content.searchDescription}</Part>
            <Part label="Tags">{draft.content.tags.join(", ") || "—"}</Part>
            <Part label="Image alt text">{draft.content.imageAlt}</Part>
          </dl>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <p className="max-w-2xl text-[13px] leading-5 text-muted-foreground">
              Automatic checks look for certain words and numbers only. They cannot tell whether a sentence is true, so read it before you use it.
            </p>
            {canWrite && (
              draft.inExports && !draft.stale
                ? <Button variant="outline" size="sm" onClick={() => use(false)} disabled={busy}><Undo2 /> Stop using in exports</Button>
                : <Button size="sm" onClick={() => use(true)} disabled={busy || open || draft.stale || draft.flags.length > 0}><Check /> Use in exports</Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function Part({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return <div className={wide ? "rounded-[12px] border p-4 lg:col-span-2" : "rounded-[12px] border p-4"}><dt className="mb-1.5 text-[13px] text-muted-foreground">{label}</dt><dd className="break-words">{children}</dd></div>;
}
