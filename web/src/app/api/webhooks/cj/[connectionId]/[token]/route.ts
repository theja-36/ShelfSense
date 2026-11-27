import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { SUPABASE_KEY, SUPABASE_URL, supabaseConfigured } from "@/lib/supabase/env";
import { receiveCjWebhook } from "@/lib/webhooks/receive";

// Public by design (CJ has no session). It holds no secret: an anonymous client may call exactly one function, inbox_insert_webhook.
export async function POST(request: Request, { params }: { params: Promise<{ connectionId: string; token: string }> }) {
  return receiveCjWebhook(request, await params, async (m) => {
    if (!supabaseConfigured()) return;
    const anon = createClient<Database>(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    await anon.rpc("inbox_insert_webhook", { p_connection: m.connectionId, p_path_token: m.pathToken, p_sign: m.sign, p_body: m.body })
      .abortSignal(AbortSignal.timeout(2000));
  });
}
