/**
 * Pure helpers for the connect / rotate / disconnect flows (no I/O, so they are unit-tested without a server).
 * Rules enforced here AND again in SQL (the database is the authority):
 *   - an API key is never returned, echoed, logged, or put in a URL; error text is chosen from a fixed table, never taken from the key or the DB message
 *   - the key is trimmed (pasted keys often carry a trailing newline) and must contain no whitespace
 *   - a key pasted into the other provider's form is refused (it must never be sent to the wrong company)
 */
import { z } from "zod";
import { DEFAULT_SUPPLIER, supplierByKey, supplierName } from "../suppliers/registry";

export const KEY_MIN = 20;
export const KEY_MAX = 2048;

/** A supplier's key from the registry, or "anthropic" for the AI service. */
export type Provider = string;
export const providerName = (provider: Provider) => (provider === "anthropic" ? "Anthropic" : supplierName(provider));

const keyText = (from: string, tooLong: string) =>
  z.string().min(KEY_MIN, `That key is too short. Paste the whole API key from ${from}.`).max(KEY_MAX, tooLong).regex(/^\S+$/, "The key must not contain spaces or line breaks.");
const trimmed = z.string().transform((s) => s.trim());

const supplierKey = (name: string) => trimmed.pipe(keyText(`your ${name} account`, `That key is too long to be a ${name} API key.`).refine((s) => !/^sk-ant-/i.test(s), `That looks like an Anthropic key. Paste your ${name} API key here.`));

const aiKey = trimmed.pipe(
  keyText("the Anthropic Console", "That key is too long to be an Anthropic API key.")
    .refine((s) => s.startsWith("sk-ant-"), "That doesn’t look like an Anthropic API key. It starts with sk-ant-.")
    .refine((s) => !/^sk-ant-(admin|oat)/i.test(s), "That is an admin key or sign-in token. Use a regular API key from the Anthropic Console."),
);

const label = z.string().transform((s) => s.trim()).pipe(z.string().min(1, "Give this connection a name.").max(60, "Use at most 60 characters for the name."));

/** The connect and replace forms of one supplier. */
export const supplierInputs = (provider: Provider = DEFAULT_SUPPLIER.key) => {
  const supplier = supplierByKey(provider) ?? DEFAULT_SUPPLIER;
  const key = supplierKey(supplier.name);
  return {
    connect: z.object({ workspaceId: z.uuid(), label, level: z.coerce.number().int().min(1).max(supplier.qpsByLevel.length), key }),
    rotate: z.object({ connectionId: z.uuid(), key }),
  };
};
export const ConnectInput = supplierInputs().connect;
export const ConnectAiInput = z.object({ workspaceId: z.uuid(), label, key: aiKey });
export const RotateInput = supplierInputs().rotate;
export const RotateAiInput = z.object({ connectionId: z.uuid(), key: aiKey });
export const ConnectionIdInput = z.object({ connectionId: z.uuid() });

export type ActionState = { ok: boolean; message?: string; field?: "key" | "label" | "level"; at?: number };

/** First zod issue -> a user-safe message. The issue message comes from OUR schema text above, never from the submitted value. */
export function firstIssue(err: z.ZodError): ActionState {
  const i = err.issues[0];
  const field = i?.path[0] === "key" ? "key" : i?.path[0] === "label" ? "label" : i?.path[0] === "level" ? "level" : undefined;
  return { ok: false, message: i?.message ?? "Please check the form.", ...(field ? { field } : {}) };
}

type RpcError = { code?: string | null; message?: string | null } | null | undefined;

/**
 * Maps a PostgREST/Postgres error to a fixed, user-safe sentence. Only the SQLSTATE and a few known marker words are consulted;
 * the original message is never shown (it could, in a bug, quote input).
 */
