import { AnthropicGateway } from "./anthropic/client.js";
import { CjClient } from "./cj/client.js";
import { TokenManager } from "./cj/token-manager.js";
import type { Config } from "./config.js";
import { createPgDb, type QueueDb } from "./db.js";
import { makeDiscovery } from "./jobs/discovery.js";
import { makeHydrate } from "./jobs/hydrate.js";
import { makeTokenRefresh } from "./jobs/token-refresh.js";
import { makeValidate } from "./jobs/validate.js";
import { makeValidateAnthropic } from "./jobs/validate-anthropic.js";
import { makeWebhookSync } from "./jobs/webhook-sync.js";
import { makeWriteCopy } from "./jobs/write-copy.js";
import { processInbox } from "./webhooks/inbox.js";
import { CjLimiter } from "./limits/rate-limiter.js";
import type { Log } from "./log.js";
import { Runner, type Handler } from "./runner.js";

export const VERSION = "0.1.0";

/** A key check goes to the company the key belongs to. The database names it ("_provider"); no name means CJ. */
export function validateByProvider(handlers: { cj: Handler; anthropic: Handler }): Handler {
  return async (ctx) => {
    const provider = ctx.job.params._provider;
    if (provider === undefined) return handlers.cj(ctx);
    if (provider === "anthropic") return handlers.anthropic(ctx);
    return { kind: "fail", code: "unsupported_provider", message: "This worker cannot check that connection.", retryable: false };
  };
}

/** The one place the worker is wired together (used by index.ts and by the integration tests). */
export function createWorker(cfg: Config, log: Log, db: QueueDb = createPgDb(cfg.databaseUrl)): { runner: Runner; db: QueueDb } {
  const limiter = new CjLimiter({ nodeRps: cfg.nodeRps, authRps: cfg.authRps, connRps: cfg.connRps });
  const cj = new CjClient({ baseUrl: cfg.cjBaseUrl, limiter, timeoutMs: cfg.cjTimeoutMs, log });
  const tokens = new TokenManager(cj);
  const anthropic = new AnthropicGateway({ baseUrl: cfg.anthropicBaseUrl, timeoutMs: cfg.anthropicTimeoutMs, copyTimeoutMs: cfg.anthropicCopyTimeoutMs });
  const hydrate = makeHydrate({ db, cj, tokens, maxRunPoints: cfg.discoveryMaxPoints });
  const discovery = makeDiscovery({ db, cj, tokens, maxRunPoints: cfg.discoveryMaxPoints });
  const runner = new Runner({
    db, log, workerId: cfg.workerId, version: VERSION, leaseSeconds: cfg.leaseSeconds, heartbeatMs: cfg.heartbeatMs, pollMs: cfg.pollMs,
    maintMs: cfg.maintMs, nodeHeartbeatMs: cfg.nodeHeartbeatMs,
    handlers: {
      validate: validateByProvider({ cj: makeValidate({ db, cj, tokens, pepper: cfg.pepper }), anthropic: makeValidateAnthropic({ db, anthropic }) }),
      token_refresh: makeTokenRefresh({ db, cj, tokens }),
      discovery,
      saved_search: discovery,     // a scheduled search is a discovery run that gives way to a person's job
      hydrate,
      refresh: hydrate,            // a scheduled or alert-driven update is a hydrate run with a different origin
      webhook_refresh: hydrate,
      webhook_sync: makeWebhookSync({ db, cj, tokens, webhookBaseUrl: cfg.webhookBaseUrl }),
      ai_copy: makeWriteCopy({ db, anthropic }),
    },
    periodic: [{
      name: "scheduled updates and alerts", ms: cfg.maintMs,
      run: async () => {
        const inbox = await processInbox(db, log);
        const enqueued = {
          refresh: await db.enqueueDueProductRefreshes(),
          webhookRefresh: await db.enqueueDueWebhookRefreshes(cfg.webhookCoalesceSeconds),
          webhookSync: await db.enqueueDueWebhookSyncs(),
          savedSearches: await db.enqueueDueSavedSearches(),
        };
        if (inbox.accepted || inbox.rejected) log.info(inbox, "webhook messages processed");
        if (enqueued.refresh || enqueued.webhookRefresh || enqueued.webhookSync || enqueued.savedSearches) log.info(enqueued, "scheduled jobs enqueued");
      },
    }],
  });
  return { runner, db };
}
