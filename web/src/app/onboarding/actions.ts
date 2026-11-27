"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { WEIGHT_PRESETS, mergeSettings } from "@/lib/scoring";
import type { Json } from "@/lib/supabase/database.types";

const Input = z.object({
  name: z.string().trim().min(2, "Give your workspace a name (2+ characters).").max(80),
  domain: z.string().trim().toLowerCase().regex(/^$|^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, "Enter a domain like mystore.com, or leave it blank.").max(253),
  region: z.enum(["US", "UK", "EU"]),
  preset: z.enum(["spec", "viral", "margin", "social"]),
});

export async function completeOnboarding(_: { error?: string }, form: FormData): Promise<{ error?: string }> {
  const parsed = Input.safeParse({
    name: form.get("name"),
    domain: String(form.get("domain") ?? "").replace(/^https?:\/\//, "").replace(/\/.*$/, ""),
    region: form.get("region"),
    preset: form.get("preset"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const { name, domain, region, preset } = parsed.data;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // Reuse an un-onboarded workspace the user already owns (e.g. they refreshed mid-flow); otherwise create one.
  const { data: owned } = await supabase.from("workspace_members").select("workspace_id, workspaces(onboarded)").eq("user_id", user.id).eq("role", "owner");
  const existing = owned?.find((m) => { const w = Array.isArray(m.workspaces) ? m.workspaces[0] : m.workspaces; return w && !w.onboarded; });
  let wsId = existing?.workspace_id;
  if (!wsId) {
    const { data, error } = await supabase.rpc("create_workspace", { p_name: name });
    if (error || !data) return { error: "Could not create your workspace. Please try again." };
    wsId = data;
  }

  // Settings first, "onboarded" last: a failure midway leaves the user in onboarding, never half-configured.
  const weights = WEIGHT_PRESETS.find((p) => p.id === preset)!.weights;
  const settings = mergeSettings({ weights, targetRegion: region, storeDomain: domain || "yourstore.com" });
  const { error: sErr } = await supabase.from("workspace_settings").update({ settings: settings as unknown as NonNullable<Json>, updated_by: user.id }).eq("workspace_id", wsId);
  if (sErr) return { error: "Could not save your scoring profile." };
  const { error: wErr } = await supabase.from("workspaces").update({ name, store_domain: domain || null, target_region: region, onboarded: true }).eq("id", wsId);
  if (wErr) return { error: "Could not save your workspace settings." };

  (await cookies()).set("arcatic-ws", wsId, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 365 });
  redirect("/app");
}
