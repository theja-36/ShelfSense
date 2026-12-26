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
  const heading = <h2 id="claude-usage-h" className="flex flex-wrap items-baseline gap-x-2 text-[16px] font-medium">Claude <span className="text-[13px] font-normal text-muted-foreground">Your own Anthropic key</span></h2>;
  if (usageRes.error || requestsRes.error || !u) {
    return <section id="claude" className="surface p-5" aria-labelledby="claude-usage-h">{heading}<p role="alert" className="mt-2 text-[14px] text-[var(--score-low)]">We couldn’t load Claude usage. Refresh the page</p></section>;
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
      <div className="p-6">
        {heading}
        {u.connection === null && rows.length === 0 ? (
          <p className="mt-3 text-[14px]">No Anthropic key is connected. <Link href="/app/settings/integrations" className="font-medium underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground">Open Integrations</Link></p>
        ) : (
          <>
            <p className="mt-3 flex flex-wrap items-baseline gap-x-2"><span className="tabular font-mono text-[28px] leading-none">{dollars(u.usedMicro + u.heldMicro)}</span><span className="text-[14px] text-muted-foreground">of {dollars(u.limitCents * 10_000)} this month</span></p>
            <div className="mt-4 h-2 max-w-md overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Share of this month’s Claude limit in use">
              <div className={`h-full rounded-full transition-[width] duration-500 ease-stock ${level === "ok" ? "bg-[var(--kraft)]" : level === "near" ? "bg-[var(--score-mid)]" : "bg-primary"}`} style={{ width: `${pct}%` }} />
            </div>
            {level === "near" && <p className="mt-2 text-[14px] text-[var(--score-mid)]">{pct} % of the limit is used</p>}
            {level === "stopped" && <p role="alert" className="mt-2 text-[14px] text-primary">Writing has stopped: another request could pass the limit</p>}
            <p className="mt-3 text-[13px] leading-5 text-muted-foreground">
              {u.heldMicro > 0 ? `${dollars(u.heldMicro)} of this is held for requests in progress. ` : ""}
              {u.hourUsed} of {u.hourCap} requests used in the last hour. The month ends before {resets}, 00:00 UTC.
            </p>
          </>
        )}
        <div className="mt-6 border-t pt-5">
          {canManage ? <LimitForm key={u.limitCents} limitCents={u.limitCents} /> : <p className="text-[14px]">Monthly limit: <span className="font-mono">{dollars(u.limitCents * 10_000)}</span>. <span className="text-muted-foreground">Admins and owners can change it</span></p>}
        </div>
        <p className="mt-3 max-w-2xl text-[13px] leading-5 text-muted-foreground">
          These are Arcatic’s estimates from the tokens Anthropic reports, at list prices. Your bill is whatever the Anthropic Console says. Each request holds up to {dollars(u.reserveMicro)} until its cost is known, so writing stops a little before the limit is reached.
        </p>
      </div>
      {rows.length > 0 && (
        <div className="max-h-80 overflow-auto border-t">
          <table className="w-full text-[14px]">
            <caption className="sr-only">Latest Claude requests, newest first</caption>
            <thead className="sticky top-0 border-b bg-card text-left"><tr><th scope="col" className="py-2.5 pl-6 pr-3 text-[12px] font-normal text-muted-foreground">Time</th><th scope="col" className="px-3 py-2.5 text-[12px] font-normal text-muted-foreground">Product</th><th scope="col" className="px-3 py-2.5 text-[12px] font-normal text-muted-foreground">Result</th><th scope="col" className="px-3 py-2.5 text-right text-[12px] font-normal text-muted-foreground">Tokens in / out</th><th scope="col" className="py-2.5 pl-3 pr-6 text-right text-[12px] font-normal text-muted-foreground">Cost</th></tr></thead>
            <tbody className="divide-y">
              {rows.map((r) => (
                <tr key={r.id} className="transition-colors hover:bg-raised/40">
                  <td className="tabular whitespace-nowrap py-2.5 pl-6 pr-3 font-mono text-[12px] text-muted-foreground">{when(r.created_at)}</td>
                  <td className="min-w-40 px-3 py-2.5"><Link href={`/app/products/${encodeURIComponent(productIdFor(r.provider, r.supplier_product_id))}`} className="underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground">{title.get(productIdFor(r.provider, r.supplier_product_id)) ?? r.supplier_product_id}</Link></td>
                  <td className="min-w-48 px-3 py-2.5 text-[13px] text-muted-foreground">{requestText(r)}</td>
                  <td className="tabular whitespace-nowrap px-3 py-2.5 text-right font-mono text-[13px] text-muted-foreground">{r.input_tokens === null ? "—" : `${r.input_tokens} / ${r.output_tokens}`}</td>
                  <td className="tabular whitespace-nowrap py-2.5 pl-3 pr-6 text-right font-mono text-[13px]">{r.status === "unknown" || isOpen(r.status) ? "up to " : ""}{dollars(countedMicro(r))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
