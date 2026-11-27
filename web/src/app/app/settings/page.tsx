"use client";

import { toast } from "sonner";
import { ArrowRight, Download, PlugZap, Trash2 } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { downloadText } from "@/lib/export";
import { useStore } from "@/lib/store";
import { TeamSection } from "./team";
import { useWorkspace } from "@/components/workspace-context";

export default function SettingsPage() {
  const { settings, setSettings } = useStore();
  const ws = useWorkspace();

  const reset = () => {
    if (!confirm("Clear all approvals, generated copy and settings stored in this browser?")) return;
    localStorage.removeItem("arcatic-inventory:v1");
    location.reload();
  };

  return (
    <>
      <PageHeader eyebrow="Settings" title="Workspace settings" description="Store details, team and your data. Third-party credentials are managed under Integrations." />
      <div className="grid max-w-4xl gap-6">
        <section className="surface flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-accent text-primary"><PlugZap className="size-5" /></span>
            <div>
              <h2 className="text-sm font-semibold">Integrations</h2>
              <p className="mt-0.5 max-w-xl text-xs leading-relaxed text-muted-foreground">Bring your own accounts. Arcatic never uses a shared CJ or AI key: each workspace connects its own, and credentials are stored encrypted on the server — never in your browser.</p>
            </div>
          </div>
          <Link href="/app/settings/integrations" className={buttonVariants({ variant: "outline" })}>Manage connections <ArrowRight /></Link>
        </section>

        <section className="surface p-5">
          <h2 className="mb-4 text-sm font-semibold">Store</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="dom" className="text-xs text-muted-foreground">Store domain (canonical URLs, JSON-LD)</Label><Input id="dom" value={settings.storeDomain} onChange={(e) => setSettings({ storeDomain: e.target.value.replace(/^https?:\/\//, "").replace(/\/.*$/, "") })} className="h-9" /></div>
            <div className="space-y-1.5"><Label className="text-xs text-muted-foreground">Target market</Label>
              <Select value={settings.targetRegion} items={[{ value: "US", label: "United States" }, { value: "UK", label: "United Kingdom" }, { value: "EU", label: "European Union" }]} onValueChange={(v) => v && setSettings({ targetRegion: v as "US" | "UK" | "EU" })}><SelectTrigger className="h-9 w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="US">United States</SelectItem><SelectItem value="UK">United Kingdom</SelectItem><SelectItem value="EU">European Union</SelectItem></SelectContent></Select>
            </div>
          </div>
        </section>

        <TeamSection />

        <section className="surface p-5">
          <h2 className="mb-1 text-sm font-semibold">Your data</h2>
          <p className="mb-4 text-xs text-muted-foreground">In demo mode, settings, approvals and generated copy stay in this browser (localStorage). When signed in they are stored in your workspace in Postgres, protected by row-level security.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => { downloadText("arcatic-settings.json", JSON.stringify(settings, null, 2), "application/json"); toast.success("Settings exported"); }}><Download /> Export settings</Button>
            {ws.mode !== "cloud" && <Button variant="destructive" onClick={reset}><Trash2 /> Reset local data</Button>}
          </div>
        </section>
      </div>
    </>
  );
}
