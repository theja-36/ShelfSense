import { CjLimiter } from "../limits/rate-limiter.js";
import type { Log } from "../log.js";
import { redactText, registerSecret } from "../redact.js";
import { CjError, classify } from "./errors.js";
import { EnvelopeSchema, ShapeError, SubscribeDataSchema, TokenDataSchema, extractPoints, mapListV2, mapProductDetail, parseExpiry, type DetailResult, type Envelope, type ListPage, type ListQuery, type Points } from "./schemas.js";

const MAX_BODY_BYTES = 1_000_000;

export interface AuthResult {
  accessToken: string;
  refreshToken?: string | undefined;
  openId?: string | undefined;
  accessExpiresAt?: Date | undefined;
  refreshExpiresAt?: Date | undefined;
  points?: Points | undefined;
}

export interface CjClientOptions {
  baseUrl: string;
  limiter: CjLimiter;
  timeoutMs: number;
  log: Log;
  fetch?: typeof fetch;
  now?: () => number;
}

/**
 * Typed client for the CJ endpoints S2 needs (all free): getAccessToken, refreshAccessToken, getCategory.
 * Credentials are passed per call and are never stored, logged or put in a URL.
 */
export class CjClient {
  private readonly f: typeof fetch;
  constructor(private readonly o: CjClientOptions) { this.f = o.fetch ?? fetch; }

  async getAccessToken(connectionId: string, apiKey: string, signal?: AbortSignal): Promise<AuthResult> {
    const env = await this.call(connectionId, "auth", "POST", "/authentication/getAccessToken", { apiKey }, undefined, signal);
    return this.toAuth(env);
  }

  async refreshAccessToken(connectionId: string, refreshToken: string, signal?: AbortSignal): Promise<AuthResult> {
    const env = await this.call(connectionId, "auth", "POST", "/authentication/refreshAccessToken", { refreshToken }, undefined, signal);
    return this.toAuth(env);
  }

  /** Free endpoint; used as the end-to-end proof that a token works. */
  async getCategory(connectionId: string, accessToken: string, signal?: AbortSignal): Promise<{ points?: Points | undefined }> {
    const env = await this.call(connectionId, "api", "GET", "/product/getCategory", undefined, accessToken, signal);
    return { points: extractPoints(env) };
  }

  /** product/listV2 — 50 points per call. The caller must have reserved the budget first (see jobs/discovery.ts). */
  async listProducts(connectionId: string, accessToken: string, q: ListQuery, signal?: AbortSignal): Promise<ListPage> {
    // without enable_category CJ sends every category name as null (seen S9a)
    const p = new URLSearchParams({ page: String(q.page), size: String(q.pageSize), features: "enable_category" });
    if (q.keyWord) p.set("keyWord", q.keyWord);
    if (q.categoryId) p.set("categoryId", q.categoryId);
    if (q.countryCode) p.set("countryCode", q.countryCode);
    if (q.minPrice !== undefined) p.set("startSellPrice", String(q.minPrice));
    if (q.maxPrice !== undefined) p.set("endSellPrice", String(q.maxPrice));
    if (q.orderBy !== undefined) p.set("orderBy", String(q.orderBy));
    const env = await this.call(connectionId, "api", "GET", `/product/listV2?${p.toString()}`, undefined, accessToken, signal);
    return mapListV2(env);
  }

  /** product/query — 10 points per call. The caller must have reserved the budget first (see jobs/hydrate.ts). */
  async getProductDetail(connectionId: string, accessToken: string, pid: string, signal?: AbortSignal): Promise<DetailResult> {
    const env = await this.call(connectionId, "api", "GET", `/product/query?pid=${encodeURIComponent(pid)}`, undefined, accessToken, signal);
    return mapProductDetail(env, pid);
  }

  /**
   * webhook/set — free. Only the `product` and `stock` topics are ever sent: CJ keeps one callback address per topic, and the
   * order / logistics topics may belong to the user's other tools. callbackUrls is sent on CANCEL too (CJ requires it).
   */
  async setWebhook(connectionId: string, accessToken: string, type: "ENABLE" | "CANCEL", callbackUrl: string, signal?: AbortSignal): Promise<{ points?: Points | undefined }> {
    registerSecret(callbackUrl);                               // it carries the connection's path token
    const topic = { type, callbackUrls: [callbackUrl] };
    const env = await this.call(connectionId, "api", "POST", "/webhook/set", { product: topic, stock: topic }, accessToken, signal);
    return { points: extractPoints(env) };
  }

