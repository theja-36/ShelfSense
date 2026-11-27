"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { safeNext } from "@/lib/safe-next";

export interface AuthState { error?: string; message?: string }

const Creds = z.object({ email: z.email().max(254), password: z.string().min(10, "Use at least 10 characters.").max(128) });
const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

export async function signIn(_: AuthState, form: FormData): Promise<AuthState> {
  const parsed = Creds.safeParse({ email: String(form.get("email") ?? "").trim().toLowerCase(), password: form.get("password") });
  // Same message for wrong password and unknown email: never reveal which accounts exist.
  if (!parsed.success) return { error: "Invalid email or password." };
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return { error: "Invalid email or password." };
  redirect(safeNext(form.get("next")));
}

export async function signUp(_: AuthState, form: FormData): Promise<AuthState> {
  const parsed = Creds.safeParse({ email: String(form.get("email") ?? "").trim().toLowerCase(), password: form.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check your email and password." };
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({ ...parsed.data, options: { emailRedirectTo: `${SITE}/auth/callback` } });
  if (error) return { error: error.message.includes("password") ? error.message : "We couldn't create that account. Try signing in instead." };
  if (data.session) redirect(safeNext(form.get("next"), "/onboarding"));
  return { message: "Check your inbox to confirm your email, then sign in." };
}

export async function magicLink(_: AuthState, form: FormData): Promise<AuthState> {
  const email = z.email().max(254).safeParse(String(form.get("email") ?? "").trim().toLowerCase());
  if (!email.success) return { error: "Enter a valid email address." };
  const supabase = await createClient();
  const next = safeNext(form.get("next"));
  await supabase.auth.signInWithOtp({ email: email.data, options: { emailRedirectTo: `${SITE}/auth/callback?next=${encodeURIComponent(next)}` } });
  // Identical response whether or not the address has an account.
  return { message: "If that address is valid, a sign-in link is on its way." };
}
