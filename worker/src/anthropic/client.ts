import Anthropic, { APIConnectionError, APIError, APIUserAbortError } from "@anthropic-ai/sdk";
import { COPY_MAX_REQUEST_BYTES, type CopyRequest } from "../copy/prompt.js";

/**
 * The engine's only door to Anthropic, always with the workspace's own key.
 *
 * The official SDK also takes settings from the process environment (another base URL, extra headers, other credentials).
 * None of that may apply to a user's key, so everything is passed explicitly and the request is rebuilt on the way out:
 * pinned destination, a fixed list of headers, no redirects (a redirect would carry the key to another host).
 */
export type AnthropicProblem = "invalid_key" | "forbidden" | "billing" | "rate_limit" | "unavailable" | "unexpected" | "not_configured" | "too_large";

/** Carries no text from Anthropic or the SDK: their messages can echo the request. */
export class AnthropicProblemError extends Error {
  constructor(readonly problem: AnthropicProblem, readonly status?: number, readonly retryAfterSec?: number, readonly neverSent = false) {
    super(`anthropic_${problem}`);
    this.name = "AnthropicProblemError";
  }
}

const API_VERSION = "2023-06-01";
const PASSED_THROUGH = ["accept", "content-type", "user-agent"];
/** Lets Anthropic retry some declined requests on a backup model inside the same call. */
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** An error answer with one of these statuses means nothing was generated, so nothing was billed. */
const NOT_BILLED_STATUS = new Set([400, 401, 402, 403, 404, 413, 422, 429, 529]);
const NEVER_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);

/** True only when we know Anthropic cannot have charged for the request. Anything else is treated as possibly billed. */
export const surelyNotBilled = (e: AnthropicProblemError) => e.neverSent || (e.status !== undefined && NOT_BILLED_STATUS.has(e.status));

export interface CopyReply {
  /** end_turn, max_tokens, refusal, … */
  stop: string;
  /** The text after the last model switch, if any. Empty for a refusal. */
  text: string;
  model: string;
  /** Summed over every attempt in the call (a backup model's attempt included). */
  inputTokens: number;
  outputTokens: number;
}

export interface AnthropicGatewayOptions {
  /** undefined = this engine must not call Anthropic at all (test mode without a mock). */
  baseUrl: string | undefined;
  timeoutMs: number;
  /** Writing takes far longer than the key check. */
  copyTimeoutMs?: number;
  fetch?: typeof fetch;
}

export class AnthropicGateway {
  constructor(private readonly o: AnthropicGatewayOptions) {}

  private client(apiKey: string, beta?: string): Anthropic {
    const base = this.o.baseUrl;
    if (!base) throw new AnthropicProblemError("not_configured", undefined, undefined, true);
    const origin = new URL(base).origin;
    const send = this.o.fetch ?? fetch;
    return new Anthropic({
      apiKey,
      authToken: null,
      webhookKey: null,
      baseURL: base,
      maxRetries: 0,                 // the job queue decides about retries
      timeout: this.o.timeoutMs,
      logLevel: "off",               // the SDK's own logging could print requests
      openTelemetry: false,
      fetch: (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin !== origin) return Promise.reject(new Error("blocked destination"));
        const given = new Headers(init?.headers as ConstructorParameters<typeof Headers>[0]);
        const headers = new Headers();
        for (const name of PASSED_THROUGH) { const v = given.get(name); if (v !== null) headers.set(name, v); }
        headers.set("x-api-key", apiKey);
        headers.set("anthropic-version", API_VERSION);
        if (beta) headers.set("anthropic-beta", beta);     // ours only: nothing from the environment
        return send(url, { ...(init as RequestInit), headers, redirect: "error" });
      },
    });
  }

  /** Free: lists one model. Proves the key is accepted; says nothing about the account's credit. */
  async checkKey(apiKey: string, signal: AbortSignal): Promise<void> {
    const client = this.client(apiKey);
    try {
      const page = await client.models.list({ limit: 1 }, { signal });
      // the SDK turns any 200 (a captive portal, an empty body) into an empty list: only a named model proves the key was accepted
      if (!page.data.some((m) => typeof m?.id === "string" && m.id !== "")) throw new AnthropicProblemError("unexpected");
    } catch (err) {
      throw classify(err, signal);
    }
  }

  /** BILLED to the key's account. One call, never retried here: the database decides whether a request may be sent. */
  async writeCopy(apiKey: string, request: CopyRequest, signal: AbortSignal): Promise<CopyReply> {
    const client = this.client(apiKey, FALLBACK_BETA);
    if (Buffer.byteLength(JSON.stringify(request), "utf8") > COPY_MAX_REQUEST_BYTES) throw new AnthropicProblemError("too_large", undefined, undefined, true);
    try {
      const message = await client.beta.messages.create(
        { ...(request as unknown as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming), betas: [FALLBACK_BETA], fallbacks: "default" },
        { signal, timeout: this.o.copyTimeoutMs ?? 90_000 });
      return readReply(message);
    } catch (err) {
      throw classify(err, signal);
    }
  }
}

