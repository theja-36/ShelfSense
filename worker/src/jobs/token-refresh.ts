import type { CjClient } from "../cj/client.js";
import { TokenManager } from "../cj/token-manager.js";
import type { QueueDb } from "../db.js";
import type { Handler } from "../runner.js";
import { applyCjFailure, bindSecrets } from "./common.js";

/** token_refresh: renews the access token (refresh token first, API key as fallback) before it expires. */
export function makeTokenRefresh(deps: { db: QueueDb; cj: CjClient; tokens: TokenManager }): Handler {
  return async ({ job, signal }) => {
    const { db, tokens } = deps;
    try {
      const t = await tokens.ensure(job.connectionId, bindSecrets(db, job), signal, { force: true });
      if (t.points) await db.recordPoints(job, t.points);
      await db.markActive(job, t.accessExpiresAt, t.refreshExpiresAt);
      return { kind: "complete" };
    } catch (err) {
      return applyCjFailure(db, job, err);
    }
  };
}
