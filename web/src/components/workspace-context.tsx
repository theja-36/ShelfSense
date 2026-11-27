"use client";

import { createContext, useContext, useEffect } from "react";
import { createJSONStorage } from "zustand/middleware";
import { toast } from "sonner";
import { useStore } from "@/lib/store";
import { loadWorkspaceState, startSync } from "@/lib/cloud-sync";
import type { Role } from "@/lib/workspace";

export type ClientSession =
  | { mode: "local" }
  | { mode: "demo" }
  | { mode: "cloud"; email: string; workspaceId: string; workspaceName: string; role: Role };

const Ctx = createContext<ClientSession>({ mode: "local" });
export const useWorkspace = () => useContext(Ctx);

const noopStorage = createJSONStorage(() => ({ getItem: () => null, setItem: () => undefined, removeItem: () => undefined }));

/** Chooses where state lives: localStorage (local/demo) or the user's workspace in Postgres (cloud). */
export function WorkspaceProvider({ session, children }: { session: ClientSession; children: React.ReactNode }) {
  const mode = session.mode;
  const workspaceId = session.mode === "cloud" ? session.workspaceId : "";
  const role = session.mode === "cloud" ? session.role : "viewer";
  useEffect(() => {
    // No "run once" guard: React StrictMode mounts, cleans up and re-mounts effects in dev; each run must be self-contained.
    if (mode !== "cloud") {
      void useStore.persist.rehydrate();
      return;
    }
    // Cloud mode: never read or write localStorage, so one person's data cannot leak to the next user of this browser.
    useStore.persist.setOptions({ storage: noopStorage });
    let stop = () => {};
    let cancelled = false;
    loadWorkspaceState(workspaceId)
      .then(() => { if (!cancelled) stop = startSync(workspaceId, role); })
      .catch((e) => toast.error(`Could not load your workspace: ${e instanceof Error ? e.message : "unknown error"}`));
    return () => { cancelled = true; stop(); };
  }, [mode, workspaceId, role]);
  return <Ctx.Provider value={session}>{children}</Ctx.Provider>;
}
