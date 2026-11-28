"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { ConnectAiInput, ConnectionIdInput, RotateAiInput, firstIssue, friendlyRpcError, supplierInputs, type ActionState } from "@/lib/integrations/lifecycle";
import { DEFAULT_SUPPLIER, supplierByKey } from "@/lib/suppliers/registry";

/**
 * Connect / rotate / disconnect / check-again.
 * The browser sends the API key to THIS server action over HTTPS; it is passed straight to a SECURITY DEFINER function under the
 * user's own JWT (no service key exists in this app) and is never returned, logged, stored in a URL, or put in the action state.
 * Authorization is decided in SQL (admin of the workspace); the checks here only make the messages friendly.
 */

const PATH = "/app/settings/integrations";
const done = (): ActionState => ({ ok: true, at: Date.now() });

async function adminContext(): Promise<{ ok: true; userId: string; workspaceId: string } | { ok: false; state: ActionState }> {
  const session = await getSession();
  if (session.mode !== "cloud") return { ok: false, state: { ok: false, message: "Sign in to manage integrations." } };
  if (session.role !== "owner" && session.role !== "admin") return { ok: false, state: { ok: false, message: "Only workspace admins can do that." } };
  return { ok: true, userId: session.user.id, workspaceId: session.workspace.id };
}

const text = (fd: FormData, k: string) => { const v = fd.get(k); return typeof v === "string" ? v : ""; };

export async function connectSupplier(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`connect:${ctx.userId}`, 10, 60_000).ok) return { ok: false, message: "Too many attempts. Please wait a minute and try again." };
  const supplier = supplierByKey(text(formData, "provider"));
  if (!supplier) return { ok: false, message: "That provider isn’t available yet." };
  const parsed = supplierInputs(supplier.key).connect.safeParse({ workspaceId: ctx.workspaceId, label: text(formData, "label"), level: text(formData, "level") || "1", key: text(formData, "key") });
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("connection_connect", {
    p_workspace: parsed.data.workspaceId, p_provider: supplier.key, p_label: parsed.data.label, p_account_level: parsed.data.level, p_secret: parsed.data.key,
  });
  if (error) return { ok: false, message: friendlyRpcError(error, "connect", supplier.key) };
  revalidatePath(PATH);
  return done();
}

export async function connectAnthropic(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`connect:${ctx.userId}`, 10, 60_000).ok) return { ok: false, message: "Too many attempts. Please wait a minute and try again." };
  const parsed = ConnectAiInput.safeParse({ workspaceId: ctx.workspaceId, label: text(formData, "label"), key: text(formData, "key") });
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("connection_connect", {
    p_workspace: parsed.data.workspaceId, p_provider: "anthropic", p_label: parsed.data.label, p_account_level: 1, p_secret: parsed.data.key,   // the level means nothing for Anthropic
  });
  if (error) return { ok: false, message: friendlyRpcError(error, "connect", "anthropic") };
  revalidatePath(PATH);
  return done();
}

export async function rotateKey(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`rotate:${ctx.userId}`, 10, 60_000).ok) return { ok: false, message: "Too many attempts. Please wait a minute and try again." };
  // which form was used only picks the wording; the database checks the key against the connection's real provider
  const asked = text(formData, "provider");
  const provider = asked === "anthropic" ? asked : (supplierByKey(asked)?.key ?? DEFAULT_SUPPLIER.key);
  const parsed = (provider === "anthropic" ? RotateAiInput : supplierInputs(provider).rotate).safeParse({ connectionId: text(formData, "connectionId"), key: text(formData, "key") });
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("connection_store_secret", { p_connection: parsed.data.connectionId, p_secret: parsed.data.key });
  if (error) return { ok: false, message: friendlyRpcError(error, "rotate", provider) };
  revalidatePath(PATH);
  return done();
}

export async function disconnectConnection(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx.state;
  const parsed = ConnectionIdInput.safeParse({ connectionId: text(formData, "connectionId") });
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("connection_request_disconnect", { p_connection: parsed.data.connectionId });
  if (error) return { ok: false, message: friendlyRpcError(error, "disconnect") };
  revalidatePath(PATH);
  return done();
}

export async function checkAgain(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx.state;
  const parsed = ConnectionIdInput.safeParse({ connectionId: text(formData, "connectionId") });
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("connection_request_validation", { p_connection: parsed.data.connectionId });
  if (error) return { ok: false, message: friendlyRpcError(error, "recheck") };
  revalidatePath(PATH);
  return done();
}
