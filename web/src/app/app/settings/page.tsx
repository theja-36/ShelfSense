"use client";

import { toast } from "sonner";
import { ArrowRight, Download, Trash2 } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { DockArt } from "@/components/art/scenes";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { downloadText } from "@/lib/export";
import { useStore } from "@/lib/store";
import { TeamSection } from "./team";
import { SettingsSection } from "@/components/settings/section";
import { useWorkspace } from "@/components/workspace-context";

export default function SettingsPage() {
  const { settings, setSettings } = useStore();
  const ws = useWorkspace();

  const reset = () => {
    if (!confirm("Clear all approvals, generated copy and settings stored in this browser? This can’t be undone.")) return;
    localStorage.removeItem("arcatic-inventory:v1");
    location.reload();
  };

  return (
    <>
      <PageHeader eyebrow="Workspace" title="Settings" description="Store details, the team and your data. Supplier and AI keys live under Integrations" />
      <div className="grid max-w-5xl gap-6">
        <Link href="/app/settings/integrations" className="surface group grid overflow-hidden transition-colors hover:border-input sm:grid-cols-[1fr_280px]">
          <div className="flex flex-col justify-center p-6">
            <h2 className="flex items-center gap-2 text-[16px] font-medium">Integrations <ArrowRight className="size-4 text-muted-foreground transition-transform duration-150 ease-stock group-hover:translate-x-0.5" /></h2>
            <p className="mt-1.5 max-w-lg text-[14px] leading-[22px] text-muted-foreground">Connect any supplier your workspace uses and your own AI account. No shared keys: each one is stored encrypted on the server, never in your browser</p>
          </div>
          <div className="hidden border-l bg-raised/40 px-5 pt-5 sm:block">
            <DockArt docks={[{ label: "Supplier", state: "open" }, { label: "AI", state: "closed" }, { label: "More", state: "empty" }]} />
          </div>
        </Link>

        <SettingsSection title="Store" description="Used for canonical URLs and product JSON-LD, and to pick shipping and pricing defaults">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2"><Label htmlFor="dom" className="text-[13px] font-normal text-muted-foreground">Store domain</Label><Input id="dom" value={settings.storeDomain} onChange={(e) => setSettings({ storeDomain: e.target.value.replace(/^https?:\/\//, "").replace(/\/.*$/, "") })} placeholder="yourstore.com" className="font-mono text-[13px]" /></div>
            <div className="grid gap-2"><Label className="text-[13px] font-normal text-muted-foreground">Target market</Label>
              <Select value={settings.targetRegion} items={[{ value: "US", label: "United States" }, { value: "UK", label: "United Kingdom" }, { value: "EU", label: "European Union" }]} onValueChange={(v) => v && setSettings({ targetRegion: v as "US" | "UK" | "EU" })}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="US">United States</SelectItem><SelectItem value="UK">United Kingdom</SelectItem><SelectItem value="EU">European Union</SelectItem></SelectContent></Select>
            </div>
          </div>
        </SettingsSection>

        <TeamSection />

        <SettingsSection title="Your data" description={ws.mode === "cloud" ? "Settings, approvals and copy are stored in your workspace, protected by row-level security" : "In demo mode, settings, approvals and generated copy stay in this browser only"}>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => { downloadText("arcatic-settings.json", JSON.stringify(settings, null, 2), "application/json"); toast.success("Settings exported"); }}><Download /> Export settings</Button>
            {ws.mode !== "cloud" && <Button variant="destructive" onClick={reset}><Trash2 /> Reset local data</Button>}
          </div>
        </SettingsSection>
      </div>
    </>
  );
}
