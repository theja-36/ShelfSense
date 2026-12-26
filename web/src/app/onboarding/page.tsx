import { redirect } from "next/navigation";
import { Wordmark } from "@/components/brand";
import { createClient } from "@/lib/supabase/server";
import { supabaseConfigured } from "@/lib/supabase/env";
import { OnboardingForm } from "./onboarding-form";

export const metadata = { title: "Set up your workspace" };

export default async function OnboardingPage() {
  if (!supabaseConfigured()) redirect("/app");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/onboarding");
  const { data: done } = await supabase.from("workspace_members").select("workspaces!inner(onboarded)").eq("user_id", user.id).eq("workspaces.onboarded", true).limit(1);
  if (done?.length) redirect("/app");
  const defaultName = `${(user.email ?? "My").split("@")[0]}'s store`;
  return (
    <main className="flex min-h-screen flex-col">
      <div className="px-4 pt-8 sm:px-10"><Wordmark /></div>
      <OnboardingForm defaultName={defaultName} />
    </main>
  );
}