export function friendlyRpcError(err: RpcError, action: "connect" | "rotate" | "disconnect" | "recheck" | "sync_run" | "sync_cancel" | "sync_retry" | "sync_hydrate" | "sync_select" | "sync_track" | "sync_pipeline" | "set_refresh" | "set_alerts" | "set_cap" | "search_save" | "search_schedule" | "search_delete" | "failed_retry" | "failed_dismiss" | "ai_write" | "ai_use" | "ai_limit", provider: Provider = DEFAULT_SUPPLIER.key): string {
  const code = err?.code ?? "";
  const msg = (err?.message ?? "").toLowerCase();
  if (action === "ai_write" || action === "ai_use" || action === "ai_limit") return aiError(code, msg, action);
  const name = providerName(provider);
  if (code === "42501") return action.startsWith("sync_") || action.startsWith("failed_") ? "You need to be a member of this workspace (not a viewer) to do that." : "Only workspace admins can do that.";
  if (code === "28000") return "Your session expired. Please sign in again.";
  if (msg.includes("name_taken")) return "You already have a saved search with that name.";
  if (code === "23505" || msg.includes("connection_conflict")) return `This workspace already has ${provider === "anthropic" ? "an" : "a"} ${name} connection. Replace its key, or disconnect it first.`;
  if (code === "22023") {
    if (msg.includes("mixed_selection")) return "Retry products, or the pages of one search, at a time.";
    if (msg.includes("too_many")) return "Choose up to 25 products or 20 pages at a time.";
    if (action === "search_save" || action === "search_schedule") return "Please check the name, the search settings and the schedule.";
    if (action === "sync_track" || action === "sync_pipeline") return "Some of those products are no longer in your catalog. Refresh the page and try again.";
    if (action === "set_refresh" || action === "set_alerts" || action === "set_cap") return "Please check what you chose and try again.";
    if (action === "sync_hydrate") return "Some of those products are no longer in your catalog, or the list is too long. Refresh the page and try again.";
    if (action === "sync_select") return "That product is no longer in your catalog. Refresh the page and try again.";
    if (msg.includes("provider not available")) return "That provider isn’t available yet.";
    if (msg.includes("wrong_key_type")) return provider !== "anthropic" ? `That looks like an Anthropic key. Paste your ${name} API key here.` : "That isn’t a regular Anthropic API key. Use one from the Anthropic Console (not an admin key or sign-in token).";
    if (action.startsWith("sync_")) return "Please check the search settings and try again.";
    if (msg.includes("invalid secret format")) return "That doesn’t look like a valid API key. Paste the whole key, with no spaces.";
    return "Please check what you entered.";
  }
  if (code === "53400") return `Today’s ${name} points limit for this workspace has been reached. It resets at 00:00 UTC.`;
  if (code === "55000") {
    if (msg.includes("details_required")) return "Load the product’s details first, then send it to the pipeline.";
    if (msg.includes("product_unavailable")) return `${name} no longer offers this product, so it can’t be sent to the pipeline.`;
    if (msg.includes("connection_not_active")) return `Your ${name} connection isn’t active. Check it in Settings → Integrations first.`;
    if (msg.includes("sync_busy") && action === "failed_retry") return "Something is already being fetched. Wait for it to finish, or stop it first.";
    if (msg.includes("sync_busy")) return action === "sync_hydrate" ? "Product details are already being loaded. Wait for that to finish, or stop it first." : "A sync is already running. Wait for it to finish, or stop it first.";
    if (msg.includes("nothing_to_retry")) return "There are no failed pages or products to retry.";
    if (msg.includes("no_secret")) return "No key is stored for this connection. Replace the key to continue.";
    if (action === "sync_cancel") return "This run has already finished.";
    return action === "disconnect" ? "This connection was already removed." : "This connection can’t be changed right now.";
  }
  if (code === "54000") {
    if (msg.includes("search_limit")) return "You can keep up to 5 saved searches. Delete one first.";
    if (msg.includes("pipeline_full")) return "The pipeline holds up to 200 products. Remove some before adding more.";
    if (msg.includes("selection_full")) return "Your shortlist is full (200 products). Remove some before adding more.";
    if (msg.includes("tracking_full")) return "You can track up to 200 products. Stop tracking some before adding more.";
    if (msg.includes("too_soon")) return "Please wait a few seconds before trying again.";
    return "Please wait a few seconds before checking again.";
  }
  return "Something went wrong on our side. Please try again in a moment.";
}

function aiError(code: string, msg: string, action: "ai_write" | "ai_use" | "ai_limit"): string {
  if (code === "28000") return "Your session expired. Please sign in again.";
  if (code === "42501") return action === "ai_limit" ? "Only workspace admins can do that." : "You need to be a member of this workspace (not a viewer) to do that.";
  if (msg.includes("ai_not_connected")) return "Your Anthropic key isn’t connected and verified. Check it in Settings → Integrations.";
  if (msg.includes("product_unavailable")) return "This product can’t be written about: it left the pipeline, or the supplier no longer offers it.";
  if (msg.includes("ai_month_limit")) return "This month’s Claude limit leaves no room for another request. See Usage.";
  if (msg.includes("ai_hour_cap")) return "You have reached 20 requests in an hour. Try again later.";
  if (msg.includes("draft_changed")) return "This draft was replaced in the meantime. Read the new one first.";
  if (msg.includes("draft_flagged")) return "A draft with warnings can’t be used in exports.";
  if (msg.includes("draft_stale")) return "The product details changed since this was written. Write it again first.";
  if (action === "ai_limit" && code === "22023") return "Enter an amount from $0 to $100.";
  return "Something went wrong on our side. Please try again in a moment.";
}

