import { AnthropicProblemError, surelyNotBilled, type AnthropicGateway, type CopyReply } from "../anthropic/client.js";
import { checkDraft } from "../copy/checks.js";
import { buildCopyRequest, readDraft } from "../copy/prompt.js";
import type { ClaimedJob, QueueDb } from "../db.js";
import { registerSecret } from "../redact.js";
import type { Handler, Outcome } from "../runner.js";
import { AI_MESSAGE } from "./validate-anthropic.js";

const stop = (code: string, message: string): Outcome => ({ kind: "fail", code, message, retryable: false });

/**
 * ai_copy: one listing draft for one product, billed to the workspace's own Anthropic key.
 *
 * Money rules: the database marks the request "sent" before anything leaves, and will not clear it for sending again.
 * It is taken back only when Anthropic's answer proves nothing was billed. Whatever ends without a known answer is
 * counted at the most it could have cost (the database does that when the job ends).
 */
export function makeWriteCopy(deps: { db: QueueDb; anthropic: AnthropicGateway }): Handler {
  return async ({ job, signal, log }) => {
    const { db, anthropic } = deps;
    let key: string;
    try { key = await db.readAiKey(job); }
    catch (err) {
      if (!(err instanceof Error) || err.message !== "no_secret") throw err;
      await db.aiCopyNotBilled(job, "no_secret");
      await db.setStatus(job, "error", "no_secret", "No stored key was found. Enter your API key again.");
      return stop("no_secret", "No stored key was found.");
    }
    registerSecret(key);

    const begin = await db.aiCopyBegin(job);
    if (begin.state === "already_sent") return stop("interrupted", "Writing was interrupted after the request was sent.");
    if (begin.state !== "go") {
      await db.aiCopyNotBilled(job, "product_unavailable");
      return stop("product_unavailable", "The product is no longer in the pipeline.");
    }

    let prepared: ReturnType<typeof buildCopyRequest>;
    try { prepared = buildCopyRequest(begin.facts); }
    catch {
      await db.aiCopyNotBilled(job, "product_unavailable");
      return stop("product_unavailable", "This product does not have enough details to write about.");
    }

    let reply: CopyReply;
    try { reply = await anthropic.writeCopy(key, prepared.request, signal); }
    catch (err) { return failed(db, job, err); }

    const cost = { inputTokens: reply.inputTokens, outputTokens: reply.outputTokens, model: reply.model };
    const nothing = async (code: string, message: string) => {
      await db.aiCopyFinish(job, { ...cost, outcome: code, content: null, flags: null });
      return stop(code, message);
    };
    if (reply.stop === "refusal") return nothing("refused", "Claude declined to write copy for this product.");
    if (reply.stop === "max_tokens") return nothing("truncated", "Claude's answer was cut off.");
    const draft = readDraft(reply.text);
    if (!draft) return nothing("unreadable", "Claude's answer was not a complete listing.");

    const flags = checkDraft(draft, prepared.facts);
    const kept = await db.aiCopyFinish(job, { ...cost, outcome: "ok", content: draft, flags });
    if (!kept) log.warn("lease lost before the draft could be saved");
    else log.info({ usageIn: reply.inputTokens, usageOut: reply.outputTokens, warnings: flags.length }, "copy written");   // a field named "…token…" would be redacted
    return { kind: "complete" };
  };
}

async function failed(db: QueueDb, job: ClaimedJob, err: unknown): Promise<Outcome> {
  if (!(err instanceof AnthropicProblemError)) throw err;          // cancelled or shutting down: the database settles it
  if (!surelyNotBilled(err)) return stop("no_answer", "Anthropic did not answer. The request is counted at the most it could have cost.");

  const message = AI_MESSAGE[err.problem];
  if (err.problem === "rate_limit" || err.problem === "unavailable") {
    // nothing was billed: wait and send again. The database stops this after 20 waits.
    await db.aiCopyUnsent(job);
    return { kind: "fail", code: err.problem === "rate_limit" ? "rate_limit" : "anthropic_unavailable", message, retryable: true, burnAttempt: false, retryInSeconds: err.retryAfterSec ?? 30 };
  }
  switch (err.problem) {
    case "invalid_key":
      await db.aiCopyNotBilled(job, "invalid_credentials");
      await db.setStatus(job, "invalid_credentials", "invalid_credentials", message);
      return stop("invalid_credentials", message);
    case "forbidden":
      await db.aiCopyNotBilled(job, "permission_denied");
      await db.setStatus(job, "invalid_credentials", "permission_denied", message);
      return stop("permission_denied", message);
    case "billing":
      await db.aiCopyNotBilled(job, "billing");
      await db.setStatus(job, "error", "billing", message);
      return stop("billing", message);
    case "too_large":
    case "not_configured":
      await db.aiCopyNotBilled(job, err.problem);
      return stop(err.problem, message);
    default:
      await db.aiCopyNotBilled(job, "request_rejected");
      return stop("request_rejected", "Anthropic did not accept the request.");
  }
}
