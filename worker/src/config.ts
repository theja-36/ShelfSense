import { hostname } from "node:os";
import { z } from "zod";

export const REAL_CJ_BASE_URL = "https://developers.cjdropshipping.com/api2.0/v1";
const REAL_CJ_HOST = "developers.cjdropshipping.com";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export const REAL_ANTHROPIC_BASE_URL = "https://api.anthropic.com";

export class ConfigError extends Error {
  constructor(message: string) { super(message); this.name = "ConfigError"; }
}

/**
 * SSRF guard. The worker holds users' CJ credentials and sends them to whatever CJ_BASE_URL says, so the URL is pinned:
 *   - unset            -> real CJ
 *   - real CJ origin   -> accepted (https only, no credentials/query/fragment, default port)
 *   - localhost only   -> accepted ONLY with NODE_ENV=test or ALLOW_TEST_CJ_BASE_URL=1 (the local mock)
 *   - anything else    -> the process refuses to start. The URL is never echoed (it could contain credentials).
 */
export function resolveCjBaseUrl(raw: string | undefined, opts: { nodeEnv?: string | undefined; allowTest?: string | undefined } = {}): string {
  if (raw === undefined || raw.trim() === "") return REAL_CJ_BASE_URL;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new ConfigError("CJ_BASE_URL is not a valid URL"); }
  if (u.username || u.password || u.search || u.hash) throw new ConfigError("CJ_BASE_URL must not contain credentials, a query string or a fragment");
  const path = u.pathname.replace(/\/+$/, "");
  if (u.protocol === "https:" && u.hostname === REAL_CJ_HOST && (u.port === "" || u.port === "443")) {
    if (path !== "/api2.0/v1") throw new ConfigError("CJ_BASE_URL path must be /api2.0/v1");
    return `https://${REAL_CJ_HOST}${path}`;
  }
  const testAllowed = opts.nodeEnv === "test" || opts.allowTest === "1";
  if (testAllowed && LOCAL_HOSTS.has(u.hostname) && (u.protocol === "http:" || u.protocol === "https:")) return `${u.origin}${path}`;
  throw new ConfigError("CJ_BASE_URL is not allowed: it must be the real CJ API, or localhost with ALLOW_TEST_CJ_BASE_URL=1");
}

/**
 * Same rule for Anthropic, where the user's Anthropic key is sent: the real API, or localhost in test mode, else refuse to
 * start. In test mode there is no default: with no mock configured the engine makes no Anthropic calls at all (undefined).
 * Deliberately not ANTHROPIC_BASE_URL, which developer tools often set in the shell.
 */
export function resolveAnthropicBaseUrl(raw: string | undefined, testMode: boolean): string | undefined {
  if (raw === undefined || raw.trim() === "") return testMode ? undefined : REAL_ANTHROPIC_BASE_URL;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new ConfigError("ARCATIC_ANTHROPIC_BASE_URL is not a valid URL"); }
  if (u.username || u.password || u.search || u.hash) throw new ConfigError("ARCATIC_ANTHROPIC_BASE_URL must not contain credentials, a query string or a fragment");
  const bare = u.pathname.replace(/\/+$/, "") === "";
  if (bare && u.origin === REAL_ANTHROPIC_BASE_URL) return REAL_ANTHROPIC_BASE_URL;
  if (bare && testMode && LOCAL_HOSTS.has(u.hostname) && (u.protocol === "http:" || u.protocol === "https:")) return u.origin;
  throw new ConfigError("ARCATIC_ANTHROPIC_BASE_URL is not allowed: it must be the real Anthropic API, or localhost in test mode");
}

/**
 * Public base address of the web app, used to build the callback URL registered with CJ. HTTPS and publicly reachable;
 * localhost (for the mock) only in test mode. Never echoed in errors.
 */
export function resolveWebhookBaseUrl(raw: string | undefined, testMode: boolean): string | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new ConfigError("WEBHOOK_BASE_URL is not a valid URL"); }
  if (u.username || u.password || u.search || u.hash) throw new ConfigError("WEBHOOK_BASE_URL must not contain credentials, a query string or a fragment");
  const path = u.pathname.replace(/\/+$/, "");
  if (LOCAL_HOSTS.has(u.hostname)) {
    if (testMode && (u.protocol === "http:" || u.protocol === "https:")) return `${u.origin}${path}`;
    throw new ConfigError("WEBHOOK_BASE_URL must be publicly reachable (localhost is only for the local mock)");
  }
  if (u.protocol !== "https:") throw new ConfigError("WEBHOOK_BASE_URL must use https");
  return `${u.origin}${path}`;
}

const int = (min: number, max: number, def: number) => z.coerce.number().int().min(min).max(max).default(def);

