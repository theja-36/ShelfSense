"use client";

import { useActionState, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ArrowLeft, ArrowRight, Check, Loader2 } from "lucide-react";
import { DockArt } from "@/components/art/scenes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { WEIGHT_PRESETS } from "@/lib/scoring";
import { cn } from "@/lib/utils";
import { completeOnboarding } from "./actions";

const REGIONS = [{ id: "US", label: "United States" }, { id: "UK", label: "United Kingdom" }, { id: "EU", label: "European Union" }] as const;
const STEPS = ["Workspace", "Market", "Scoring style"] as const;

const choice = (on: boolean) =>
  cn(
    "rounded-[10px] border bg-card text-left transition-colors duration-150",
    on ? "border-primary shadow-[inset_0_0_0_1px_var(--primary)]" : "hover:border-input hover:bg-raised/60",
  );

export function OnboardingForm({ defaultName }: { defaultName: string }) {
  const reduce = useReducedMotion();
  const [step, setStep] = useState(0);
  const [name, setName] = useState(defaultName);
  const [domain, setDomain] = useState("");
  const [region, setRegion] = useState<"US" | "UK" | "EU">("US");
  const [preset, setPreset] = useState("spec");
  const [state, action, pending] = useActionState(completeOnboarding, {});
  const canNext = step === 0 ? name.trim().length >= 2 : true;

  return (
    <form action={action} className="grid flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <input type="hidden" name="name" value={name} />
      <input type="hidden" name="domain" value={domain} />
      <input type="hidden" name="region" value={region} />
      <input type="hidden" name="preset" value={preset} />

      <div className="flex flex-col px-4 sm:px-10">
        <div className="mx-auto my-auto w-full max-w-[480px] py-12">
          <ol className="mb-10 flex items-center gap-3" aria-label="Progress">
            {STEPS.map((s, i) => (
              <li key={s} className="flex flex-1 items-center gap-2" aria-current={i === step ? "step" : undefined}>
                <span
                  className={cn(
                    "grid size-6 shrink-0 place-items-center rounded-[6px] font-mono text-[12px] transition-colors duration-150",
                    i < step ? "bg-foreground text-background" : i === step ? "border border-foreground text-foreground" : "border text-muted-foreground",
                  )}
                >
                  {i < step ? <Check className="size-3.5" /> : i + 1}
                </span>
                <span className={cn("hidden text-[13px] sm:block", i === step ? "text-foreground" : "text-muted-foreground")}>{s}</span>
                {i < STEPS.length - 1 && <span className="h-px flex-1 bg-border" />}
              </li>
            ))}
          </ol>

          <motion.div key={step} initial={{ opacity: 0, y: reduce ? 0 : 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: reduce ? 0 : 0.3, ease: [0.22, 1, 0.36, 1] }} className="min-h-[260px]">
            {step === 0 && (
              <div className="space-y-6">
                <div>
                  <h1 className="font-display text-[32px] leading-[1.15]">Name your workspace</h1>
                  <p className="mt-2 text-[14px] leading-[22px] text-muted-foreground">Usually your store or brand. Teammates you invite share it.</p>
                </div>
                <div className="space-y-2"><Label htmlFor="ws-name">Workspace name</Label><Input id="ws-name" value={name} onChange={(e) => setName(e.target.value)} className="h-11" maxLength={80} autoFocus /></div>
              </div>
            )}
            {step === 1 && (
              <div className="space-y-6">
                <div>
                  <h1 className="font-display text-[32px] leading-[1.15]">Where do you sell?</h1>
                  <p className="mt-2 text-[14px] leading-[22px] text-muted-foreground">Sets which demand region and warehouses count as local in your scores.</p>
                </div>
                <div role="radiogroup" aria-label="Target market" className="grid gap-2 sm:grid-cols-3">
                  {REGIONS.map((r) => (
                    <button type="button" role="radio" aria-checked={region === r.id} key={r.id} onClick={() => setRegion(r.id)} className={cn(choice(region === r.id), "flex h-11 items-center justify-between px-3 text-[14px]")}>
                      <span className="font-medium">{r.label}</span>
                      {region === r.id && <Check className="size-4 text-primary" />}
                    </button>
                  ))}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="dom">Store domain <span className="font-normal text-muted-foreground">(optional)</span></Label>
                  <Input id="dom" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="mystore.com" className="h-11" inputMode="url" autoComplete="off" />
                  <p className="text-[13px] text-muted-foreground">Used for canonical addresses and schema markup in generated copy</p>
                </div>
              </div>
            )}
            {step === 2 && (
              <div className="space-y-6">
                <div>
                  <h1 className="font-display text-[32px] leading-[1.15]">How should products be weighed?</h1>
                  <p className="mt-2 text-[14px] leading-[22px] text-muted-foreground">You can change every weight later in the Scoring lab.</p>
                </div>
                <div role="radiogroup" aria-label="Scoring preset" className="grid gap-2">
                  {WEIGHT_PRESETS.map((p) => (
                    <button type="button" role="radio" aria-checked={preset === p.id} key={p.id} onClick={() => setPreset(p.id)} className={cn(choice(preset === p.id), "flex items-start justify-between gap-3 px-4 py-3")}>
                      <span>
                        <span className="block text-[14px] font-medium">{p.label}</span>
                        <span className="mt-0.5 block text-[13px] leading-5 text-muted-foreground">{p.hint}</span>
                      </span>
                      {preset === p.id && <Check className="mt-0.5 size-4 shrink-0 text-primary" />}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </motion.div>

          <div aria-live="polite" className="mt-2 min-h-5 text-[14px] text-[var(--destructive)]">{state.error}</div>
          <div className="mt-6 flex justify-between border-t pt-6">
            <Button type="button" variant="ghost" onClick={() => setStep((s) => s - 1)} disabled={step === 0 || pending}><ArrowLeft /> Back</Button>
            {step < STEPS.length - 1
              ? <Button key="next" type="button" onClick={() => setStep((s) => s + 1)} disabled={!canNext}>Continue <ArrowRight /></Button>
              : <Button key="finish" type="submit" disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <Check />} Finish setup</Button>}
          </div>
        </div>
      </div>

      <aside className="hidden flex-col justify-center gap-10 border-l bg-sidebar px-12 py-16 lg:flex" aria-label="Setup progress">
        <div className="max-w-[460px]">
          <p className="text-[20px] leading-[30px]">Three doors to open, then your workspace is ready.</p>
          <p className="mt-3 text-[14px] leading-[22px] text-muted-foreground">Connect your supplier and your Anthropic key afterwards in Settings, under Integrations. Each workspace uses its own keys.</p>
        </div>
        <div>
          <DockArt docks={STEPS.map((s, i) => ({ label: s, state: i < step ? "open" : "closed" }))} title={`${step} of ${STEPS.length} setup steps done`} />
          <ol className="mt-3 grid grid-cols-3 gap-4 px-[3%] text-center text-[13px]">
            {STEPS.map((s, i) => (
              <li key={s} className={i < step ? "text-foreground" : "text-muted-foreground"}>{s}</li>
            ))}
          </ol>
        </div>
      </aside>
    </form>
  );
}
