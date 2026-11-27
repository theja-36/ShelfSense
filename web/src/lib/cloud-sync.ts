"use client";

import { toast } from "sonner";
import { supabaseBrowser } from "@/lib/supabase/client";
import { mergeSettings, useStore } from "@/lib/store";
import { DEFAULT_SETTINGS } from "@/lib/scoring";
import type { Enrichment, Settings } from "@/lib/types";
import { catalogToProducts } from "@/lib/pipeline/map";
import { parseDrafts } from "@/lib/ai/copy";
import type { Role } from "@/lib/workspace";
import type { Json } from "@/lib/supabase/database.types";

const toJson = (v: unknown) => v as NonNullable<Json>;
const fromJson = <T,>(v: Json) => v as unknown as T;

/** The user's own CJ products that were sent to the pipeline. Read fresh each time, never kept in the browser's storage. */
async function fetchPipeline(workspaceId: string) {
  const { data, error } = await supabaseBrowser().rpc("pipeline_products", { p_workspace: workspaceId });
  if (error) throw new Error("CJ products could not be loaded");
  return catalogToProducts(data);
}
async function fetchDrafts(workspaceId: string) {
  const { data, error } = await supabaseBrowser().rpc("ai_copy_drafts", { p_workspace: workspaceId });
  if (error) throw new Error("Claude drafts could not be loaded");
  return parseDrafts(data);
}
export async function reloadDrafts(workspaceId: string) {
  useStore.setState({ aiDrafts: await fetchDrafts(workspaceId) });
}
export async function reloadPipeline(workspaceId: string) {
  const [cjProducts, aiDrafts] = await Promise.all([fetchPipeline(workspaceId), fetchDrafts(workspaceId)]);
  useStore.setState({ cjProducts, aiDrafts });
}

/** Replace local state with the workspace's rows. RLS guarantees we only ever receive our own workspace. */
export async function loadWorkspaceState(workspaceId: string) {
  const sb = supabaseBrowser();
  const [settings, approved, enrich, cjProducts, aiDrafts] = await Promise.all([
    sb.from("workspace_settings").select("settings").eq("workspace_id", workspaceId).maybeSingle(),
    sb.from("workspace_products").select("product_id").eq("workspace_id", workspaceId).eq("approved", true),
    sb.from("enrichments").select("product_id, data").eq("workspace_id", workspaceId),
    fetchPipeline(workspaceId),
    fetchDrafts(workspaceId),
  ]);
  const err = settings.error ?? approved.error ?? enrich.error;
  if (err) throw new Error(err.message);

  useStore.setState({
    settings: mergeSettings((settings.data?.settings ?? {}) as Partial<Settings>),
    approved: Object.fromEntries((approved.data ?? []).map((r) => [r.product_id as string, true as const])),
    enrichments: Object.fromEntries((enrich.data ?? []).map((r) => [r.product_id as string, fromJson<Enrichment>(r.data)])),
    cjProducts,
    aiDrafts,
    lastRun: null,
    hydrated: true,
  });
}

/** Mirror local changes to Postgres. Diff-based so existing store actions stay unchanged. Returns an unsubscribe. */
export function startSync(workspaceId: string, role: Role) {
  const sb = supabaseBrowser();
  const canWrite = role !== "viewer";
  let warned = false;
  const fail = (what: string, message: string) => {
    if (warned && !canWrite) return;
    warned = true;
    toast.error(canWrite ? `Could not save ${what}: ${message}` : "You have read-only access to this workspace.");
  };
  let timer: ReturnType<typeof setTimeout> | undefined;

  const unsub = useStore.subscribe((state, prev) => {
    if (!canWrite) {
      if (state.settings !== prev.settings || state.approved !== prev.approved || state.enrichments !== prev.enrichments) fail("changes", "");
      return;
    }
    if (state.settings !== prev.settings) {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const { data: u } = await sb.auth.getUser();
        const { error } = await sb.from("workspace_settings").update({ settings: toJson(useStore.getState().settings), updated_by: u.user?.id, updated_at: new Date().toISOString() }).eq("workspace_id", workspaceId);
        if (error) fail("settings", error.message);
      }, 600);
    }
    if (state.approved !== prev.approved) {
      const ids = new Set([...Object.keys(state.approved), ...Object.keys(prev.approved)]);
      for (const id of ids) {
        const now = !!state.approved[id];
        if (now === !!prev.approved[id]) continue;
        void sb.auth.getUser().then(({ data: u }) =>
          sb.from("workspace_products").upsert({ workspace_id: workspaceId, product_id: id, approved: now, approved_by: now ? u.user?.id : null, approved_at: now ? new Date().toISOString() : null }, { onConflict: "workspace_id,product_id" }).then(({ error }) => {
            if (error) {
              fail("approval", error.message);
              // roll the optimistic change back so the UI never claims something the database refused
              useStore.setState((s) => { const n = { ...s.approved }; if (now) delete n[id]; else n[id] = true; return { approved: n }; });
            }
          }),
        );
      }
    }
    if (state.enrichments !== prev.enrichments) {
      for (const [id, e] of Object.entries(state.enrichments)) {
        if (prev.enrichments[id] === e) continue;
        void sb.auth.getUser().then(({ data: u }) =>
          sb.from("enrichments").upsert({ workspace_id: workspaceId, product_id: id, data: toJson(e), source: e.source, model: e.model ?? null, created_by: u.user?.id }, { onConflict: "workspace_id,product_id" }).then(({ error }) => { if (error) fail("generated copy", error.message); }),
        );
      }
    }
  });
  return () => { clearTimeout(timer); unsub(); };
}

export const SETTINGS_DEFAULTS = DEFAULT_SETTINGS;
