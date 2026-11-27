import Link from "next/link";
import { redirect } from "next/navigation";
import { Wordmark } from "@/components/brand";
import { supabaseConfigured } from "@/lib/supabase/env";
import { safeNext } from "@/lib/safe-next";
import { AuthForm } from "./auth-form";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  if (!supabaseConfigured()) redirect("/app");
  const sp = await searchParams;
  const next = safeNext(sp.next);
  return (
    <main className="relative grid min-h-screen place-items-center overflow-hidden px-5 py-12">
      <div className="bg-grid pointer-events-none absolute inset-0" />
      <div className="aurora-blob pointer-events-none absolute left-1/2 top-[-140px] h-[380px] w-[640px] -translate-x-1/2 rounded-full bg-aurora opacity-20 blur-3xl" />
      <div className="surface glass relative z-10 w-full max-w-[420px] p-7">
        <Link href="/" className="mb-6 inline-block" aria-label="Back to home"><Wordmark /></Link>
        <h1 className="font-display text-3xl">Welcome back</h1>
        <p className="mb-6 mt-1 text-sm text-muted-foreground">Sign in to keep your shortlist, scoring profile and generated copy.</p>
        {sp.error && <p role="alert" className="mb-4 rounded-lg border border-[var(--score-low)]/30 bg-[var(--score-low)]/8 p-3 text-sm">That sign-in link didn’t work or has expired. Request a new one below.</p>}
        <AuthForm next={next} />
        <div className="mt-6 border-t pt-5 text-center text-sm text-muted-foreground">
          Just looking? <Link href="/demo" className="font-medium text-primary hover:underline">Try the demo without an account</Link>
          <p className="mt-1 text-xs">Demo changes stay in this browser only.</p>
        </div>
      </div>
    </main>
  );
}
