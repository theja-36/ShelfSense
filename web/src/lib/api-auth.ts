import "server-only";
import { createClient } from "@/lib/supabase/server";
import { supabaseConfigured } from "@/lib/supabase/env";

export interface Caller {
  /** false only when Supabase auth is configured and nobody is signed in */
  authenticated: boolean;
  /** stable key for rate limiting */
  key: string;
}

/**
 * Who is calling a paid API route?
 *  - Supabase not configured  → local dev; treated as authenticated (rate-limited by IP).
 *  - Configured + signed in   → authenticated (rate-limited per user).
 *  - Configured + anonymous   → NOT authenticated: routes must not spend money (model/CJ quota) for them.
 */
export async function getCaller(ip: string): Promise<Caller> {
  if (!supabaseConfigured()) return { authenticated: true, key: ip };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return user ? { authenticated: true, key: `u:${user.id}` } : { authenticated: false, key: ip };
}
