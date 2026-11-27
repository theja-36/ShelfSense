import { AnthropicProblemError, type AnthropicGateway, type AnthropicProblem } from "../anthropic/client.js";
import type { JobRef, QueueDb, WorkerStatus } from "../db.js";
import { registerSecret } from "../redact.js";
import type { Handler, Outcome } from "../runner.js";

/** Fixed sentences: nothing Anthropic says is ever stored. */
export const AI_MESSAGE: Record<AnthropicProblem, string> = {
  invalid_key: "Anthropic rejected this key.",
  forbidden: "Anthropic did not allow this key to be used.",
  billing: "Anthropic reports a billing problem on this account.",
  rate_limit: "Anthropic asked us to slow down.",
  unavailable: "Anthropic could not be reached.",
  unexpected: "Anthropic answered in a way we did not understand.",
  not_configured: "This sync engine is not set up to reach Anthropic.",
  too_large: "This product has too much text to send to Claude.",
};

/**
 * validate, for an Anthropic connection: one free call (list models) with the workspace's own key, then mark it active.
 * Nothing is generated and nothing is billed. The key is read under this job's lease and is never stored anywhere else.
 */
export function makeValidateAnthropic(deps: { db: QueueDb; anthropic: AnthropicGateway }): Handler {
  return async ({ job, signal }) => {
    const { db, anthropic } = deps;
    let key: string;
    try { key = await db.readAiKey(job); }
    catch (err) {
      if (!(err instanceof Error) || err.message !== "no_secret") throw err;
      return stop(db, job, "error", "no_secret", "No stored key was found. Enter your API key again.");
    }
    registerSecret(key);
    try { await anthropic.checkKey(key, signal); }
    catch (err) { return applyAnthropicFailure(db, job, err); }
    await db.markActive(job);
    return { kind: "complete" };
  };
}

async function stop(db: QueueDb, job: JobRef, status: WorkerStatus, code: string, message: string): Promise<Outcome> {
  await db.setStatus(job, status, code, message);
  return { kind: "fail", code, message, retryable: false };
}

export async function applyAnthropicFailure(db: QueueDb, job: JobRef, err: unknown): Promise<Outcome> {
  if (!(err instanceof AnthropicProblemError)) throw err;
  const message = AI_MESSAGE[err.problem];
  switch (err.problem) {
    case "invalid_key":
      return stop(db, job, "invalid_credentials", "invalid_credentials", message);
    case "forbidden":
      return stop(db, job, "invalid_credentials", "permission_denied", message);
    case "billing":
      return stop(db, job, "error", "billing", message);
    case "rate_limit":            // a wait does not use up an attempt (the database caps how often)
      return { kind: "fail", code: "rate_limit", message, retryable: true, retryInSeconds: err.retryAfterSec ?? 60, burnAttempt: false };
    case "unavailable":           // after the last attempt the database marks the connection "error" with this code
      return { kind: "fail", code: "anthropic_unavailable", message, retryable: true, burnAttempt: true };
    case "not_configured":
      return stop(db, job, "error", "not_configured", message);
    default:
      return stop(db, job, "error", "unexpected_response", message);
  }
}
