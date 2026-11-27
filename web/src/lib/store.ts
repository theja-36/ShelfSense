"use client";

import { useMemo } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { CATALOG } from "./seed";
import { DEFAULT_SETTINGS, evaluate, mergeSettings } from "./scoring";
import { evaluateCj } from "./pipeline/evaluate";
import type { AiDraft } from "./ai/copy";
import type { AnyProduct, CjEvaluation, CjProduct, Enrichment, Evaluation, Product, ScoreKey, Settings, SourceId } from "./types";

export interface RunRecord {
  at: string;
  sources: SourceId[];
  discovered: number;
  rejected: number;
  shortlisted: number;
}

interface State {
  settings: Settings;
  approved: Record<string, true>;
  enrichments: Record<string, Enrichment>;
  /** the signed-in workspace's CJ products that were sent to the pipeline (cloud only, never persisted) */
  cjProducts: CjProduct[];
  /** Claude drafts by CJ product id (cloud only, never persisted: only the database decides what is approved) */
  aiDrafts: Record<string, AiDraft>;
  lastRun: RunRecord | null;
  hydrated: boolean;
  setSettings: (s: Partial<Settings>) => void;
  patchWeights: (w: Partial<Settings["weights"]>) => void;
  patchRules: (r: Partial<Settings["rules"]>) => void;
  patchProfit: (r: Partial<Settings["profit"]>) => void;
  resetSettings: () => void;
  toggleApproved: (id: string) => void;
  setEnrichment: (id: string, e: Enrichment) => void;
  setLastRun: (r: RunRecord) => void;
}

export { mergeSettings };

export const useStore = create<State>()(
  persist(
    (set) => ({
      settings: DEFAULT_SETTINGS,
      approved: {},
      enrichments: {},
      cjProducts: [],
      aiDrafts: {},
      lastRun: null,
      hydrated: false,
      setSettings: (s) => set((st) => ({ settings: { ...st.settings, ...s } })),
      patchWeights: (w) => set((st) => ({ settings: { ...st.settings, weights: { ...st.settings.weights, ...w } } })),
      patchRules: (r) => set((st) => ({ settings: { ...st.settings, rules: { ...st.settings.rules, ...r } } })),
      patchProfit: (r) => set((st) => ({ settings: { ...st.settings, profit: { ...st.settings.profit, ...r } } })),
      // "Reset to spec" is about the scoring spec: your own CJ shipping cost and multiplier stay.
      resetSettings: () => set((st) => ({ settings: { ...DEFAULT_SETTINGS, cj: st.settings.cj } })),
      toggleApproved: (id) =>
        set((st) => {
          const next = { ...st.approved };
          if (next[id]) delete next[id];
          else next[id] = true;
          return { approved: next };
        }),
      setEnrichment: (id, e) => set((st) => ({ enrichments: { ...st.enrichments, [id]: e } })),
      setLastRun: (r) => set({ lastRun: r }),
    }),
    {
      name: "arcatic-inventory:v1",
      storage: createJSONStorage(() => (typeof window === "undefined" ? ({ getItem: () => null, setItem: () => undefined, removeItem: () => undefined } as unknown as Storage) : window.localStorage)),
      skipHydration: true,
      partialize: (s) => ({ settings: s.settings, approved: s.approved, enrichments: s.enrichments, lastRun: s.lastRun }),
      onRehydrateStorage: () => () => useStore.setState({ hydrated: true }),
      // Merge persisted settings over defaults so new fields never come back undefined.
      merge: (persisted, current) => {
        // livePicks: free-form data older versions kept in the browser. Dropped, not trusted.
        const p = { ...((persisted ?? {}) as Partial<State> & { livePicks?: unknown }) };
        delete p.livePicks;
        delete p.cjProducts;
        delete p.aiDrafts;
        return {
          ...current,
          ...p,
          settings: mergeSettings(p.settings),
        };
      },
    },
  ),
);

export interface DemoRow {
  product: Product;
  eval: Evaluation;
  enriched: boolean;
  approved: boolean;
}
export interface CjRow {
  product: CjProduct;
  eval: CjEvaluation;
  enriched: boolean;
  approved: boolean;
}
export type Row = DemoRow | CjRow;

export const isCjRow = (r: Row): r is CjRow => r.product.provenance === "cj-live";

/** One score of a row, or null where it was not measured (CJ products only have Hook and Logistics). */
export function scoreOf(r: Row, key: ScoreKey): number | null {
  if (!isCjRow(r)) return r.eval.scores?.[key].score ?? null;
  return key === "hook" || key === "logistics" ? (r.eval.scores?.[key]?.score ?? null) : null;
}

/** Where the stock is, as short text. */
export const shipsFrom = (p: AnyProduct): string => (p.provenance === "demo" ? p.warehouse : Object.entries(p.stockByCountry).filter(([, n]) => (n ?? 0) > 0).map(([c]) => c).sort().join(", ") || "unknown");

/** All products with live scoring: the user's CJ products first, then the demo catalog. */
export function useRows(): Row[] {
  const settings = useStore((s) => s.settings);
  const cj = useStore((s) => s.cjProducts);
  const enrichments = useStore((s) => s.enrichments);
  const approved = useStore((s) => s.approved);
  return useMemo(
    () => [
      ...cj.map((product): Row => ({ product, eval: evaluateCj(product, settings), enriched: false, approved: !!approved[product.id] })),
      ...CATALOG.map((product): Row => {
        const hook = enrichments[product.id]?.hook?.score;
        return { product, eval: evaluate(product, settings, hook), enriched: !!enrichments[product.id], approved: !!approved[product.id] };
      }),
    ],
    [settings, cj, enrichments, approved],
  );
}
