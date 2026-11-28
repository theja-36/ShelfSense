"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { friendlyRpcError, type ActionState } from "@/lib/integrations/lifecycle";
import { CapInput } from "@/lib/budget/budget";
import { LimitInput } from "@/lib/ai/copy";
import { DEFAULT_SUPPLIER } from "@/lib/suppliers/registry";

/** The workspace's own lower cap. Runs under the signed-in user's JWT; the role and the range are decided again in SQL. */
export async function setCap(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await getSession();
  if (session.mode !== "cloud") return { ok: false, message: "Sign in to change the cap." };
  if (session.role !== "owner" && session.role !== "admin") return { ok: false, message: "Only workspace admins can do that." };
  if (!rateLimit(`cap:${session.user.id}`, 20, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const pct = formData.get("pct");
  const parsed = CapInput.safeParse({ pct: typeof pct === "string" ? pct : "" });
  if (!parsed.success) return { ok: false, message: "Please choose one of the offered limits." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("budget_set_cap", { p_workspace: session.workspace.id, p_provider: DEFAULT_SUPPLIER.key, p_pct: parsed.data.pct as number });
  if (error) return { ok: false, message: friendlyRpcError(error, "set_cap") };
  revalidatePath("/app/usage");
  revalidatePath("/app/sync");
  revalidatePath("/app/catalog");
  return { ok: true, at: Date.now() };
}

/** The most Claude may cost this workspace in a calendar month. Admins only, decided again in SQL. */
export async function setAiLimit(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await getSession();
  if (session.mode !== "cloud") return { ok: false, message: "Sign in to change the limit." };
  if (session.role !== "owner" && session.role !== "admin") return { ok: false, message: "Only workspace admins can do that." };
  if (!rateLimit(`ai-limit:${session.user.id}`, 20, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const typed = formData.get("dollars");
  const parsed = LimitInput.safeParse(typeof typed === "string" ? typed : "");
  if (!parsed.success) return { ok: false, message: "Enter an amount from $0 to $100." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("ai_set_monthly_limit", { p_workspace: session.workspace.id, p_cents: parsed.data });
  if (error) return { ok: false, message: friendlyRpcError(error, "ai_limit") };
  revalidatePath("/app/usage");
  return { ok: true, at: Date.now() };
}
