import type { QueueDb } from "../db.js";
import type { Handler } from "../runner.js";
import { forSupplier, type Suppliers } from "../suppliers/set.js";
import { applySupplierFailure, bindSecrets, fingerprint } from "./common.js";

/**
 * validate: proves the stored API key works end to end, then records everything we learn.
 *   1. sign in with the user's key (free)                   -> tokens go to Vault only
 *   2. a free call with the token                           -> proves the token works; points mirrored
 *   3. account fingerprint (HMAC of the account id)         -> one supplier account can back only one workspace
 *   4. mark active with expiries
 * Every database write is fenced by this job's lease; a superseded or reaped validation can change nothing.
 */
export function makeValidate(deps: { db: QueueDb; suppliers: Suppliers; pepper: string }): Handler {
  return forSupplier(deps.suppliers, async (supplier, { job, signal, log }) => {
    const { db, pepper } = deps;
    try {
      const secrets = bindSecrets(db, job);
      const auth = await supplier.signIn(job.connectionId, secrets, signal);
      if (auth.points) await db.recordPoints(job, auth.points);
      const probe = await supplier.probe(job.connectionId, auth.accessToken, signal);
      if (probe.points) await db.recordPoints(job, probe.points);
      if (auth.accountId) {
        const ok = await db.setFingerprint(job, fingerprint(supplier.accountRef(auth.accountId), pepper));
        if (!ok) {
          log.warn("account already connected elsewhere");
          return { kind: "fail", code: "connection_conflict", message: `This ${supplier.name} account cannot be connected to this workspace.`, retryable: false };
        }
      } else log.warn(`${supplier.name} did not return an account id; account uniqueness cannot be enforced for this connection`);
      await db.markActive(job, auth.accessExpiresAt, auth.refreshExpiresAt);
      return { kind: "complete" };
    } catch (err) {
      return applySupplierFailure(supplier, db, job, err);
    }
  });
}
