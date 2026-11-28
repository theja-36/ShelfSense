import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AnthropicGateway, AnthropicProblemError, classify } from "../../src/anthropic/client.js";
import { validateByProvider } from "../../src/app.js";
import type { SupplierAdapter } from "../../src/suppliers/contract.js";
import { forSupplier, supplierSet } from "../../src/suppliers/set.js";
import { ConfigError, loadConfig, REAL_ANTHROPIC_BASE_URL, resolveAnthropicBaseUrl } from "../../src/config.js";
import { makeValidateAnthropic } from "../../src/jobs/validate-anthropic.js";
import { clearRegisteredSecrets, redactText } from "../../src/redact.js";
import type { Handler } from "../../src/runner.js";
import { startMockAnthropic, type MockAnthropic } from "../mock-anthropic/server.js";
import { captureLogger, FakeDb, JOB } from "./helpers.js";

let mock: MockAnthropic;
beforeAll(async () => { mock = await startMockAnthropic(0); });
afterAll(async () => { await mock.close(); });
beforeEach(() => { mock.reset(); clearRegisteredSecrets(); });

const key = (marker: string) => `sk-ant-api03-${marker}-UNITKEY0123456789abcdef`;
const gateway = (over: Partial<{ baseUrl: string | undefined; timeoutMs: number }> = {}) => new AnthropicGateway({ baseUrl: mock.url, timeoutMs: 800, ...over });
const problemOf = async (marker: string, g = gateway()) => {
  try { await g.checkKey(key(marker), new AbortController().signal); return "ok"; }
  catch (err) { expect(err).toBeInstanceOf(AnthropicProblemError); return (err as AnthropicProblemError).problem; }
};

describe("where the key may be sent", () => {
  it("is the real API or, in test mode, localhost; anything else refuses to start", () => {
    expect(resolveAnthropicBaseUrl(undefined, false)).toBe(REAL_ANTHROPIC_BASE_URL);
    expect(resolveAnthropicBaseUrl("https://api.anthropic.com/", false)).toBe(REAL_ANTHROPIC_BASE_URL);
    expect(resolveAnthropicBaseUrl("http://127.0.0.1:8898", true)).toBe("http://127.0.0.1:8898");
    for (const bad of ["http://api.anthropic.com", "https://api.anthropic.com/v2", "https://api.anthropic.com.evil.example", "https://evil.example", "https://user:pw@api.anthropic.com", "https://api.anthropic.com?x=1", "nonsense"])
      expect(() => resolveAnthropicBaseUrl(bad, true), bad).toThrow(ConfigError);
    expect(() => resolveAnthropicBaseUrl("http://127.0.0.1:8898", false)).toThrow(ConfigError);
  });
  it("is nowhere at all in test mode without a mock", () => {
    expect(resolveAnthropicBaseUrl(undefined, true)).toBeUndefined();
    const env = { DATABASE_URL: "postgres://x@127.0.0.1/db", WORKER_FINGERPRINT_PEPPER: "p".repeat(32) };
    expect(loadConfig({ ...env, ALLOW_TEST_CJ_BASE_URL: "1" }).anthropicBaseUrl).toBeUndefined();
    expect(loadConfig({ ...env, NODE_ENV: "test" }).anthropicBaseUrl).toBeUndefined();
    expect(loadConfig(env).anthropicBaseUrl).toBe(REAL_ANTHROPIC_BASE_URL);
    // the variable developer tools set is not ours
    expect(loadConfig({ ...env, ANTHROPIC_BASE_URL: "https://proxy.example" }).anthropicBaseUrl).toBe(REAL_ANTHROPIC_BASE_URL);
  });
  it("with no destination, nothing is sent", async () => {
    expect(await problemOf("ok", gateway({ baseUrl: undefined }))).toBe("not_configured");
    expect(mock.calls()).toHaveLength(0);
  });
});

