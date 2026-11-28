import type { QueueDb } from "../db.js";
import type { Handler } from "../runner.js";
import { forSupplier, type Suppliers } from "../suppliers/set.js";
import { applySupplierFailure, bindSecrets } from "./common.js";

/** token_refresh: renews the access token (refresh token first, API key as fallback) before it expires. */
export function makeTokenRefresh(deps: { db: QueueDb; suppliers: Suppliers }): Handler {
  return forSupplier(deps.suppliers, async (supplier, { job, signal }) => {
    const { db } = deps;
    try {
      const t = await supplier.access(job.connectionId, bindSecrets(db, job), signal, { force: true });
      if (t.points) await db.recordPoints(job, t.points);
      await db.markActive(job, t.accessExpiresAt, t.refreshExpiresAt);
      return { kind: "complete" };
    } catch (err) {
      return applySupplierFailure(supplier, db, job, err);
    }
  });
}
