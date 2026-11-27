import { z } from "zod";
import { CjError, SAFE_MESSAGE } from "../cj/errors.js";
import type { CjClient } from "../cj/client.js";
import { LIST_V2_POINTS, ShapeError, type ListQuery } from "../cj/schemas.js";
import { TokenManager, type Ensured } from "../cj/token-manager.js";
import type { JobRef, QueueDb } from "../db.js";
import type { Handler } from "../runner.js";
import { applyCjFailure, bindSecrets, ensureUsable } from "./common.js";

/** A page that cannot be understood is tried this many times in total, then dead-lettered (mirrors discovery_fail_page in SQL). */
export const PAGE_MAX_ATTEMPTS = 3;

/** Same rules as public._discovery_params in SQL (which is the authority; this is defence in depth and gives typed access). */
export const DiscoveryParams = z.object({
  keyWord: z.string().max(80).optional(),
  categoryId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  countryCode: z.string().regex(/^[A-Z]{2}$/).optional(),
  minPrice: z.number().min(0).max(1_000_000).optional(),
  maxPrice: z.number().min(0).max(1_000_000).optional(),
  orderBy: z.number().int().min(0).max(4).default(0),
  maxPages: z.number().int().min(1).max(5).default(2),
  pageSize: z.union([z.literal(20), z.literal(50), z.literal(100)]).default(100),
  /** Only set by "retry failed pages": exactly these pages are fetched. */
  pages: z.array(z.number().int().min(1).max(1000)).max(20).optional(),
});
export type DiscoveryParams = z.infer<typeof DiscoveryParams>;

export interface DiscoveryDeps {
  db: QueueDb;
  cj: CjClient;
  tokens: TokenManager;
  /** Hard stop for the points one run may spend. */
  maxRunPoints: number;
}

const fail = (code: string, message: string, retryable = false) => ({ kind: "fail" as const, code, message, retryable });

/**
 * discovery (and scheduled 'saved_search' runs): pages through CJ's product list (50 points per page) and commits each page atomically to the catalog.
 *   for every page:  reserve budget -> rate-limit gate + call -> settle -> commit (rows + page item + progress in ONE transaction)
 * Resumable: pages already committed (or dead) are skipped, so a crash/requeue continues where it stopped and never double-counts.
 * A page CJ answers with 200 but in a shape we cannot read is CHARGED (settled) and counted as a failed attempt; after
 * PAGE_MAX_ATTEMPTS it is dead-lettered and the run moves on. Network/5xx/quota problems refund the reservation and use the
 * normal job retry/backoff (deferrals for quota never burn an attempt).
 */
export function makeDiscovery(deps: DiscoveryDeps): Handler {
  return async ({ job, signal, log }) => {
    const { db, cj, tokens } = deps;
    const parsed = DiscoveryParams.safeParse(job.params);
    if (!parsed.success) return fail("bad_params", "This run has invalid settings.");
    const p = parsed.data;
    try {
      const begin = await db.discoveryBegin(job);
      if (!(await ensureUsable({ db, cj, tokens }, job, begin.connStatus, signal))) return fail("connection_not_active", "This connection is not active. Check it and try again.");
      const secrets = bindSecrets(db, job);
      let access: Ensured = await tokens.ensure(job.connectionId, secrets, signal);
      if (access.points) await db.recordPoints(job, access.points);

      const planned = p.pages ? [...new Set(p.pages)].sort((a, b) => a - b) : Array.from({ length: p.maxPages }, (_, i) => i + 1);
      const done = new Set(begin.donePages);
      let spent = begin.pointsUsed;
      let pagesPlanned = planned.length;
      let refreshedToken = false;
      let committed = 0, newRows = 0;
      let worked = false;

      for (const page of planned) {
        if (done.has(page)) continue;
        signal.throwIfAborted();
        // a scheduled run gives way to a person's job between pages; only after doing at least one, so it always moves on
        if (job.kind === "saved_search" && worked && (await db.shouldYield(job))) {
          log.info({ pages: committed, points: spent }, "scheduled search paused for a more urgent job");
          return { kind: "yield" };
        }
        worked = true;
        let pageDone = false;
        let attempt = 0;
        while (!pageDone && attempt < PAGE_MAX_ATTEMPTS) {
          signal.throwIfAborted();
          if (spent + LIST_V2_POINTS > deps.maxRunPoints) return fail("run_points_cap", "This run reached its points limit and stopped. Pages already saved are kept.");
          const res = await db.reserveBudget(job, LIST_V2_POINTS, `page:${page}`);
          if (!res.reservationId) return fail("budget_exceeded", "Today’s CJ points limit for this workspace has been reached. It resets at 00:00 UTC. Pages already saved are kept.");
          let held: string | null = res.reservationId;
          try {
            const q: ListQuery = { page, pageSize: p.pageSize, keyWord: p.keyWord, categoryId: p.categoryId, countryCode: p.countryCode, minPrice: p.minPrice, maxPrice: p.maxPrice, orderBy: p.orderBy };
            let listed;
            try {
              listed = await cj.listProducts(job.connectionId, access.accessToken, q, signal);
            } catch (err) {
              if (err instanceof ShapeError) {
                // 200 OK in an unreadable shape: CJ charged us
                await db.settleBudget(job, held, LIST_V2_POINTS); held = null; spent += LIST_V2_POINTS;
                if (err.points) await db.recordPoints(job, err.points);
                attempt++;
                const st = await db.failPage(job, page, "bad_shape", SAFE_MESSAGE.our_bug, LIST_V2_POINTS);
                log.warn({ page, attempt, status: st }, "page could not be read");
                if (st === "dead") pageDone = true;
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
            await db.settleBudget(job, held, LIST_V2_POINTS); held = null; spent += LIST_V2_POINTS;
            if (listed.points) await db.recordPoints(job, listed.points);
            const planNow = listed.total !== undefined ? Math.min(planned.length, Math.max(1, Math.ceil(listed.total / p.pageSize))) : pagesPlanned;
            pagesPlanned = p.pages ? planned.length : planNow;
            const c = await db.commitPage(job, page, pagesPlanned, LIST_V2_POINTS, listed.rows);
            committed++; newRows += c.inserted;
            log.info({ page, seen: listed.rows.length, inserted: c.inserted, updated: c.updated, unchanged: c.unchanged, rejected: c.rejected + listed.rejected }, "page saved");
            pageDone = true;
            if (listed.rows.length === 0 || (listed.total !== undefined && page * p.pageSize >= listed.total)) {
              // the end of CJ's results: later planned pages would be empty (and still cost points)
              return { kind: "complete" };
            }
          } finally {
            if (held) await db.releaseReservation(job, held).catch(() => { /* an unreleased hold expires and is counted as spent (conservative) */ });
          }
        }
      }
      log.info({ pages: committed, inserted: newRows, points: spent }, "discovery finished");
      return { kind: "complete" };
    } catch (err) {
      // a rejected request is about OUR filters, not about the connection: never mark the connection as broken for it
      if (err instanceof CjError && err.action === "our_bug") return fail("cj_rejected", "CJ rejected this search. Check the filters and try again.");
      return applyCjFailure(db, job as JobRef, err);
    }
  };
}
