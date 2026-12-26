import Link from "next/link";
import { redirect } from "next/navigation";
import { Wordmark } from "@/components/brand";
import { StockroomScene } from "@/components/art/scenes";
import { supabaseConfigured } from "@/lib/supabase/env";
import { safeNext } from "@/lib/safe-next";
import { AuthForm } from "./auth-form";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  if (!supabaseConfigured()) redirect("/app");
  const sp = await searchParams;
  const next = safeNext(sp.next);
  return (
    <main className="grid min-h-screen lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="flex flex-col px-4 py-8 sm:px-10">
        <Link href="/" className="self-start" aria-label="Back to home"><Wordmark /></Link>
        <div className="anim-rise mx-auto my-auto w-full max-w-[400px] py-12">
          <h1 className="font-display text-[32px] leading-[1.15]">Sign in to Arcatic</h1>
          <p className="mb-8 mt-2 text-[14px] leading-[22px] text-muted-foreground">Your shortlist, scoring profile and approved drafts are kept in your workspace.</p>
          {sp.error && (
            <p role="alert" className="mb-6 rounded-[10px] border border-[var(--destructive)]/25 bg-[var(--destructive)]/[0.06] p-3 text-[14px] leading-[22px]">
              That sign-in link did not work or has expired. Request a new one below.
            </p>
          )}
          <AuthForm next={next} />
          <div className="mt-8 border-t pt-6 text-[14px] text-muted-foreground">
            Just looking? <Link href="/demo" className="font-medium text-foreground underline-offset-4 transition-colors hover:text-primary hover:underline">Try the demo without an account</Link>
            <p className="mt-1 text-[13px]">Demo changes stay in this browser only</p>
          </div>
        </div>
      </div>
      <aside className="relative hidden flex-col justify-end overflow-hidden border-l bg-sidebar lg:flex">
        <div className="max-w-[440px] px-12 pt-16">
          <p className="text-[20px] leading-[30px] text-foreground">Every product on these shelves came through the same checks: hard filters first, then a score with its reasons written down.</p>
        </div>
        <div className="mt-auto px-12 pt-10">
          <StockroomScene title="A stockroom: steel shelving full of cardboard crates and a forklift" />
        </div>
      </aside>
    </main>
  );
}
