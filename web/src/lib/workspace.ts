import "server-only";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { supabaseConfigured } from "@/lib/supabase/env";

export type Role = "owner" | "admin" | "member" | "viewer";
export type Session =
  | { mode: "local" }
  | { mode: "demo" }
  | { mode: "cloud"; user: { id: string; email: string }; workspace: { id: string; name: string; onboarded: boolean }; role: Role };

/** Resolves who is using the app: local demo (no Supabase), cookie demo, or a signed-in workspace member. */
export async function getSession(opts: { requireOnboarded?: boolean } = {}): Promise<Session> {
  if (!supabaseConfigured()) return { mode: "local" };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    const demo = (await cookies()).get("arcatic-demo")?.value === "1";
    if (demo) return { mode: "demo" };
    redirect("/login");
  }
  const { data: memberships } = await supabase
    .from("workspace_members")
    .select("role, workspaces(id, name, onboarded)")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true });
  const rows = (memberships ?? []).flatMap((m) => {
    const ws = Array.isArray(m.workspaces) ? m.workspaces[0] : m.workspaces;
    return ws ? [{ role: m.role as Role, ws }] : [];
  });
  const preferred = (await cookies()).get("arcatic-ws")?.value;
  const pick = rows.find((r) => r.ws.id === preferred) ?? rows[0];
  if (!pick || (opts.requireOnboarded !== false && !pick.ws.onboarded)) redirect("/onboarding");
  return { mode: "cloud", user: { id: user.id, email: user.email ?? "" }, workspace: pick.ws, role: pick.role };
}
