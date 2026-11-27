import type { CjClient } from "../cj/client.js";
import { TokenManager } from "../cj/token-manager.js";
import type { QueueDb } from "../db.js";
import type { Handler } from "../runner.js";
import { applyCjFailure, bindSecrets, fingerprint } from "./common.js";

/**
 * validate: proves the stored API key works end to end, then records everything we learn.
 *   1. getAccessToken with the user's key (free)            -> tokens + openId go to Vault only
 *   2. getCategory with the token (free)                    -> proves the token works; pointsInfo mirrored
 *   3. account fingerprint (HMAC of openId)                 -> one CJ account can back only one workspace
 *   4. mark active with expiries
 * Every database write is fenced by this job's lease; a superseded or reaped validation can change nothing.
 */
export function makeValidate(deps: { db: QueueDb; cj: CjClient; tokens: TokenManager; pepper: string }): Handler {
  return async ({ job, signal, log }) => {
    const { db, cj, tokens, pepper } = deps;
    try {
      const secrets = bindSecrets(db, job);
      const auth = await tokens.issue(job.connectionId, secrets, signal);
      if (auth.points) await db.recordPoints(job, auth.points);
      const probe = await cj.getCategory(job.connectionId, auth.accessToken, signal);
      if (probe.points) await db.recordPoints(job, probe.points);
      if (auth.openId) {
        const ok = await db.setFingerprint(job, fingerprint(auth.openId, pepper));
        if (!ok) {
          log.warn("account already connected elsewhere");
          return { kind: "fail", code: "connection_conflict", message: "This CJ account cannot be connected to this workspace.", retryable: false };
        }
      } else log.warn("CJ did not return an account id; account uniqueness cannot be enforced for this connection");
      await db.markActive(job, auth.accessExpiresAt, auth.refreshExpiresAt);
      return { kind: "complete" };
    } catch (err) {
      return applyCjFailure(db, job, err);
    }
  };
}