function readReply(message: unknown): CopyReply {
  const m = message as Partial<Anthropic.Beta.Messages.BetaMessage> | null;
  // a 200 that is not a message (a captive portal, a proxy page): we cannot know what happened
  if (!m || typeof m !== "object" || !Array.isArray(m.content) || !m.usage || typeof m.stop_reason !== "string") throw new AnthropicProblemError("unexpected");
  const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
  const attempts = (m.usage.iterations ?? []).filter((i) => i.type === "message" || i.type === "fallback_message");
  let inputTokens = 0, outputTokens = 0;
  for (const u of attempts.length ? attempts : [m.usage]) {
    inputTokens += count(u.input_tokens) + count(u.cache_creation_input_tokens) + count(u.cache_read_input_tokens);
    outputTokens += count(u.output_tokens);
  }
  // check the stop reason before reading anything: a refusal may carry no usable content
  let text = "";
  if (m.stop_reason !== "refusal") {
    const blocks = m.content as { type: string; text?: string }[];
    const after = blocks.map((b) => b.type).lastIndexOf("fallback") + 1;
    text = blocks.slice(after).map((b) => (b.type === "text" ? b.text ?? "" : "")).join("");
  }
  return { stop: m.stop_reason, text, model: typeof m.model === "string" ? m.model.slice(0, 80) : "", inputTokens, outputTokens };
}

/** Turns an SDK failure into one of our problems. A cancelled job stays a cancellation. */
export function classify(err: unknown, signal?: AbortSignal): unknown {
  if (signal?.aborted) return signal.reason ?? err;
  if (err instanceof AnthropicProblemError || err instanceof APIUserAbortError) return err;
  if (err instanceof APIConnectionError) return new AnthropicProblemError("unavailable", undefined, undefined, neverConnected(err));      // includes timeouts
  if (err instanceof APIError) {
    const status = typeof err.status === "number" ? err.status : undefined;
    // an empty balance can also arrive as a plain 400; the wording is read here and goes no further
    if (err.type === "billing_error" || status === 402 || (status === 400 && /credit balance/i.test(err.message))) return new AnthropicProblemError("billing", status);
    if (status === 401) return new AnthropicProblemError("invalid_key", status);
    if (status === 403) return new AnthropicProblemError("forbidden", status);
    if (status === 429) return new AnthropicProblemError("rate_limit", status, retryAfter(err.headers?.get("retry-after")));
    if (status === 408 || status === 409 || (status !== undefined && status >= 500)) return new AnthropicProblemError("unavailable", status);
    return new AnthropicProblemError("unexpected", status);
  }
  return new AnthropicProblemError("unexpected");
}

function neverConnected(err: unknown): boolean {
  for (let e = err, depth = 0; e && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && NEVER_CONNECTED.has(code)) return true;
  }
  return false;
}

function retryAfter(value: string | null | undefined): number | undefined {
  const n = Number(value);
  return value && Number.isFinite(n) && n > 0 ? Math.min(Math.ceil(n), 3600) : undefined;
}
