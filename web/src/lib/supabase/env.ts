// Public (browser-safe) Supabase settings. The publishable/anon key is designed to be public;
// every table is protected by row-level security, never by hiding this key.
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
export const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

/** When false the app runs exactly as in Phase 1: no auth, localStorage demo. */
export const supabaseConfigured = () => !!SUPABASE_URL && !!SUPABASE_KEY;
