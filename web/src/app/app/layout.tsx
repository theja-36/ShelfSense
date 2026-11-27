import { AppShell } from "@/components/app-shell";
import { WorkspaceProvider, type ClientSession } from "@/components/workspace-context";
import { getSession } from "@/lib/workspace";

export default async function Layout({ children }: { children: React.ReactNode }) {
  const s = await getSession();
  const session: ClientSession = s.mode === "cloud" ? { mode: "cloud", email: s.user.email, workspaceId: s.workspace.id, workspaceName: s.workspace.name, role: s.role } : { mode: s.mode };
  return (
    <WorkspaceProvider session={session}>
      <AppShell>{children}</AppShell>
    </WorkspaceProvider>
  );
}