const EnvSchema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "must be a postgres:// URL"),
  WORKER_FINGERPRINT_PEPPER: z.string().min(32, "must be at least 32 characters"),
  WORKER_ID: z.string().min(1).max(60).optional(),
  CJ_BASE_URL: z.string().optional(),
  ALLOW_TEST_CJ_BASE_URL: z.string().optional(),
  NODE_ENV: z.string().optional(),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  LEASE_SECONDS: int(15, 300, 60),
  HEARTBEAT_MS: int(500, 60_000, 15_000),
  POLL_MS: int(50, 60_000, 1_000),
  MAINT_MS: int(500, 600_000, 30_000),
  NODE_HEARTBEAT_MS: int(500, 120_000, 15_000),
  CJ_TIMEOUT_MS: int(500, 60_000, 10_000),
  CJ_AUTH_RPS: z.coerce.number().positive().max(100).default(1),
  CJ_NODE_RPS: z.coerce.number().positive().max(100).default(10),
  CJ_CONN_RPS: z.coerce.number().positive().max(100).default(1),
  DISCOVERY_MAX_POINTS: int(50, 5000, 500),
  WEBHOOK_BASE_URL: z.string().optional(),
  ARCATIC_ANTHROPIC_BASE_URL: z.string().optional(),
  ALLOW_TEST_ANTHROPIC_BASE_URL: z.string().optional(),
  ANTHROPIC_TIMEOUT_MS: int(500, 60_000, 10_000),
  ANTHROPIC_COPY_TIMEOUT_MS: int(500, 300_000, 90_000),
  WEBHOOK_COALESCE_SECONDS: int(0, 3600, 600),
});

export interface Config {
  databaseUrl: string;
  pepper: string;
  workerId: string;
  cjBaseUrl: string;
  /** undefined = no Anthropic calls (test mode without a mock). */
  anthropicBaseUrl: string | undefined;
  anthropicTimeoutMs: number;
  anthropicCopyTimeoutMs: number;
  testMode: boolean;
  logLevel: string;
  leaseSeconds: number;
  heartbeatMs: number;
  pollMs: number;
  maintMs: number;
  nodeHeartbeatMs: number;
  cjTimeoutMs: number;
  authRps: number;
  nodeRps: number;
  connRps: number;
  /** Hard stop for the CJ points one discovery run may spend (50 per page). */
  discoveryMaxPoints: number;
  /** Public address CJ posts change alerts to; undefined = alerts cannot be turned on. */
  webhookBaseUrl: string | undefined;
  /** Quiet window before collected alerts become one refresh run. */
  webhookCoalesceSeconds: number;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    // never print values: DATABASE_URL contains a password
    throw new ConfigError("Invalid configuration: " + parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  }
  const e = parsed.data;
  const testMode = e.NODE_ENV === "test" || e.ALLOW_TEST_CJ_BASE_URL === "1";
  const anthropicBaseUrl = resolveAnthropicBaseUrl(e.ARCATIC_ANTHROPIC_BASE_URL, testMode || e.ALLOW_TEST_ANTHROPIC_BASE_URL === "1");
  const cjBaseUrl = resolveCjBaseUrl(e.CJ_BASE_URL, { nodeEnv: e.NODE_ENV, allowTest: e.ALLOW_TEST_CJ_BASE_URL });
  // CJ's documented limits are ceilings: they can only be raised for the local mock.
  if (!testMode && (e.CJ_AUTH_RPS > 1 || e.CJ_NODE_RPS > 10 || e.CJ_CONN_RPS > 1)) throw new ConfigError("Invalid configuration: rate limits cannot exceed CJ's documented limits (auth 1/s, node 10/s, connection 1/s)");
  if (e.HEARTBEAT_MS * 3 > e.LEASE_SECONDS * 1000) throw new ConfigError("Invalid configuration: HEARTBEAT_MS must be at most a third of LEASE_SECONDS");
  return {
    databaseUrl: e.DATABASE_URL, pepper: e.WORKER_FINGERPRINT_PEPPER, workerId: `${e.WORKER_ID ?? hostname().split(".")[0]}-${process.pid}`.slice(0, 80),
    cjBaseUrl, anthropicBaseUrl, anthropicTimeoutMs: e.ANTHROPIC_TIMEOUT_MS, anthropicCopyTimeoutMs: e.ANTHROPIC_COPY_TIMEOUT_MS, testMode, logLevel: e.LOG_LEVEL, leaseSeconds: e.LEASE_SECONDS, heartbeatMs: e.HEARTBEAT_MS, pollMs: e.POLL_MS, maintMs: e.MAINT_MS,
    nodeHeartbeatMs: e.NODE_HEARTBEAT_MS, cjTimeoutMs: e.CJ_TIMEOUT_MS, authRps: e.CJ_AUTH_RPS, nodeRps: e.CJ_NODE_RPS, connRps: e.CJ_CONN_RPS, discoveryMaxPoints: e.DISCOVERY_MAX_POINTS,
    webhookBaseUrl: resolveWebhookBaseUrl(e.WEBHOOK_BASE_URL, testMode), webhookCoalesceSeconds: e.WEBHOOK_COALESCE_SECONDS,
  };
}
