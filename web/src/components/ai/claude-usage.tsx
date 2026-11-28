import Link from "next/link";
import { LimitForm } from "@/components/ai/limit-form";
import { countedMicro, dollars, isOpen, parseUsage, requestText, spendLevel, type AiRequestRow } from "@/lib/ai/copy";
import { productIdFor } from "@/lib/suppliers/registry";
import { createClient } from "@/lib/supabase/server";

const SHOWN = 20;
const when = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/** The Usage page's Claude part: this month's estimate against the limit, and what each request cost. */
export async function ClaudeUsage({ workspaceId, canManage }: { workspaceId: string; canManage: boolean }) {
  const supabase = await createClient();
  const [usageRes, requestsRes] = await Promise.all([
    supabase.rpc("ai_usage", { p_workspace: workspaceId }),
    supabase.from("ai_requests").select("id, provider, supplier_product_id, status, outcome, charged_micro, reserved_micro, input_tokens, output_tokens, created_at").eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(SHOWN),
  ]);
  const u = parseUsage(usageRes.data);
  const heading = <h2 id="claude-usage-h" className="text-base font-semibold">Claude <span className="text-xs font-normal text-muted-foreground">(your own Anthropic key)</span></h2>;
  if (usageRes.error || requestsRes.error || !u) {
    return <section id="claude" className="surface p-5" aria-labelledby="claude-usage-h">{heading}<p role="alert" className="mt-2 text-sm text-[var(--score-low)]">We couldn’t load Claude usage. Please refresh.</p></section>;
  }
  const rows = (requestsRes.data ?? []) as AiRequestRow[];
  const titles = rows.length
    ? await supabase.from("catalog_products").select("provider, supplier_product_id, title").eq("workspace_id", workspaceId).in("supplier_product_id", [...new Set(rows.map((r) => r.supplier_product_id))])
    : null;
  const title = new Map((titles?.data ?? []).map((t) => [productIdFor(t.provider, t.supplier_product_id), t.title]));
  const { pct, level } = spendLevel(u);
  const resets = u.resetsAt.slice(0, 10);

  return (
    <section id="claude" className="surface overflow-hidden" aria-labelledby="claude-usage-h">
      <div className="p-5">
        {heading}
        {u.connection === null && rows.length === 0 ? (
          <p className="mt-2 text-sm">No Anthropic key is connected. <Link href="/app/settings/integrations" className="font-medium text-primary hover:underline">Go to Integrations</Link></p>
        ) : (
          <>
            <p className="tabular mt-2 text-2xl font-semibold">{dollars(u.usedMicro + u.heldMicro)} <span className="text-sm font-normal text-muted-foreground">of {dollars(u.limitCents * 10_000)} this month</span></p>
            <div className="mt-3 h-2 max-w-md overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Share of this month’s Claude limit in use">
              <div className={`h-full rounded-full ${level === "ok" ? "bg-primary" : level === "near" ? "bg-[var(--score-mid)]" : "bg-[var(--score-low)]"}`} style={{ width: `${pct}%` }} />
            </div>
            {level === "near" && <p className="mt-2 text-sm text-[var(--score-mid)]">{pct} % of the limit is used.</p>}
            {level === "stopped" && <p role="alert" className="mt-2 text-sm text-[var(--score-low)]">Writing has stopped: another request could pass the limit.</p>}
            <p className="mt-2 text-xs text-muted-foreground">
              {u.heldMicro > 0 ? `${dollars(u.heldMicro)} of this is held for requests in progress. ` : ""}
              {u.hourUsed} of {u.hourCap} requests used in the last hour. The month ends before {resets}, 00:00 UTC.
            </p>
          </>
        )}
        <div className="mt-4">
          {canManage ? <LimitForm key={u.limitCents} limitCents={u.limitCents} /> : <p className="text-sm">Monthly limit: {dollars(u.limitCents * 10_000)}. <span className="text-muted-foreground">Admins and owners can change it.</span></p>}
        </div>
        <p className="mt-2 max-w-2xl text-xs leading-relaxed text-muted-foreground">
          These are Arcatic’s estimates from the tokens Anthropic reports, at list prices. Your bill is whatever the Anthropic Console says. Each request holds up to {dollars(u.reserveMicro)} until its cost is known, so writing stops a little before the limit is reached.
        </p>
      </div>
      {rows.length > 0 && (
        <div className="max-h-80 overflow-auto border-t">
          <table className="w-full text-sm">
            <caption className="sr-only">Latest Claude requests, newest first</caption>
            <thead className="text-left text-xs text-muted-foreground"><tr><th scope="col" className="px-5 py-2 font-medium">Time</th><th scope="col" className="px-3 py-2 font-medium">Product</th><th scope="col" className="px-3 py-2 font-medium">Result</th><th scope="col" className="px-3 py-2 text-right font-medium">Tokens in / out</th><th scope="col" className="px-5 py-2 text-right font-medium">Cost</th></tr></thead>
            <tbody className="divide-y">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="tabular whitespace-nowrap px-5 py-2 text-muted-foreground">{when(r.created_at)}</td>
                  <td className="min-w-40 px-3 py-2"><Link href={`/app/products/${encodeURIComponent(productIdFor(r.provider, r.supplier_product_id))}`} className="text-primary hover:underline">{title.get(productIdFor(r.provider, r.supplier_product_id)) ?? r.supplier_product_id}</Link></td>
                  <td className="min-w-48 px-3 py-2 text-muted-foreground">{requestText(r)}</td>
                  <td className="tabular whitespace-nowrap px-3 py-2 text-right text-muted-foreground">{r.input_tokens === null ? "—" : `${r.input_tokens} / ${r.output_tokens}`}</td>
                  <td className="tabular whitespace-nowrap px-5 py-2 text-right">{r.status === "unknown" || isOpen(r.status) ? "up to " : ""}{dollars(countedMicro(r))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