  /** webhook/product/subscribe — 10 points per call, ≤100 ids. Never sends subscribeAll. Subscriptions last 30 days. */
  async subscribeProducts(connectionId: string, accessToken: string, productIds: string[], signal?: AbortSignal): Promise<{ accepted: string[]; points?: Points | undefined }> {
    const env = await this.call(connectionId, "api", "POST", "/webhook/product/subscribe", { productIds }, accessToken, signal);
    const parsed = SubscribeDataSchema.safeParse(env.data);
    if (!parsed.success) throw new ShapeError(extractPoints(env), "subscribe response shape");
    const asked = new Set(productIds);
    return { accepted: parsed.data.successProductIds.filter((p) => asked.has(p)), points: extractPoints(env) };
  }

  /** webhook/product/unsubscribe — 10 points per call, ≤100 ids. */
  async unsubscribeProducts(connectionId: string, accessToken: string, productIds: string[], signal?: AbortSignal): Promise<{ points?: Points | undefined }> {
    const env = await this.call(connectionId, "api", "POST", "/webhook/product/unsubscribe", { productIds }, accessToken, signal);
    return { points: extractPoints(env) };
  }

  private toAuth(env: Envelope): AuthResult {
    const parsed = TokenDataSchema.safeParse(env.data);
    if (!parsed.success) throw new CjError("our_bug", { detail: "token response shape" });
    const d = parsed.data;
    registerSecret(d.accessToken); registerSecret(d.refreshToken); registerSecret(d.openId);
    const now = (this.o.now ?? Date.now)();
    return {
      accessToken: d.accessToken, refreshToken: d.refreshToken, openId: d.openId,
      accessExpiresAt: parseExpiry(d.accessTokenExpiryDate, now), refreshExpiresAt: parseExpiry(d.refreshTokenExpiryDate, now), points: extractPoints(env),
    };
  }

  /** The ONLY place that talks to CJ. */
  private async call(connectionId: string, kind: "auth" | "api", method: "GET" | "POST", path: string, body: unknown, accessToken: string | undefined, signal?: AbortSignal): Promise<Envelope> {
    // every credential that passes through here is registered for exact-value redaction in all logs/stored text
    if (body && typeof body === "object") for (const v of Object.values(body as Record<string, unknown>)) if (typeof v === "string") registerSecret(v);
    registerSecret(accessToken);
    await this.o.limiter.acquire(connectionId, kind, signal);
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (accessToken) headers["CJ-Access-Token"] = accessToken;   // the one documented header; isolated here
    const timeout = AbortSignal.timeout(this.o.timeoutMs);
    const started = Date.now();
    let res: Response;
    try {
      res = await this.f(this.o.baseUrl + path, {
        method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: "error",                                        // never follow a redirect with a credential attached
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (err) {
      if (signal?.aborted) throw signal.reason ?? err;            // caller cancelled: not a CJ failure
      throw new CjError("transient", { detail: timeout.aborted ? "timeout" : "network" });
    }
    let text: string;
    try {
      text = await res.text();
    } catch {
      if (signal?.aborted) throw signal.reason;
      throw new CjError("transient", { detail: "body" });
    }
    if (text.length > MAX_BODY_BYTES) throw new CjError("our_bug", { httpStatus: res.status, detail: "response too large" });
    const retryAfter = Number(res.headers.get("retry-after"));
    const retryAfterSec = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(3600, Math.ceil(retryAfter)) : undefined;

    let json: unknown;
    try { json = JSON.parse(text); } catch { json = undefined; }
    const env = EnvelopeSchema.safeParse(json);
    this.o.log.debug({ path: path.split("?")[0], http: res.status, ms: Date.now() - started }, "cj call");   // the query (a search term) is never logged
    if (!env.success) {
      throw new CjError(res.status >= 500 || res.status === 429 ? classify({ httpStatus: res.status }) : "our_bug", { httpStatus: res.status, retryAfterSec, detail: "unparsable body" });
    }
    const e = env.data;
    const points = extractPoints(e);
    const code = e.code === undefined ? undefined : String(e.code);
    const ok = res.status === 200 && (code === "200" || (code === undefined && e.result === true)) && e.result !== false && e.success !== false;
    if (ok) return e;
    const action = classify({ httpStatus: res.status, code, message: e.message });
    throw new CjError(action, { code, httpStatus: res.status, retryAfterSec, points, detail: (redactText(e.message ?? "") ?? "").slice(0, 120) });
  }
}