/** What the card tells the person for each state (and which actions make sense). Kept as data so it is easy to test and to change. */
export interface StatusGuide { headline?: string; body: string; actions: ("recheck" | "replace" | "disconnect")[] }

export function statusGuide(status: string, code: string | null | undefined, provider: Provider = DEFAULT_SUPPLIER.key): StatusGuide {
  if (provider === "anthropic") return aiStatusGuide(status, code);
  const name = providerName(provider);
  switch (status) {
    case "pending":
    case "verifying":
      return { body: `Checking your key with ${name}. This usually takes a few seconds.`, actions: ["disconnect"] };
    case "active":
      return { body: "", actions: ["replace", "disconnect"] };
    case "invalid_credentials":
      return { headline: `${name} rejected this key`, body: `Check that the whole key was copied and that it is still enabled in your ${name} account, then replace it.`, actions: ["replace", "disconnect"] };
    case "suspended":
      return { headline: `${name} has suspended API access`, body: `${name} reports this account’s API access is disabled. Re-enable it in your ${name} account, then check again.`, actions: ["recheck", "replace", "disconnect"] };
    case "waiting_capacity":
      return { headline: `Waiting for ${name} to allow access`, body: `${name} limits how many accounts can call its API from one address. We’ll retry automatically; you can also check again.`, actions: ["recheck", "disconnect"] };
    case "rate_limited":
      return { headline: `Paused by ${name}’s rate limit`, body: `${name} asked us to slow down. We’ll resume automatically.`, actions: ["recheck", "disconnect"] };
    case "token_expired":
      return { headline: "Access needs to be renewed", body: `Your ${name} access expired. Check again to renew it; if that fails, replace the key.`, actions: ["recheck", "replace", "disconnect"] };
    case "error":
      if (code === "connection_conflict") return { headline: `This ${name} account can’t be connected here`, body: `Use a different ${name} account’s key, or disconnect this connection.`, actions: ["replace", "disconnect"] };
      return { headline: "Something went wrong", body: "We couldn’t finish checking this connection. Check again, or replace the key.", actions: ["recheck", "replace", "disconnect"] };
    default:
      return { body: "", actions: [] };
  }
}

/** The same for an Anthropic key. There is no scheduled recheck, so "Check again" is offered whenever it can help. */
function aiStatusGuide(status: string, code: string | null | undefined): StatusGuide {
  const all: StatusGuide["actions"] = ["recheck", "replace", "disconnect"];
  switch (status) {
    case "pending":
    case "verifying":
      return { body: "Checking your key with Anthropic. The check is free and usually takes a few seconds.", actions: ["disconnect"] };
    case "active":
      return { body: "Anthropic accepted this key when it was last checked. The check is free, so it doesn’t show whether your account has credit.", actions: all };
    case "invalid_credentials":
      if (code === "permission_denied") return { headline: "Anthropic didn’t allow this key", body: "Check the key’s permissions in the Anthropic Console, then check again or replace it.", actions: all };
      return { headline: "Anthropic rejected this key", body: "Check that the whole key was copied and still exists in the Anthropic Console, then replace it.", actions: ["replace", "disconnect"] };
    case "error":
      if (code === "billing") return { headline: "Anthropic reports a billing problem", body: "Fix billing in the Anthropic Console, then check again.", actions: all };
      if (code === "anthropic_unavailable") return { headline: "Anthropic couldn’t be reached", body: "We couldn’t check your key just now. It stays stored: check again in a few minutes.", actions: all };
      if (code === "not_configured") return { headline: "The sync engine can’t reach Anthropic", body: "This engine isn’t set up for Anthropic. Ask whoever runs it, then check again.", actions: all };
      return { headline: "Something went wrong", body: "We couldn’t finish checking this key. Check again, or replace it.", actions: all };
    default:
      return { body: "", actions: ["replace", "disconnect"] };
  }
}

/** A connected account whose access renewal has failed repeatedly: it still works, but not forever. */
export function renewalWarning(status: string, failures: number, expiresAt: string | null, now: number = Date.now(), provider: Provider = DEFAULT_SUPPLIER.key): string | null {
  if (status !== "active" || failures < 3) return null;
  const at = expiresAt ? Date.parse(expiresAt) : NaN;
  const until = !Number.isFinite(at) ? "" : at <= now ? " The current access has expired." : ` The current access works until ${new Date(at).toISOString().slice(0, 10)}.`;
  return `Renewing your ${providerName(provider)} access has failed ${failures} times in a row.${until} We keep trying; if this continues, replace the key.`;
}

/** States in which the page should keep refreshing itself (work is in flight or will resume by itself). */
export const LIVE_STATUSES = new Set(["pending", "verifying", "waiting_capacity", "rate_limited", "disconnecting"]);
