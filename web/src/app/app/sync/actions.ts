"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { firstIssue, friendlyRpcError, type ActionState } from "@/lib/integrations/lifecycle";
import { JobIdInput, RunInput, toParams } from "@/lib/sync/sync";
import { SaveInput, ScheduleInput, SearchIdInput } from "@/lib/searches/searches";
import { ItemsInput } from "@/lib/failures/failures";
import { AlertsInput, RefreshInput } from "@/lib/updates/updates";
import { DEFAULT_SUPPLIER } from "@/lib/suppliers/registry";

/**
 * Start / stop / retry a discovery run. Runs under the signed-in user's own JWT (no service key exists in this app);
 * the role (member or above) and every cost cap are decided again in SQL. Nothing here talks to CJ and no credential is involved.
 */
const PATH = "/app/sync";
const done = (): ActionState => ({ ok: true, at: Date.now() });
const text = (fd: FormData, k: string) => { const v = fd.get(k); return typeof v === "string" ? v : ""; };

async function memberContext(): Promise<{ ok: true; userId: string } | { ok: false; state: ActionState }> {
  const session = await getSession();
  if (session.mode !== "cloud") return { ok: false, state: { ok: false, message: "Sign in to run a sync." } };
  if (session.role === "viewer") return { ok: false, state: { ok: false, message: "Viewers can look at syncs but not start them." } };
  return { ok: true, userId: session.user.id };
}

/** Admin+ for anything that spends points on a schedule or changes something in the CJ account. SQL checks the role again. */
async function adminContext(): Promise<{ ok: true; userId: string } | { ok: false; state: ActionState }> {
  const session = await getSession();
  if (session.mode !== "cloud") return { ok: false, state: { ok: false, message: "Sign in to change automatic updates." } };
  if (session.role !== "owner" && session.role !== "admin") return { ok: false, state: { ok: false, message: "Only workspace admins can do that." } };
  return { ok: true, userId: session.user.id };
}

export async function setRefreshSchedule(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`updates:${ctx.userId}`, 20, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const parsed = RefreshInput.safeParse({ connectionId: text(formData, "connectionId"), hours: text(formData, "hours") });
  if (!parsed.success) return { ok: false, message: "Please choose one of the offered schedules." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("connection_set_refresh", { p_connection: parsed.data.connectionId, p_hours: parsed.data.hours as number });
  if (error) return { ok: false, message: friendlyRpcError(error, "set_refresh") };
  revalidatePath(PATH);
  return done();
}

export async function setAlerts(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`updates:${ctx.userId}`, 20, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const parsed = AlertsInput.safeParse({ connectionId: text(formData, "connectionId"), enabled: text(formData, "enabled") });
  if (!parsed.success) return { ok: false, message: "Please refresh the page and try again." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("connection_set_webhooks", { p_connection: parsed.data.connectionId, p_enabled: parsed.data.enabled });
  if (error) return { ok: false, message: friendlyRpcError(error, "set_alerts") };
  revalidatePath(PATH); revalidatePath("/app/settings/integrations");
  return done();
}

const runFields = (fd: FormData) => ({
  connectionId: text(fd, "connectionId"), keyWord: text(fd, "keyWord"), countryCode: text(fd, "countryCode"),
  minPrice: text(fd, "minPrice"), maxPrice: text(fd, "maxPrice"), maxPages: text(fd, "maxPages") || undefined, pageSize: text(fd, "pageSize") || undefined,
});

export async function startDiscovery(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`sync-run:${ctx.userId}`, 10, 60_000).ok) return { ok: false, message: "Too many attempts. Please wait a minute and try again." };
  const parsed = RunInput.safeParse(runFields(formData));
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error).message };
  const supabase = await createClient();
  const { error } = await supabase.rpc("enqueue_discovery", { p_connection: parsed.data.connectionId, p_params: toParams(parsed.data) as never });
  if (error) return { ok: false, message: friendlyRpcError(error, "sync_run") };
  revalidatePath(PATH);
  return done();
}

export async function cancelRun(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  const parsed = JobIdInput.safeParse({ jobId: text(formData, "jobId") });
  if (!parsed.success) return { ok: false, message: "That run could not be found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cancel_sync_job", { p_job: parsed.data.jobId });
  if (error) return { ok: false, message: friendlyRpcError(error, "sync_cancel") };
  revalidatePath(PATH);
  return done();
}

