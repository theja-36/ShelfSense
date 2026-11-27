"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Copy, Loader2, Trash2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabaseBrowser } from "@/lib/supabase/client";
import { useWorkspace } from "@/components/workspace-context";
import { createInvite } from "./team-actions";

interface Member { user_id: string; role: string; name: string }
interface Invite { id: string; email: string; role: string; token: string; accepted_at: string | null; expires_at: string }

export function TeamSection() {
  const ws = useWorkspace();
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "member" | "viewer">("member");
  const [busy, setBusy] = useState(false);
  const wsId = ws.mode === "cloud" ? ws.workspaceId : "";
  const isAdmin = ws.mode === "cloud" && (ws.role === "owner" || ws.role === "admin");

  const [tick, setTick] = useState(0);
  const load = () => setTick((t) => t + 1);
  useEffect(() => {
    if (!wsId) return;
    let off = false;
    (async () => {
      const sb = supabaseBrowser();
      const [m, i] = await Promise.all([
        sb.from("workspace_members").select("user_id, role").eq("workspace_id", wsId).order("created_at"),
        isAdmin ? sb.from("workspace_invites").select("id, email, role, token, accepted_at, expires_at").eq("workspace_id", wsId).is("accepted_at", null).order("created_at", { ascending: false }) : Promise.resolve({ data: [] as Invite[] }),
      ]);
      const ids = (m.data ?? []).map((x) => x.user_id);
      const { data: profiles } = ids.length ? await sb.from("profiles").select("id, display_name").in("id", ids) : { data: [] };
      if (off) return;
      setMembers((m.data ?? []).map((x) => ({ ...x, name: profiles?.find((p) => p.id === x.user_id)?.display_name ?? "Member" })));
      setInvites((i.data ?? []) as Invite[]);
    })();
    return () => { off = true; };
  }, [wsId, isAdmin, tick]);

  if (ws.mode !== "cloud") return null;
  const link = (t: string) => `${window.location.origin}/invite/${t}`;

  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await createInvite({ workspaceId: wsId, email, role });
    setBusy(false);
    if (r.error || !r.token) return toast.error(r.error ?? "Could not create invite");
    await navigator.clipboard.writeText(link(r.token)).catch(() => undefined);
    toast.success("Invite link copied — send it to them. It expires in 7 days.");
    setEmail("");
    load();
  };
  const remove = async (uid: string) => {
    const { error } = await supabaseBrowser().from("workspace_members").delete().eq("workspace_id", wsId).eq("user_id", uid);
    if (error) toast.error("Could not remove that member"); else { toast.success("Member removed"); load(); }
  };

  return (
    <section className="surface p-5">
      <h2 className="mb-1 text-sm font-semibold">Team</h2>
      <p className="mb-4 text-xs text-muted-foreground">Owners and admins manage the team. Members can approve and generate; viewers are read-only.</p>
      <ul className="divide-y rounded-lg border">
        {members.map((m) => (
          <li key={m.user_id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
            <span className="min-w-0 truncate">{m.name}</span>
            <span className="flex items-center gap-2"><span className="rounded-full bg-muted px-2 py-0.5 text-xs capitalize">{m.role}</span>
              {isAdmin && m.role !== "owner" && <Button variant="ghost" size="icon-xs" aria-label={`Remove ${m.name}`} onClick={() => remove(m.user_id)}><Trash2 /></Button>}</span>
          </li>
        ))}
      </ul>
      {isAdmin && (
        <>
          <form onSubmit={invite} className="mt-4 flex flex-col gap-2 sm:flex-row">
            <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@company.com" className="h-9" aria-label="Invite email" />
            <Select value={role} items={[{ value: "admin", label: "Admin" }, { value: "member", label: "Member" }, { value: "viewer", label: "Viewer" }]} onValueChange={(v) => v && setRole(v as typeof role)}>
              <SelectTrigger className="h-9 sm:w-32" aria-label="Role"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="admin">Admin</SelectItem><SelectItem value="member">Member</SelectItem><SelectItem value="viewer">Viewer</SelectItem></SelectContent>
            </Select>
            <Button type="submit" disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <UserPlus />} Create invite link</Button>
          </form>
          {invites.length > 0 && (
            <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
              {invites.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-2"><span className="truncate">Pending: {i.email} ({i.role})</span>
                  <Button variant="ghost" size="xs" onClick={() => navigator.clipboard.writeText(link(i.token)).then(() => toast.success("Link copied"))}><Copy /> Copy link</Button></li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
