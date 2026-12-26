"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { friendlyRpcError, type ActionState } from "@/lib/integrations/lifecycle";
import { HydrateOneInput, HydrateSelectedInput, MAX_HYDRATE, MAX_SELECTION, PipelineInput, SelectInput, SendSelectedInput, TRACK_CHUNK, TrackInput, TrackSelectedInput, chunks } from "@/lib/catalog/catalog";
import { productIdFor } from "@/lib/suppliers/registry";

/**
 * Shortlist products and load their details. Everything runs under the signed-in user's own JWT (no service key exists in this app);
 * membership, caps and the budget are decided again in SQL. Nothing here talks to a supplier and no credential is involved.
 */
const done = (message?: string): ActionState => ({ ok: true, at: Date.now(), ...(message ? { message } : {}) });
const text = (fd: FormData, k: string) => { const v = fd.get(k); return typeof v === "string" ? v : ""; };

async function memberContext(): Promise<{ ok: true; userId: string; workspaceId: string } | { ok: false; state: ActionState }> {
  const session = await getSession();
  if (session.mode !== "cloud") return { ok: false, state: { ok: false, message: "Sign in to use the catalog." } };
  if (session.role === "viewer") return { ok: false, state: { ok: false, message: "Viewers can look at the catalog but not change it." } };
  return { ok: true, userId: session.user.id, workspaceId: session.workspace.id };
}

export async function setSelected(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`catalog-select:${ctx.userId}`, 120, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const parsed = SelectInput.safeParse({ provider: text(formData, "provider"), pid: text(formData, "pid"), selected: text(formData, "selected") });
  if (!parsed.success) return { ok: false, message: "That product could not be found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("catalog_selection_set", { p_workspace: ctx.workspaceId, p_provider: parsed.data.provider, p_pid: parsed.data.pid, p_selected: parsed.data.selected });
  if (error) return { ok: false, message: friendlyRpcError(error, "sync_select") };
  revalidatePath("/app/catalog");
  return done();
}

export async function clearSelection(): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  const supabase = await createClient();
  const { error } = await supabase.rpc("catalog_selection_clear", { p_workspace: ctx.workspaceId });
  if (error) return { ok: false, message: friendlyRpcError(error, "sync_select") };
  revalidatePath("/app/catalog");
  return done();
}

/** Track / stop tracking one product. Tracking itself costs nothing; the updates an admin switches on do. */
export async function setTracked(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`catalog-track:${ctx.userId}`, 60, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const parsed = TrackInput.safeParse({ provider: text(formData, "provider"), pid: text(formData, "pid"), tracked: text(formData, "tracked") });
  if (!parsed.success) return { ok: false, message: "That product could not be found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("catalog_track_set", { p_workspace: ctx.workspaceId, p_provider: parsed.data.provider, p_pids: [parsed.data.pid], p_tracked: parsed.data.tracked });
  if (error) return { ok: false, message: friendlyRpcError(error, "sync_track") };
  revalidatePath("/app/catalog"); revalidatePath(`/app/catalog/${productIdFor(parsed.data.provider, parsed.data.pid)}`); revalidatePath("/app/sync");
  return done();
}

/** Track / stop tracking everything on the shortlist (the database takes 100 per call). */
export async function trackSelected(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`catalog-track:${ctx.userId}`, 60, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const parsed = TrackSelectedInput.safeParse({ provider: text(formData, "provider"), tracked: text(formData, "tracked") });
  if (!parsed.success) return { ok: false, message: "Please refresh the page and try again." };
  const supabase = await createClient();
  const sel = await supabase.from("catalog_selections").select("supplier_product_id").eq("workspace_id", ctx.workspaceId).eq("provider", parsed.data.provider).order("created_at").limit(MAX_SELECTION);
  if (sel.error) return { ok: false, message: "We couldn’t read your shortlist. Please try again." };
  const pids = (sel.data ?? []).map((r) => r.supplier_product_id);
  if (pids.length === 0) return { ok: false, message: "Select some products first." };
  let applied = 0;
  for (const part of chunks(pids, TRACK_CHUNK)) {
    const { error } = await supabase.rpc("catalog_track_set", { p_workspace: ctx.workspaceId, p_provider: parsed.data.provider, p_pids: part, p_tracked: parsed.data.tracked });
    if (error) {
      revalidatePath("/app/catalog"); revalidatePath("/app/sync");
      return { ok: false, message: (applied ? `Only the first ${applied} were updated. ` : "") + friendlyRpcError(error, "sync_track") };
    }
    applied += part.length;
  }
  revalidatePath("/app/catalog"); revalidatePath("/app/sync");
  const n = `${applied} ${applied === 1 ? "product" : "products"}`;
  return done(parsed.data.tracked ? `Tracking ${n}.` : `Stopped tracking ${n}.`);
}

/** Send one product to the pipeline, or take it out. A pointer only: nothing is copied and no points are used. */
export async function setInPipeline(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`catalog-pipeline:${ctx.userId}`, 60, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const parsed = PipelineInput.safeParse({ provider: text(formData, "provider"), pid: text(formData, "pid"), on: text(formData, "on") });
  if (!parsed.success) return { ok: false, message: "That product could not be found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("pipeline_set", { p_workspace: ctx.workspaceId, p_provider: parsed.data.provider, p_pids: [parsed.data.pid], p_on: parsed.data.on });
  if (error) return { ok: false, message: friendlyRpcError(error, "sync_pipeline") };
  revalidatePath("/app/catalog"); revalidatePath(`/app/catalog/${productIdFor(parsed.data.provider, parsed.data.pid)}`);
  return done(parsed.data.on ? "Sent to the pipeline." : "Removed from the pipeline.");
}

/** Send every shortlisted product that has details and is still offered; say how many were left behind and why. */
export async function sendSelected(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`catalog-pipeline:${ctx.userId}`, 60, 60_000).ok) return { ok: false, message: "Too many changes. Please wait a minute." };
  const parsed = SendSelectedInput.safeParse({ provider: text(formData, "provider") });
  if (!parsed.success) return { ok: false, message: "Please refresh the page and try again." };
  const { provider } = parsed.data;
  const supabase = await createClient();
  const sel = await supabase.from("catalog_selections").select("supplier_product_id").eq("workspace_id", ctx.workspaceId).eq("provider", provider).order("created_at").limit(MAX_SELECTION);
  if (sel.error) return { ok: false, message: "We couldn’t read your shortlist. Please try again." };
  const pids = (sel.data ?? []).map((r) => r.supplier_product_id);
  if (pids.length === 0) return { ok: false, message: "Select some products first." };
  const [prods, items] = await Promise.all([
    supabase.from("catalog_products").select("supplier_product_id, hydrated_at, availability").eq("workspace_id", ctx.workspaceId).eq("provider", provider).in("supplier_product_id", pids),
    supabase.from("pipeline_items").select("supplier_product_id").eq("workspace_id", ctx.workspaceId).eq("provider", provider).limit(MAX_SELECTION),
  ]);
  if (prods.error || items.error) return { ok: false, message: "We couldn’t read your shortlist. Please try again." };
  const there = new Set((items.data ?? []).map((r) => r.supplier_product_id));
  const fresh = (prods.data ?? []).filter((p) => !there.has(p.supplier_product_id));
  const noDetails = fresh.filter((p) => !p.hydrated_at).length;
  const gone = fresh.filter((p) => p.hydrated_at && p.availability !== "active").length;
  const todo = fresh.filter((p) => p.hydrated_at && p.availability === "active").map((p) => p.supplier_product_id);
  const left = [noDetails ? `${noDetails} still ${noDetails === 1 ? "needs" : "need"} details` : "", gone ? `${gone} no longer offered by the supplier` : ""].filter(Boolean).join(", ");
  if (todo.length === 0) return { ok: false, message: left ? `Nothing was sent: ${left}.` : "Your shortlist is already in the pipeline." };
  const { error } = await supabase.rpc("pipeline_set", { p_workspace: ctx.workspaceId, p_provider: provider, p_pids: todo, p_on: true });
  if (error) return { ok: false, message: friendlyRpcError(error, "sync_pipeline") };
  revalidatePath("/app/catalog");
  return done(`Sent ${todo.length} ${todo.length === 1 ? "product" : "products"} to the pipeline.${left ? ` Left out: ${left}.` : ""}`);
}