export async function retryFailedPages(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`sync-retry:${ctx.userId}`, 10, 60_000).ok) return { ok: false, message: "Too many attempts. Please wait a minute and try again." };
  const parsed = JobIdInput.safeParse({ jobId: text(formData, "jobId") });
  if (!parsed.success) return { ok: false, message: "That run could not be found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("request_retry_failed", { p_job: parsed.data.jobId });
  if (error) return { ok: false, message: friendlyRpcError(error, "sync_retry") };
  revalidatePath(PATH);
  return done();
}

// ───────────────────────────── saved searches ─────────────────────────────
export async function saveSearch(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`searches:${ctx.userId}`, 20, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const search = RunInput.safeParse(runFields(formData));
  if (!search.success) return { ok: false, message: firstIssue(search.error).message };
  const meta = SaveInput.safeParse({ name: text(formData, "searchName"), hours: text(formData, "searchHours") });
  if (!meta.success) return { ok: false, message: firstIssue(meta.error).message };
  const session = await getSession();
  if (session.mode !== "cloud") return { ok: false, message: "Sign in to save a search." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("saved_search_create", { p_workspace: session.workspace.id, p_provider: DEFAULT_SUPPLIER.key, p_name: meta.data.name, p_params: toParams(search.data) as never, p_every_hours: meta.data.hours as number });
  if (error) return { ok: false, message: friendlyRpcError(error, "search_save") };
  revalidatePath(PATH); revalidatePath("/app/usage");
  return done();
}

export async function setSearchSchedule(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`searches:${ctx.userId}`, 20, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const parsed = ScheduleInput.safeParse({ searchId: text(formData, "searchId"), hours: text(formData, "searchHours") });
  if (!parsed.success) return { ok: false, message: "Please choose one of the offered schedules." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("saved_search_set_schedule", { p_search: parsed.data.searchId, p_every_hours: parsed.data.hours as number });
  if (error) return { ok: false, message: friendlyRpcError(error, "search_schedule") };
  revalidatePath(PATH); revalidatePath("/app/usage");
  return done();
}

export async function deleteSearch(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await adminContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`searches:${ctx.userId}`, 20, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const parsed = SearchIdInput.safeParse({ searchId: text(formData, "searchId") });
  if (!parsed.success) return { ok: false, message: "That saved search could not be found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("saved_search_delete", { p_search: parsed.data.searchId });
  if (error) return { ok: false, message: friendlyRpcError(error, "search_delete") };
  revalidatePath(PATH); revalidatePath("/app/usage");
  return done();
}

export async function runSearch(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`sync-run:${ctx.userId}`, 10, 60_000).ok) return { ok: false, message: "Too many attempts. Please wait a minute and try again." };
  const parsed = SearchIdInput.safeParse({ searchId: text(formData, "searchId") });
  if (!parsed.success) return { ok: false, message: "That saved search could not be found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("saved_search_run", { p_search: parsed.data.searchId });
  if (error) return { ok: false, message: friendlyRpcError(error, "sync_run") };
  revalidatePath(PATH);
  return done();
}

// ───────────────────────────── failed items ─────────────────────────────
async function failedItemsAction(formData: FormData, what: "retry" | "dismiss"): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`sync-retry:${ctx.userId}`, 10, 60_000).ok) return { ok: false, message: "Too many attempts. Please wait a minute and try again." };
  const parsed = ItemsInput.safeParse({ items: formData.getAll("item").filter((v) => typeof v === "string") });
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error).message };
  const session = await getSession();
  if (session.mode !== "cloud") return { ok: false, message: "Sign in first." };
  const supabase = await createClient();
  const args = { p_workspace: session.workspace.id, p_items: parsed.data.items };
  const { error } = what === "retry" ? await supabase.rpc("request_retry_items", args) : await supabase.rpc("dismiss_failed_items", args);
  if (error) return { ok: false, message: friendlyRpcError(error, what === "retry" ? "failed_retry" : "failed_dismiss") };
  revalidatePath(PATH);
  return done();
}
export async function retryFailedItems(_prev: ActionState, formData: FormData): Promise<ActionState> { return failedItemsAction(formData, "retry"); }
export async function dismissFailedItems(_prev: ActionState, formData: FormData): Promise<ActionState> { return failedItemsAction(formData, "dismiss"); }
