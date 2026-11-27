import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { ledgerCsv, type LedgerRow } from "@/lib/budget/budget";

const BATCH = 1000;          // the Data API returns at most this many rows per request
const MAX_ROWS = 50_000;     // newest first: if there is ever more, the oldest are left out

/** The signed-in member's own ledger as CSV. Runs under their JWT; row-level security limits it to their workspaces. */
export async function GET() {
  const session = await getSession();
  const text = (body: string, status: number) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  if (session.mode !== "cloud") return text("Sign in to download usage.", 401);
  if (!rateLimit(`ledger:${session.user.id}`, 10, 60_000).ok) return text("Too many downloads. Please wait a minute.", 429);

  const supabase = await createClient();
  const rows: LedgerRow[] = [];
  let before: number | null = null;
  while (rows.length < MAX_ROWS) {
    let q = supabase.from("budget_ledger").select("id, created_at, period_key, kind, delta, job_id, reservation_id, meta")
      .eq("workspace_id", session.workspace.id).order("id", { ascending: false }).limit(BATCH);
    if (before !== null) q = q.lt("id", before);
    const { data, error } = await q;
    if (error) return text("We couldn’t read your usage. Please try again.", 502);
    if (!data.length) break;                       // a short batch is not the end: the server's row cap may be lower than BATCH
    rows.push(...(data as LedgerRow[]));
    before = data[data.length - 1]!.id;
  }

  const ids = [...new Set(rows.flatMap((r) => (r.job_id ? [r.job_id] : [])))];
  const kinds = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase.from("sync_jobs").select("id, kind").in("id", ids.slice(i, i + 100));
    if (error) return text("We couldn’t read your usage. Please try again.", 502);
    for (const j of data) kinds.set(j.id, j.kind);
  }

  return new Response(ledgerCsv(rows.slice(0, MAX_ROWS), kinds), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="cj-points-ledger-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
