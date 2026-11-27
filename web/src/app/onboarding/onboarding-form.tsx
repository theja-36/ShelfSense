"use client";

import { useActionState, useState } from "react";
import { motion } from "motion/react";
import { ArrowLeft, ArrowRight, Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { WEIGHT_PRESETS } from "@/lib/scoring";
import { cn } from "@/lib/utils";
import { completeOnboarding } from "./actions";

const REGIONS = [{ id: "US", label: "United States" }, { id: "UK", label: "United Kingdom" }, { id: "EU", label: "European Union" }] as const;
const STEPS = ["Workspace", "Market", "Scoring style"] as const;

export function OnboardingForm({ defaultName }: { defaultName: string }) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState(defaultName);
  const [domain, setDomain] = useState("");
  const [region, setRegion] = useState<"US" | "UK" | "EU">("US");
  const [preset, setPreset] = useState("spec");
  const [state, action, pending] = useActionState(completeOnboarding, {});
  const canNext = step === 0 ? name.trim().length >= 2 : true;

  return (
    <form action={action}>
      <input type="hidden" name="name" value={name} />
      <input type="hidden" name="domain" value={domain} />
      <input type="hidden" name="region" value={region} />
      <input type="hidden" name="preset" value={preset} />

      <ol className="mb-8 flex items-center gap-2" aria-label="Progress">
        {STEPS.map((s, i) => (
          <li key={s} className="flex flex-1 items-center gap-2" aria-current={i === step ? "step" : undefined}>
            <span className={cn("grid size-6 shrink-0 place-items-center rounded-full border text-xs font-semibold transition-colors", i < step ? "border-[var(--score-great)] bg-[var(--score-great)]/15 text-[var(--score-great)]" : i === step ? "border-primary bg-primary/15 text-primary" : "text-muted-foreground")}>{i < step ? <Check className="size-3.5" /> : i + 1}</span>
            <span className={cn("hidden text-xs sm:block", i === step ? "font-medium" : "text-muted-foreground")}>{s}</span>
            {i < STEPS.length - 1 && <span className="h-px flex-1 bg-border" />}
          </li>
        ))}
      </ol>

      <motion.div key={step} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.25 }} className="min-h-[220px]">
        {step === 0 && (
          <div className="space-y-4">
            <div><h2 className="font-display text-3xl">Name your workspace</h2><p className="mt-1 text-sm text-muted-foreground">Usually your store or brand. Teammates you invite will share it.</p></div>
            <div className="space-y-1.5"><Label htmlFor="ws-name">Workspace name</Label><Input id="ws-name" value={name} onChange={(e) => setName(e.target.value)} className="h-10" maxLength={80} autoFocus /></div>
          </div>
        )}
        {step === 1 && (
          <div className="space-y-4">
            <div><h2 className="font-display text-3xl">Where do you sell?</h2><p className="mt-1 text-sm text-muted-foreground">Sets which demand region and warehouses count as “local” in your scores.</p></div>
            <div role="radiogroup" aria-label="Target market" className="grid gap-2 sm:grid-cols-3">
              {REGIONS.map((r) => <button type="button" role="radio" aria-checked={region === r.id} key={r.id} onClick={() => setRegion(r.id)} className={cn("rounded-xl border px-3 py-3 text-left text-sm transition-colors", region === r.id ? "border-primary bg-primary/10" : "hover:bg-muted")}><span className="font-medium">{r.label}</span></button>)}
            </div>
            <div className="space-y-1.5"><Label htmlFor="dom">Store domain <span className="text-muted-foreground">(optional)</span></Label><Input id="dom" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="mystore.com" className="h-10" inputMode="url" autoComplete="off" /><p className="text-xs text-muted-foreground">Used for canonical URLs and schema markup in generated copy.</p></div>
          </div>
        )}
        {step === 2 && (
          <div className="space-y-4">
            <div><h2 className="font-display text-3xl">How should we weigh products?</h2><p className="mt-1 text-sm text-muted-foreground">You can fine-tune every weight later in the Scoring lab.</p></div>
            <div role="radiogroup" aria-label="Scoring preset" className="grid gap-2">
              {WEIGHT_PRESETS.map((p) => <button type="button" role="radio" aria-checked={preset === p.id} key={p.id} onClick={() => setPreset(p.id)} className={cn("flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-left transition-colors", preset === p.id ? "border-primary bg-primary/10" : "hover:bg-muted")}><span><span className="block text-sm font-medium">{p.label}</span><span className="block text-xs text-muted-foreground">{p.hint}</span></span>{preset === p.id && <Check className="mt-0.5 size-4 text-primary" />}</button>)}
            </div>
          </div>
        )}
      </motion.div>

      <div aria-live="polite" className="mt-2 min-h-5 text-sm text-[var(--score-low)]">{state.error}</div>
      <div className="mt-4 flex justify-between">
        <Button type="button" variant="ghost" onClick={() => setStep((s) => s - 1)} disabled={step === 0 || pending}><ArrowLeft /> Back</Button>
        {step < STEPS.length - 1
          ? <Button key="next" type="button" onClick={() => setStep((s) => s + 1)} disabled={!canNext}>Continue <ArrowRight /></Button>
          : <Button key="finish" type="submit" disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <Check />} Finish setup</Button>}
      </div>
    </form>
  );
}