/** Load details for the shortlisted products that have none yet (first MAX_HYDRATE; the rest stay selected for the next run). */
export async function hydrateSelected(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`catalog-hydrate:${ctx.userId}`, 10, 60_000).ok) return { ok: false, message: "Too many attempts. Please wait a minute and try again." };
  const parsed = HydrateSelectedInput.safeParse({ connectionId: text(formData, "connectionId"), provider: text(formData, "provider") });
  if (!parsed.success) return { ok: false, message: "Connect a supplier account first." };
  const supabase = await createClient();
  const sel = await supabase.from("catalog_selections").select("supplier_product_id").eq("workspace_id", ctx.workspaceId).eq("provider", parsed.data.provider).order("created_at").limit(200);
  if (sel.error) return { ok: false, message: "We couldn’t read your shortlist. Please try again." };
  const pids = (sel.data ?? []).map((r) => r.supplier_product_id);
  if (pids.length === 0) return { ok: false, message: "Select some products first." };
  const pending = await supabase.from("catalog_products").select("supplier_product_id").eq("workspace_id", ctx.workspaceId).eq("provider", parsed.data.provider).in("supplier_product_id", pids).is("hydrated_at", null).order("supplier_product_id").limit(MAX_HYDRATE);
  if (pending.error) return { ok: false, message: "We couldn’t read your shortlist. Please try again." };
  const todo = (pending.data ?? []).map((r) => r.supplier_product_id);
  if (todo.length === 0) return { ok: false, message: "All selected products already have their details." };
  const { error } = await supabase.rpc("enqueue_hydrate", { p_connection: parsed.data.connectionId, p_pids: todo });
  if (error) return { ok: false, message: friendlyRpcError(error, "sync_hydrate") };
  revalidatePath("/app/catalog"); revalidatePath("/app/sync");
  return done(todo.length === 1 ? "Loading details for 1 product." : `Loading details for ${todo.length} products.`);
}

export async function hydrateOne(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await memberContext();
  if (!ctx.ok) return ctx.state;
  if (!rateLimit(`catalog-hydrate:${ctx.userId}`, 10, 60_000).ok) return { ok: false, message: "Too many attempts. Please wait a minute and try again." };
  const parsed = HydrateOneInput.safeParse({ connectionId: text(formData, "connectionId"), provider: text(formData, "provider"), pid: text(formData, "pid") });
  if (!parsed.success) return { ok: false, message: "That product could not be found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("enqueue_hydrate", { p_connection: parsed.data.connectionId, p_pids: [parsed.data.pid] });
  if (error) return { ok: false, message: friendlyRpcError(error, "sync_hydrate") };
  revalidatePath(`/app/catalog/${productIdFor(parsed.data.provider, parsed.data.pid)}`); revalidatePath("/app/sync");
  return done("Loading details for this product.");
}
