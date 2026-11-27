import { createWorker } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";
import { createLogger } from "./log.js";
import { safeError } from "./redact.js";

async function main(): Promise<void> {
  let cfg;
  try { cfg = loadConfig(); }
  catch (err) {
    // ConfigError messages never contain values (DATABASE_URL has a password; CJ_BASE_URL could hold credentials)
    console.error(err instanceof ConfigError ? err.message : "Invalid configuration");
    process.exit(2);
  }
  const log = createLogger(cfg.logLevel);
  const { runner } = createWorker(cfg, log);
  log.info({ cjHost: new URL(cfg.cjBaseUrl).host, aiHost: cfg.anthropicBaseUrl ? new URL(cfg.anthropicBaseUrl).host : "off", testMode: cfg.testMode }, "starting");

  const shutdown = (sig: string) => {
    log.info({ signal: sig }, "shutting down");
    runner.stop().then(() => process.exit(0), () => process.exit(1));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("unhandledRejection", (e) => { log.fatal({ err: safeError(e) }, "unhandled rejection"); process.exit(1); });
  process.on("uncaughtException", (e) => { log.fatal({ err: safeError(e) }, "uncaught exception"); process.exit(1); });

  try { await runner.start(); }
  catch (err) {
    log.fatal({ err: safeError(err) }, "cannot start: is this database role a registered worker node? (bash web/scripts/create-worker-role.sh)");
    process.exit(1);
  }
}

void main();