describe("the free key check", () => {
  it("is one GET of the model list, with the key and nothing else of ours or the environment's", async () => {
    const saved = { ...process.env };
    Object.assign(process.env, {
      ANTHROPIC_API_KEY: "sk-ant-api03-PLATFORMKEYMUSTNOTBEUSED", ANTHROPIC_AUTH_TOKEN: "env-token", ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
      ANTHROPIC_CUSTOM_HEADERS: "x-extra: leaked\nx-api-key: sk-ant-api03-OVERRIDE\nauthorization: Bearer nope", ANTHROPIC_LOG: "debug",
    });
    try {
      let sent = "";
      const g = new AnthropicGateway({ baseUrl: mock.url, timeoutMs: 800, fetch: (u, i) => { sent = new Headers(i?.headers).get("x-api-key") ?? ""; return fetch(u, i); } });
      await g.checkKey(key("ok"), new AbortController().signal);
      expect(sent).toBe(key("ok"));
    } finally { process.env = saved; }
    expect(mock.calls()).toHaveLength(1);
    const call = mock.calls()[0]!;
    expect([call.method, call.path, call.version]).toEqual(["GET", "/v1/models", "2023-06-01"]);
    expect(call.headers).toContain("x-api-key");
    expect(call.headers).not.toContain("authorization");
    expect(call.headers).not.toContain("x-extra");
    expect(call.headers.filter((h) => h.startsWith("x-stainless"))).toEqual([]);
  });
  it("names each refusal, without retrying", async () => {
    for (const [marker, problem] of [["mockrevoked", "invalid_key"], ["mockforbidden", "forbidden"], ["mockbilling", "billing"], ["mock529", "unavailable"], ["mock429", "rate_limit"], ["mockhtml", "unexpected"]] as const) {
      mock.reset();
      expect(await problemOf(marker), marker).toBe(problem);
      expect(mock.calls().length, marker).toBe(1);
    }
  });
  it("a silent server is 'unavailable' after the timeout, once", async () => {
    expect(await problemOf("mockhang", gateway({ timeoutMs: 200 }))).toBe("unavailable");
    expect(mock.calls()).toHaveLength(1);
  });
  it("does not follow a redirect with the key", async () => {
    expect(await problemOf("mockredirect")).toBe("unavailable");
    expect(mock.calls().map((c) => c.path)).toEqual(["/v1/models"]);
  });
  it("passes on how long to wait, within limits", async () => {
    try { await gateway().checkKey(key("mock429"), new AbortController().signal); expect.unreachable(); }
    catch (err) { expect((err as AnthropicProblemError).retryAfterSec).toBe(1); }
  });
  it("a cancelled job stays cancelled instead of looking like an outage", async () => {
    const ac = new AbortController();
    const why = new Error("job_cancelled");
    const p = gateway({ timeoutMs: 5000 }).checkKey(key("mockhang"), ac.signal);
    setTimeout(() => ac.abort(why), 50);
    await expect(p).rejects.toBe(why);
    expect(classify(new Error("x"))).toBeInstanceOf(AnthropicProblemError);
  });
  it("an error never carries Anthropic's words", async () => {
    try { await gateway().checkKey(key("mockrevoked"), new AbortController().signal); expect.unreachable(); }
    catch (err) { expect(String((err as Error).message) + JSON.stringify(err) + String((err as Error).stack)).not.toContain("UNITKEY"); }
  });
});

describe("the validate job for an Anthropic connection", () => {
  const run = async (marker: string | null) => {
    const db = new FakeDb();
    db.aiKey = marker === null ? null : key(marker);
    const { log } = captureLogger();
    const handler = makeValidateAnthropic({ db, anthropic: gateway({ timeoutMs: 200 }) });
    const outcome = await handler({ job: { ...JOB, params: { _provider: "anthropic" } }, signal: new AbortController().signal, log });
    return { db, outcome };
  };
  it("success marks the connection active, with no expiry, and touches no CJ state", async () => {
    const { db, outcome } = await run("ok");
    expect(outcome).toEqual({ kind: "complete" });
    expect(db.calls.map((c) => c.fn)).toEqual(["readAiKey", "markActive"]);
    expect(db.of("markActive")[0]!.args.slice(1)).toEqual([undefined, undefined]);
    expect(redactText(`x ${key("ok")} y`)).toBe("x [redacted] y");
  });
  it("a rejected, forbidden or unpaid key ends the job with a fixed sentence", async () => {
    for (const [marker, status, code] of [["mockrevoked", "invalid_credentials", "invalid_credentials"], ["mockforbidden", "invalid_credentials", "permission_denied"], ["mockbilling", "error", "billing"], ["mockhtml", "error", "unexpected_response"]] as const) {
      const { db, outcome } = await run(marker);
      expect(outcome, marker).toMatchObject({ kind: "fail", code, retryable: false });
      expect(db.of("setStatus")[0]!.args.slice(1, 3), marker).toEqual([status, code]);
      expect(JSON.stringify(db.calls), marker).not.toContain("UNITKEY");
      expect(db.of("markActive")).toHaveLength(0);
    }
  });
  it("an outage is retried and counted; a rate limit is waited out without counting", async () => {
    expect((await run("mock529")).outcome).toMatchObject({ kind: "fail", code: "anthropic_unavailable", retryable: true, burnAttempt: true });
    const limited = await run("mock429");
    expect(limited.outcome).toMatchObject({ kind: "fail", code: "rate_limit", retryable: true, burnAttempt: false, retryInSeconds: 1 });
    expect(limited.db.of("setStatus")).toHaveLength(0);
  });
  it("a missing key says so", async () => {
    const { db, outcome } = await run(null);
    expect(outcome).toMatchObject({ kind: "fail", code: "no_secret", retryable: false });
    expect(db.of("setStatus")[0]!.args[2]).toBe("no_secret");
  });
});

describe("which check runs", () => {
  const seen: string[] = [];
  const h = (name: string): Handler => async () => { seen.push(name); return { kind: "complete" }; };
  const suppliers = supplierSet([{ key: "cj" } as SupplierAdapter]);
  const handler = validateByProvider({ supplier: forSupplier(suppliers, (_supplier, ctx) => h("cj")(ctx)), anthropic: h("anthropic") });
  const ctx = (params: Record<string, unknown>) => ({ job: { ...JOB, params }, signal: new AbortController().signal, log: captureLogger().log });
  it("follows the provider the database names, and refuses one it does not know", async () => {
    await handler(ctx({ _provider: "cj" }));
    await handler(ctx({ _provider: "anthropic" }));
    expect(seen).toEqual(["cj", "anthropic"]);
    expect(await handler(ctx({ _provider: "openai" }))).toMatchObject({ kind: "fail", code: "unsupported_provider" });
    expect(seen).toHaveLength(2);
  });
});
