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
import { checkAgain, connectAnthropic, connectSupplier, disconnectConnection, rotateKey } from "@/app/app/settings/integrations/actions";
import { providerName, type ActionState, type Provider } from "@/lib/integrations/lifecycle";
import { DEFAULT_SUPPLIER, supplierByKey } from "@/lib/suppliers/registry";

const IDLE: ActionState = { ok: false };
const NATIVE_SELECT = "h-9 w-full rounded-[10px] border border-input bg-card px-3 text-[14px] outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20";

function FieldError({ id, state, field }: { id: string; state: ActionState; field?: ActionState["field"] }) {
  if (state.ok || !state.message || (field && state.field !== field)) return null;
  return <p id={id} role="alert" className="text-[13px] text-[var(--score-low)]">{state.message}</p>;
}

/** Password-type, never autofilled, never remembered; the value only ever lives in this uncontrolled input until submit. */
const keyField = (provider: Provider) => {
  const supplier = supplierByKey(provider);
  return supplier ? { placeholder: supplier.keyPlaceholder, from: supplier.keyHelp } : { placeholder: "sk-ant-api…", from: "Create a regular API key in your Anthropic Console (not an admin key)." };
};

function KeyField({ state, provider = DEFAULT_SUPPLIER.key, label }: { state: ActionState; provider?: Provider; label?: string }) {
  const bad = !state.ok && state.field === "key";
  const id = `${provider}-key`;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label ?? `${providerName(provider)} API key`}</Label>
      <Input id={id} name="key" type="password" autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" required minLength={20} maxLength={2048}
        placeholder={keyField(provider).placeholder} aria-invalid={bad} aria-describedby={bad ? `${id}-error` : `${id}-help`} data-1p-ignore data-lpignore="true" />
      {bad ? <FieldError id={`${id}-error`} state={state} field="key" /> : <p id={`${id}-help`} className="text-[13px] leading-5 text-muted-foreground">{keyField(provider).from} It is stored encrypted, only the last 4 characters are ever shown, and Arcatic can’t display it again.</p>}
    </div>
  );
}

