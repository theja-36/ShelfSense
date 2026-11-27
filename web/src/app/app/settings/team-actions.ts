"use server";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

const Invite = z.object({ workspaceId: z.uuid(), email: z.email().max(254), role: z.enum(["admin", "member", "viewer"]) });

/** Creates an invite link. (Emailing it arrives with Resend in Phase 5; for now the admin shares the link.) */
export async function createInvite(input: unknown): Promise<{ error?: string; token?: string }> {
  const parsed = Invite.safeParse(input);
  if (!parsed.success) return { error: "Enter a valid email address." };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Please sign in again." };
  const { data, error } = await supabase
    .from("workspace_invites")
    .insert({ workspace_id: parsed.data.workspaceId, email: parsed.data.email.toLowerCase(), role: parsed.data.role, invited_by: user.id })
    .select("token")
    .single();
  // RLS only lets admins/owners insert, so a refusal here means "not allowed".
  if (error) return { error: "You need to be an admin of this workspace to invite people." };
  return { token: data.token };
}
