"use client";

import { useActionState, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { KeyRound, Loader2, PlugZap, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { checkAgain, connectAnthropic, connectCj, disconnectConnection, rotateKey } from "@/app/app/settings/integrations/actions";
import { PROVIDER_NAME, type ActionState, type Provider } from "@/lib/integrations/lifecycle";

const IDLE: ActionState = { ok: false };
const NATIVE_SELECT = "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

function FieldError({ id, state, field }: { id: string; state: ActionState; field?: ActionState["field"] }) {
  if (state.ok || !state.message || (field && state.field !== field)) return null;
  return <p id={id} role="alert" className="text-xs text-[var(--score-low)]">{state.message}</p>;
}

/** Password-type, never autofilled, never remembered; the value only ever lives in this uncontrolled input until submit. */
const KEY_FIELD: Record<Provider, { placeholder: string; from: string }> = {
  cj: { placeholder: "CJxxxxxxx@api@…", from: "Copy it from the API settings of your own CJ account." },
  anthropic: { placeholder: "sk-ant-api…", from: "Create a regular API key in your Anthropic Console (not an admin key)." },
};

function KeyField({ state, provider = "cj", label }: { state: ActionState; provider?: Provider; label?: string }) {
  const bad = !state.ok && state.field === "key";
  const id = `${provider}-key`;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label ?? `${PROVIDER_NAME[provider]} API key`}</Label>
      <Input id={id} name="key" type="password" autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" required minLength={20} maxLength={2048}
        placeholder={KEY_FIELD[provider].placeholder} aria-invalid={bad} aria-describedby={bad ? `${id}-error` : `${id}-help`} data-1p-ignore data-lpignore="true" />
      {bad ? <FieldError id={`${id}-error`} state={state} field="key" /> : <p id={`${id}-help`} className="text-xs text-muted-foreground">{KEY_FIELD[provider].from} It is stored encrypted, only the last 4 characters are ever shown, and Arcatic can’t display it again.</p>}
    </div>
  );
}

