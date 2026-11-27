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
    <main className="relative grid min-h-screen place-items-center overflow-hidden px-5 py-12">
      <div className="bg-grid pointer-events-none absolute inset-0" />
      <div className="surface glass relative z-10 w-full max-w-[520px] p-7">
        <div className="mb-6"><Wordmark /></div>
        <OnboardingForm defaultName={defaultName} />
      </div>
    </main>
  );
}
