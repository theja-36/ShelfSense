"use server";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { friendlyRpcError, type ActionState } from "@/lib/integrations/lifecycle";
import { PidInput, ProviderInput } from "@/lib/catalog/catalog";

/**
 * Claude copy for a pipeline product. Runs under the signed-in user's own JWT; the role, the limits and what may be used
 * are decided again in SQL. Nothing here talks to Anthropic and no key is involved: asking only queues work for the engine.
 */
async function member(): Promise<{ ok: true; userId: string; workspaceId: string } | { ok: false; state: ActionState }> {
  const session = await getSession();
  if (session.mode !== "cloud") return { ok: false, state: { ok: false, message: "Sign in to write with Claude." } };
  if (session.role === "viewer") return { ok: false, state: { ok: false, message: "Viewers can read drafts but not change them." } };
  return { ok: true, userId: session.user.id, workspaceId: session.workspace.id };
}

const ProductRef = z.object({ provider: ProviderInput, pid: PidInput });

export async function askForCopy(provider: string, pid: string): Promise<ActionState> {
  const ctx = await member();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`ai-write:${ctx.userId}`, 30, 60_000).ok) return { ok: false, message: "Too many requests. Please wait a minute." };
  const parsed = ProductRef.safeParse({ provider, pid });
  if (!parsed.success) return { ok: false, message: "That product could not be found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("ai_copy_request", { p_workspace: ctx.workspaceId, p_provider: parsed.data.provider, p_pid: parsed.data.pid });
  if (error) return { ok: false, message: friendlyRpcError(error, "ai_write") };
  return { ok: true, at: Date.now() };
}

const UseInput = ProductRef.extend({ requestId: z.uuid(), use: z.boolean() });

/** The request id names the draft the person read, so a newer one cannot be approved unseen. */
export async function setDraftUse(provider: string, pid: string, requestId: string, use: boolean): Promise<ActionState> {
  const ctx = await member();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`ai-use:${ctx.userId}`, 60, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const parsed = UseInput.safeParse({ provider, pid, requestId, use });
  if (!parsed.success) return { ok: false, message: "That draft could not be found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("ai_draft_use", { p_workspace: ctx.workspaceId, p_provider: parsed.data.provider, p_pid: parsed.data.pid, p_request: parsed.data.requestId, p_use: parsed.data.use });
  if (error) return { ok: false, message: friendlyRpcError(error, "ai_use") };
  return { ok: true, at: Date.now() };
}
