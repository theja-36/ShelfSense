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
import { SettingsSection } from "@/components/settings/section";

const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "M";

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
    toast.success("Invite link copied. Send it to them; it expires in 7 days");
    setEmail("");
    load();
  };
  const remove = async (uid: string, name: string) => {
    if (!confirm(`Remove ${name} from this workspace? They lose access right away. You can invite them again later.`)) return;
    const { error } = await supabaseBrowser().from("workspace_members").delete().eq("workspace_id", wsId).eq("user_id", uid);
    if (error) toast.error("Could not remove that member"); else { toast.success("Member removed"); load(); }
  };

  return (
    <SettingsSection id="team" title="Team" description="Owners and admins manage the team. Members can approve and generate copy; viewers can only look">
      <ul className="divide-y overflow-hidden rounded-[10px] border">
        {members.map((m) => (
          <li key={m.user_id} className="flex min-h-12 items-center justify-between gap-3 px-3 py-2 text-[14px]">
            <span className="flex min-w-0 items-center gap-3">
              <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-[var(--kraft)] text-[12px] font-medium text-[var(--kraft-ink)]">{initials(m.name)}</span>
              <span className="truncate">{m.name}</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-flex h-6 items-center rounded-[6px] bg-raised px-2 text-[12px] capitalize text-secondary-foreground">{m.role}</span>
              {isAdmin && m.role !== "owner" && <Button variant="ghost" size="icon-sm" aria-label={`Remove ${m.name}`} onClick={() => remove(m.user_id, m.name)}><Trash2 /></Button>}
            </span>
          </li>
        ))}
        {members.length === 0 && <li className="px-3 py-3 text-[13px] text-muted-foreground">Loading the team</li>}
      </ul>
      {isAdmin && (
        <>
          <form onSubmit={invite} className="mt-5 grid gap-2">
            <p className="text-[13px] text-muted-foreground">Invite someone by link</p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@company.com" aria-label="Invite email" />
              <Select value={role} items={[{ value: "admin", label: "Admin" }, { value: "member", label: "Member" }, { value: "viewer", label: "Viewer" }]} onValueChange={(v) => v && setRole(v as typeof role)}>
                <SelectTrigger className="sm:w-32" aria-label="Role"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="admin">Admin</SelectItem><SelectItem value="member">Member</SelectItem><SelectItem value="viewer">Viewer</SelectItem></SelectContent>
              </Select>
              <Button type="submit" variant="outline" disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <UserPlus />} Create link</Button>
            </div>
          </form>
          {invites.length > 0 && (
            <ul className="mt-4 divide-y rounded-[10px] border border-dashed text-[13px]">
              {invites.map((i) => (
                <li key={i.id} className="flex min-h-10 items-center justify-between gap-2 px-3 py-1.5">
                  <span className="min-w-0 truncate"><span className="text-muted-foreground">Pending</span> {i.email} <span className="text-muted-foreground">· {i.role}</span></span>
                  <Button variant="ghost" size="xs" onClick={() => navigator.clipboard.writeText(link(i.token)).then(() => toast.success("Link copied"))}><Copy /> Copy link</Button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </SettingsSection>
  );
}
