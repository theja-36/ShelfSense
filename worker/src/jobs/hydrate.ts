import { z } from "zod";
import { CjError, SAFE_MESSAGE } from "../cj/errors.js";
import type { CjClient } from "../cj/client.js";
import { PRODUCT_QUERY_POINTS, ShapeError } from "../cj/schemas.js";
import { TokenManager, type Ensured } from "../cj/token-manager.js";
import type { JobRef, QueueDb } from "../db.js";
import type { Handler } from "../runner.js";
import { applyCjFailure, bindSecrets, ensureUsable } from "./common.js";

/** A product that cannot be understood is tried this many times in total, then dead-lettered (mirrors hydrate_fail_item in SQL). */
export const ITEM_MAX_ATTEMPTS = 3;

/** Same rules as enqueue_hydrate in SQL (which is the authority; this is defence in depth and gives typed access). */
export const HydrateParams = z.object({ pids: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).min(1).max(25) });
export type HydrateParams = z.infer<typeof HydrateParams>;

export interface HydrateDeps {
  db: QueueDb;
  cj: CjClient;
  tokens: TokenManager;
  /** Hard stop for the points one run may spend. */
  maxRunPoints: number;
}

const fail = (code: string, message: string, retryable = false) => ({ kind: "fail" as const, code, message, retryable });

/**
 * hydrate: product/query (10 points) for each named product; the product, its variants and any stock are committed atomically.
 *   for every product:  reserve budget -> rate-limit gate + call -> settle -> commit
 * Resumable: products already committed (or dead) are skipped, so a crash/requeue continues where it stopped and never double-counts.
 * A 200 in a shape we cannot read is CHARGED (settled) and counted as a failed attempt; after ITEM_MAX_ATTEMPTS the product is
 * dead-lettered and the run moves on. "Not found" is also CHARGED, and dead at once (the product is marked unavailable in the catalog).
 * Network/5xx/quota problems refund the reservation and use the normal job retry/backoff (quota deferrals never burn an attempt).
 */
export function makeHydrate(deps: HydrateDeps): Handler {
  return async ({ job, signal, log }) => {
    const { db, cj, tokens } = deps;
    const parsed = HydrateParams.safeParse(job.params);
    if (!parsed.success) return fail("bad_params", "This run has invalid settings.");
    const pids = [...new Set(parsed.data.pids)].sort();
    try {
      const begin = await db.hydrateBegin(job);
      if (!(await ensureUsable({ db, cj, tokens }, job, begin.connStatus, signal))) return fail("connection_not_active", "This connection is not active. Check it and try again.");
      const secrets = bindSecrets(db, job);
      let access: Ensured = await tokens.ensure(job.connectionId, secrets, signal);
      if (access.points) await db.recordPoints(job, access.points);

      const done = new Set(begin.donePids);
      let spent = begin.pointsUsed;
      let refreshedToken = false;
      let hydrated = 0, unchanged = 0;

      for (const pid of pids) {
        if (done.has(pid)) continue;
        signal.throwIfAborted();
        let itemDone = false;
        let attempt = 0;
        while (!itemDone && attempt < ITEM_MAX_ATTEMPTS) {
          signal.throwIfAborted();
          if (spent + PRODUCT_QUERY_POINTS > deps.maxRunPoints) return fail("run_points_cap", "This run reached its points limit and stopped. Products already saved are kept.");
          const res = await db.reserveBudget(job, PRODUCT_QUERY_POINTS, `pid:${pid}`);
          if (!res.reservationId) return fail("budget_exceeded", "Today’s CJ points limit for this workspace has been reached. It resets at 00:00 UTC. Products already saved are kept.");
          let held: string | null = res.reservationId;
          try {
            let got;
            try {
              got = await cj.getProductDetail(job.connectionId, access.accessToken, pid, signal);
            } catch (err) {
              if (err instanceof ShapeError) {
                // 200 OK in an unreadable shape: CJ charged us
                await db.settleBudget(job, held, PRODUCT_QUERY_POINTS); held = null; spent += PRODUCT_QUERY_POINTS;
                if (err.points) await db.recordPoints(job, err.points);
                attempt++;
                const st = await db.failItem(job, pid, "bad_shape", SAFE_MESSAGE.our_bug, PRODUCT_QUERY_POINTS);
                log.warn({ pid, attempt, status: st }, "product could not be read");
                if (st === "dead") itemDone = true;
                continue;
              }
              if (err instanceof CjError && err.action === "not_found") {
                // CJ no longer has it. CJ charges the call all the same (seen S9a). Dead at once, no retries.
                await db.settleBudget(job, held, PRODUCT_QUERY_POINTS); held = null; spent += PRODUCT_QUERY_POINTS;
                if (err.info.points) await db.recordPoints(job, err.info.points);
                await db.failItem(job, pid, "not_found", SAFE_MESSAGE.not_found, PRODUCT_QUERY_POINTS, true);
                log.warn({ pid }, "product not found at CJ");
                itemDone = true;
                continue;
              }
              if (err instanceof CjError && err.action === "invalid_credentials" && !refreshedToken) {
                // the cached ACCESS token may simply have been revoked: renew it once before blaming the API key
                refreshedToken = true;
                access = await tokens.ensure(job.connectionId, secrets, signal, { force: true });
                continue;                                                   // finally{} releases this reservation; the retry reserves again
              }
              throw err;
            }
            await db.settleBudget(job, held, PRODUCT_QUERY_POINTS); held = null; spent += PRODUCT_QUERY_POINTS;
            if (got.points) await db.recordPoints(job, got.points);
            const c = await db.commitProduct(job, pid, PRODUCT_QUERY_POINTS, got.detail);
            if (c.outcome === "hydrated") hydrated++; else if (c.outcome === "unchanged") unchanged++;
            log.info({ pid, outcome: c.outcome, variants: c.variants, inventories: c.inventories, rejected: c.rejected + got.rejected, truncated: c.truncated }, "product saved");
            itemDone = true;
          } finally {
            if (held) await db.releaseReservation(job, held).catch(() => { /* an unreleased hold expires and is counted as spent (conservative) */ });
          }
        }
      }
      log.info({ hydrated, unchanged, points: spent }, "hydrate finished");
      return { kind: "complete" };
    } catch (err) {
      // a rejected request is about OUR request, not about the connection: never mark the connection as broken for it
      if (err instanceof CjError && err.action === "our_bug") return fail("cj_rejected", "CJ rejected this request. Try again later.");
      return applyCjFailure(db, job as JobRef, err);
    }
  };
}