export function ConnectSupplierDialog({ provider }: { provider: string }) {
  const supplier = supplierByKey(provider) ?? DEFAULT_SUPPLIER;
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await connectSupplier(prev, fd);
    if (r.ok) { setOpen(false); toast.success(`Key saved. Checking it with ${supplier.name}`); }
    return r;
  }, IDLE);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button><PlugZap /> Connect {supplier.name}</Button>} />
      <DialogContent className="sm:max-w-md">
        <form action={run} className="grid gap-4">
          <input type="hidden" name="provider" value={supplier.key} />
          <DialogHeader>
            <DialogTitle>Connect your {supplier.name} account</DialogTitle>
            <DialogDescription>Arcatic uses your own {supplier.name} API key. It never places orders.{supplier.changeAlerts ? ` It only changes something in your ${supplier.name} account if an admin later turns on change alerts.` : ""}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor={`${supplier.key}-label`}>Name</Label>
            <Input id={`${supplier.key}-label`} name="label" defaultValue={supplier.title} required maxLength={60} autoComplete="off" aria-invalid={!state.ok && state.field === "label"} />
            <FieldError id={`${supplier.key}-label-error`} state={state} field="label" />
          </div>
          {supplier.qpsByLevel.length > 1 && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${supplier.key}-level`}>Your {supplier.name} account level</Label>
              <select id={`${supplier.key}-level`} name="level" defaultValue="1" className={NATIVE_SELECT} aria-describedby={`${supplier.key}-level-help`}>
                {supplier.qpsByLevel.map((qps, i) => <option key={i} value={i + 1}>Level {i + 1} · {qps} {qps === 1 ? "request" : "requests"}/second</option>)}
              </select>
              <p id={`${supplier.key}-level-help`} className="text-[13px] leading-5 text-muted-foreground">Sets how fast we may call {supplier.name} for you. Pick the level shown in your {supplier.name} account; if unsure, leave Level 1.</p>
            </div>
          )}
          <KeyField state={state} provider={supplier.key} />
          {!state.ok && state.message && !state.field && <p role="alert" className="text-sm text-[var(--score-low)]">{state.message}</p>}
          <DialogFooter>
            <Button type="submit" disabled={pending}>{pending ? <><Loader2 className="animate-spin" /> Saving</> : "Save and verify"}</Button>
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
    if (r.ok) { setOpen(false); toast.success("Key saved. Checking it with Anthropic"); }
    return r;
  }, IDLE);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button><PlugZap /> Connect Anthropic</Button>} />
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
            <Button type="submit" disabled={pending}>{pending ? <><Loader2 className="animate-spin" /> Saving</> : "Save and verify"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RotateKeyDialog({ connectionId, provider = DEFAULT_SUPPLIER.key, alertsOn = false }: { connectionId: string; provider?: Provider; alertsOn?: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await rotateKey(prev, fd);
    if (r.ok) { setOpen(false); toast.success(`New key saved. Checking it with ${providerName(provider)}`); }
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
            <DialogTitle>Replace your {providerName(provider)} API key</DialogTitle>
            <DialogDescription>
              {provider !== "anthropic"
                ? "The new key replaces the current one immediately, and everything issued for the old key is deleted. If the new key is rejected you’ll see that here, and can paste another."
                : "The new key replaces the current one immediately, and the old one is deleted from Arcatic. It stays valid at Anthropic until you delete it in your Anthropic Console."}
            </DialogDescription>
          </DialogHeader>
          {alertsOn && <p className="text-[13px] leading-5 text-[var(--score-mid)]">Change alerts will be turned off. Turn them on again on the Supplier sync page after the new key is verified.</p>}
          <KeyField state={state} provider={provider} label={`New ${providerName(provider)} API key`} />
          {!state.ok && state.message && !state.field && <p role="alert" className="text-sm text-[var(--score-low)]">{state.message}</p>}
          <DialogFooter>
            <Button type="submit" disabled={pending}>{pending ? <><Loader2 className="animate-spin" /> Saving</> : "Replace and verify"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DisconnectDialog({ connectionId, provider = DEFAULT_SUPPLIER.key, alertsOn = false }: { connectionId: string; provider?: Provider; alertsOn?: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await disconnectConnection(prev, fd);
    if (r.ok) { setOpen(false); toast.success(provider !== "anthropic" ? "Disconnected. Your stored credentials were deleted." : "Disconnected. Your stored key was deleted."); }
    return r;
  }, IDLE);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="destructive" size="sm"><Trash2 /> Disconnect</Button>} />
      <DialogContent className="sm:max-w-md">
        <form action={run} className="grid gap-4">
          <input type="hidden" name="connectionId" value={connectionId} />
          <DialogHeader>
            <DialogTitle>{provider !== "anthropic" ? `Disconnect this ${providerName(provider)} account?` : "Disconnect Anthropic?"}</DialogTitle>
            <DialogDescription>
              {provider !== "anthropic"
                ? `Your stored ${providerName(provider)} key and any access tokens are deleted right away and any running check is stopped. Disconnecting sends nothing to ${providerName(provider)}. You can connect again at any time.`
                : "Your stored Anthropic key is deleted right away and any running check is stopped. Disconnecting sends nothing to Anthropic: the key stays valid there until you delete it in your Anthropic Console."}
            </DialogDescription>
          </DialogHeader>
          {alertsOn && (
            <p className="rounded-[10px] border p-3 text-[13px] leading-5 text-[var(--score-mid)]">Change alerts are still registered in your {providerName(provider)} account. To remove them there, <Link href="/app/sync" className="font-medium underline">turn alerts off on the Supplier sync page</Link> first. If you disconnect now, {providerName(provider)} may keep sending until its subscriptions expire; we ignore anything it sends.</p>
          )}
          <p className="flex items-start gap-2 text-[13px] leading-5 text-muted-foreground"><ShieldCheck className="mt-0.5 size-3.5 shrink-0" /> {provider !== "anthropic" ? "Products you’ve already saved in Arcatic are not removed." : "Your products and their copy are not removed."}</p>
          {!state.ok && state.message && <p role="alert" className="text-sm text-[var(--score-low)]">{state.message}</p>}
          <DialogFooter>
            <Button type="submit" variant="destructive" disabled={pending}>{pending ? <><Loader2 className="animate-spin" /> Disconnecting</> : "Disconnect"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CheckAgainButton({ connectionId, provider = DEFAULT_SUPPLIER.key }: { connectionId: string; provider?: Provider }) {
  const [state, run, pending] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await checkAgain(prev, fd);
    if (r.ok) toast.success(`Checking with ${providerName(provider)}`); else if (r.message) toast.error(r.message);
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