export function ConnectCjDialog() {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await connectCj(prev, fd);
    if (r.ok) { setOpen(false); toast.success("Key saved. Checking it with CJ…"); }
    return r;
  }, IDLE);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button><PlugZap /> Connect CJ account</Button>} />
      <DialogContent className="sm:max-w-md">
        <form action={run} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Connect your CJ account</DialogTitle>
            <DialogDescription>Arcatic uses your own CJ API key. It never places orders. It only changes something in your CJ account if an admin later turns on change alerts.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="cj-label">Name</Label>
            <Input id="cj-label" name="label" defaultValue="CJ Dropshipping" required maxLength={60} autoComplete="off" aria-invalid={!state.ok && state.field === "label"} />
            <FieldError id="cj-label-error" state={state} field="label" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="cj-level">Your CJ account level</Label>
            <select id="cj-level" name="level" defaultValue="1" className={NATIVE_SELECT} aria-describedby="cj-level-help">
              <option value="1">Level 1 · 1 request/second</option>
              <option value="2">Level 2 · 2 requests/second</option>
              <option value="3">Level 3 · 4 requests/second</option>
              <option value="4">Level 4 · 6 requests/second</option>
              <option value="5">Level 5 · 6 requests/second</option>
            </select>
            <p id="cj-level-help" className="text-xs text-muted-foreground">Sets how fast we may call CJ for you. Pick the level shown in your CJ account; if unsure, leave Level 1.</p>
          </div>
          <KeyField state={state} />
          {!state.ok && state.message && !state.field && <p role="alert" className="text-sm text-[var(--score-low)]">{state.message}</p>}
          <DialogFooter>
            <Button type="submit" disabled={pending}>{pending ? <><Loader2 className="animate-spin" /> Saving…</> : "Save and verify"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ConnectAnthropicDialog() {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await connectAnthropic(prev, fd);
    if (r.ok) { setOpen(false); toast.success("Key saved. Checking it with Anthropic…"); }
    return r;
  }, IDLE);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button><PlugZap /> Connect Anthropic account</Button>} />
      <DialogContent className="sm:max-w-md">
        <form action={run} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Connect your Anthropic account</DialogTitle>
            <DialogDescription>Arcatic uses your own Anthropic API key. Saving it runs one free check: nothing is generated and nothing is billed. The check doesn’t show whether your account has credit.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="anthropic-label">Name</Label>
            <Input id="anthropic-label" name="label" defaultValue="Anthropic" required maxLength={60} autoComplete="off" aria-invalid={!state.ok && state.field === "label"} />
            <FieldError id="anthropic-label-error" state={state} field="label" />
          </div>
          <KeyField state={state} provider="anthropic" />
          {!state.ok && state.message && !state.field && <p role="alert" className="text-sm text-[var(--score-low)]">{state.message}</p>}
          <DialogFooter>
            <Button type="submit" disabled={pending}>{pending ? <><Loader2 className="animate-spin" /> Saving…</> : "Save and verify"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RotateKeyDialog({ connectionId, provider = "cj", alertsOn = false }: { connectionId: string; provider?: Provider; alertsOn?: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await rotateKey(prev, fd);
    if (r.ok) { setOpen(false); toast.success(`New key saved. Checking it with ${PROVIDER_NAME[provider]}…`); }
    return r;
  }, IDLE);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="sm"><KeyRound /> Replace key</Button>} />
      <DialogContent className="sm:max-w-md">
        <form action={run} className="grid gap-4">
          <input type="hidden" name="connectionId" value={connectionId} />
          <input type="hidden" name="provider" value={provider} />
          <DialogHeader>
            <DialogTitle>Replace your {PROVIDER_NAME[provider]} API key</DialogTitle>
            <DialogDescription>
              {provider === "cj"
                ? "The new key replaces the current one immediately, and everything issued for the old key is deleted. If the new key is rejected you’ll see that here, and can paste another."
                : "The new key replaces the current one immediately, and the old one is deleted from Arcatic. It stays valid at Anthropic until you delete it in your Anthropic Console."}
            </DialogDescription>
          </DialogHeader>
          {alertsOn && <p className="text-xs text-[var(--score-mid)]">Change alerts will be turned off. Turn them on again on the Sync page after the new key is verified.</p>}
          <KeyField state={state} provider={provider} label={`New ${PROVIDER_NAME[provider]} API key`} />
          {!state.ok && state.message && !state.field && <p role="alert" className="text-sm text-[var(--score-low)]">{state.message}</p>}
          <DialogFooter>
            <Button type="submit" disabled={pending}>{pending ? <><Loader2 className="animate-spin" /> Saving…</> : "Replace and verify"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DisconnectDialog({ connectionId, provider = "cj", alertsOn = false }: { connectionId: string; provider?: Provider; alertsOn?: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await disconnectConnection(prev, fd);
    if (r.ok) { setOpen(false); toast.success(provider === "cj" ? "Disconnected. Your stored credentials were deleted." : "Disconnected. Your stored key was deleted."); }
    return r;
  }, IDLE);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="destructive" size="sm"><Trash2 /> Disconnect</Button>} />
      <DialogContent className="sm:max-w-md">
        <form action={run} className="grid gap-4">
          <input type="hidden" name="connectionId" value={connectionId} />
          <DialogHeader>
            <DialogTitle>{provider === "cj" ? "Disconnect this CJ account?" : "Disconnect Anthropic?"}</DialogTitle>
            <DialogDescription>
              {provider === "cj"
                ? "Your stored CJ key and any access tokens are deleted right away and any running check is stopped. Disconnecting sends nothing to CJ. You can connect again at any time."
                : "Your stored Anthropic key is deleted right away and any running check is stopped. Disconnecting sends nothing to Anthropic: the key stays valid there until you delete it in your Anthropic Console."}
            </DialogDescription>
          </DialogHeader>
          {alertsOn && (
            <p className="rounded-lg border p-2.5 text-xs leading-relaxed text-[var(--score-mid)]">Change alerts are still registered in your CJ account. To remove them there, <Link href="/app/sync" className="font-medium underline">turn alerts off on the Sync page</Link> first. If you disconnect now, CJ may keep sending until its subscriptions expire; we ignore anything it sends.</p>
          )}
          <p className="flex items-start gap-2 text-xs text-muted-foreground"><ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-[var(--score-great)]" /> {provider === "cj" ? "Products you’ve already saved in Arcatic are not removed." : "Your products and their copy are not removed."}</p>
          {!state.ok && state.message && <p role="alert" className="text-sm text-[var(--score-low)]">{state.message}</p>}
          <DialogFooter>
            <Button type="submit" variant="destructive" disabled={pending}>{pending ? <><Loader2 className="animate-spin" /> Disconnecting…</> : "Disconnect"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CheckAgainButton({ connectionId, provider = "cj" }: { connectionId: string; provider?: Provider }) {
  const [state, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await checkAgain(prev, fd);
    if (r.ok) toast.success(`Checking with ${PROVIDER_NAME[provider]}…`); else if (r.message) toast.error(r.message);
    return r;
  }, IDLE);
  void state;
  return (
    <form action={run}>
      <input type="hidden" name="connectionId" value={connectionId} />
      <Button type="submit" variant="outline" size="sm" disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <RefreshCw />} Check again</Button>
    </form>
  );
}

/**
 * Keeps the page fresh while work is in flight (verifying, waiting for capacity, …) by re-running the server component.
 * Pauses when the tab is hidden, backs off from 3 s to 15 s, and gives up after 5 minutes (a reload resumes it).
 */
export function StatusPoller({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    let stopped = false; let timer: ReturnType<typeof setTimeout>; let delay = 3000; const started = Date.now();
    const tick = () => {
      if (stopped) return;
      if (Date.now() - started > 5 * 60_000) return;
      if (document.visibilityState === "visible") router.refresh();
      delay = Math.min(delay * 1.4, 15_000);
      timer = setTimeout(tick, delay);
    };
    timer = setTimeout(tick, delay);
    const onVisible = () => { if (document.visibilityState === "visible" && !stopped) router.refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [active, router]);
  return null;
}
