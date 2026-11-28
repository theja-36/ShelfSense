import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AnthropicGateway, AnthropicProblemError, surelyNotBilled } from "../../src/anthropic/client.js";
import { checkDraft, COUNTERFEIT_PHRASE, TRADEMARKS, type FlagCode } from "../../src/copy/checks.js";
import { buildCopyRequest, COPY_MAX_REQUEST_BYTES, COPY_MAX_TOKENS, PRICE_MICRO, readDraft, type Draft, type Facts } from "../../src/copy/prompt.js";
import type { CopyResult } from "../../src/db.js";
import { makeWriteCopy } from "../../src/jobs/write-copy.js";
import { clearRegisteredSecrets, redactText } from "../../src/redact.js";
import { startMockAnthropic, type MockAnthropic } from "../mock-anthropic/server.js";
import { captureLogger, FakeDb, JOB } from "./helpers.js";

let mock: MockAnthropic;
beforeAll(async () => { mock = await startMockAnthropic(0); });
afterAll(async () => { await mock.close(); });
beforeEach(() => { mock.reset(); clearRegisteredSecrets(); });

const key = (marker: string) => `sk-ant-api03-${marker}-COPYKEY0123456789abcdef`;
const gateway = (over: Partial<{ baseUrl: string | undefined; copyTimeoutMs: number }> = {}) => new AnthropicGateway({ baseUrl: mock.url, timeoutMs: 800, copyTimeoutMs: 3000, ...over });
const FACTS: Facts = { title: "Folding Desk Lamp", category: "Home > Lamps", options: ["Black", "White"], weightGrams: 320, sizeCm: [12.5, 8, 4] };
const go = () => new AbortController().signal;

describe("what is sent", () => {
  it("is Sonnet 5.5 at low effort with a fixed answer shape, and only the five facts", () => {
    const { request } = buildCopyRequest({ ...FACTS, supplier: "SECRETSUPPLIER", description: "SUPPLIERTEXT", sku: "SECRETSKU" });
    expect(request.model).toBe("claude-sonnet-5-5");
    expect(request.max_tokens).toBe(COPY_MAX_TOKENS);
    expect(request.output_config.effort).toBe("low");
    expect(request.output_config.format.type).toBe("json_schema");
    expect(JSON.stringify(request)).not.toMatch(/SECRET|SUPPLIERTEXT/);
    expect(request.messages).toHaveLength(1);
    expect(JSON.parse(request.messages[0]!.content.replace("Product facts:\n", ""))).toEqual(
      { title: "Folding Desk Lamp", category: "Home > Lamps", options: ["Black", "White"], weight_grams: 320, size_cm: { length: 12.5, width: 8, height: 4 } });
    // none of these are accepted by this model
    for (const k of ["temperature", "top_p", "top_k", "thinking", "tool_choice"]) expect(Object.keys(request)).not.toContain(k);
  });
  it("leaves out what is unknown instead of saying so", () => {
    const { request } = buildCopyRequest({ title: "Clip", category: "", options: [], weightGrams: null, sizeCm: null });
    expect(JSON.parse(request.messages[0]!.content.replace("Product facts:\n", ""))).toEqual({ title: "Clip" });
  });
  it("stays under the size cap even for the longest facts the database can send, and the cap fits the amount held", () => {
    const wide = "灯".repeat(300);
    const { request } = buildCopyRequest({ title: wide, category: wide.slice(0, 200), options: Array.from({ length: 30 }, (_, i) => `${i}${"色".repeat(58)}`), weightGrams: 99999.99, sizeCm: [9999.9, 9999.9, 9999.9] });
    expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThanOrEqual(COPY_MAX_REQUEST_BYTES);
    // reserve in the migration: 150,000 millionths of a dollar. Two attempts of (16,000 in, max_tokens out) must fit in it.
    expect(COPY_MAX_REQUEST_BYTES).toBeLessThan(16_000);
    expect(2 * (16_000 * PRICE_MICRO.input + COPY_MAX_TOKENS * PRICE_MICRO.output)).toBeLessThanOrEqual(150_000);
    expect(readFileSync(new URL("../../../web/supabase/migrations/20261127000015_s8b_claude_copy.sql", import.meta.url), "utf8")).toContain("select 150000::bigint");
  });

  it("goes out once, with the key, our beta header and nothing from the environment", async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { ANTHROPIC_API_KEY: "sk-ant-api03-PLATFORM", ANTHROPIC_BASE_URL: "http://127.0.0.1:1", ANTHROPIC_CUSTOM_HEADERS: "anthropic-beta: something-else\nx-extra: leaked", ANTHROPIC_LOG: "debug" });
    try { await gateway().writeCopy(key("ok"), buildCopyRequest(FACTS).request, go()); }
    finally { process.env = saved; }
    expect(mock.calls()).toHaveLength(1);
    const call = mock.calls()[0]!;
    expect([call.method, call.path, call.beta]).toEqual(["POST", "/v1/messages", "server-side-fallback-2026-07-01"]);
    expect(call.headers).not.toContain("x-extra");
    expect(call.headers).not.toContain("authorization");
    expect(call.headers.filter((h) => h.startsWith("x-stainless"))).toEqual([]);
    expect(call.body!.fallbacks).toBe("default");
    expect(call.body!.betas).toBeUndefined();
  });
  it("is not sent at all when it is too large", async () => {
    const { request } = buildCopyRequest(FACTS);
    const err = await gateway().writeCopy(key("ok"), { ...request, system: "x".repeat(COPY_MAX_REQUEST_BYTES) }, go()).catch((e: unknown) => e as AnthropicProblemError);
    expect(err).toMatchObject({ problem: "too_large", neverSent: true });
    expect(mock.calls()).toHaveLength(0);
  });
});

describe("the writing job", () => {
  const run = async (marker: string, over: { db?: FakeDb; signal?: AbortSignal; baseUrl?: string | undefined; copyTimeoutMs?: number } = {}) => {
    const db = over.db ?? new FakeDb();
    db.aiKey = db.aiKey ?? key(marker);
    const logs = captureLogger();
    const handler = makeWriteCopy({ db, anthropic: gateway({ ...("baseUrl" in over ? { baseUrl: over.baseUrl } : {}), ...(over.copyTimeoutMs ? { copyTimeoutMs: over.copyTimeoutMs } : {}) }) });
    const outcome = await handler({ job: { ...JOB, kind: "ai_copy", params: { _provider: "anthropic", product_id: "P1", provider: "cj" } }, signal: over.signal ?? go(), log: logs.log });
    return { db, outcome, logs };
  };
  const finished = (db: FakeDb) => db.of("aiCopyFinish")[0]!.args[1] as CopyResult;
  const fns = (db: FakeDb) => db.calls.map((c) => c.fn);

  it("asks for the go-ahead before sending, then saves the draft with its cost", async () => {
    const { db, outcome, logs } = await run("ok");
    expect(logs.text()).toContain('"usageIn":900,"usageOut":600');
    expect(outcome).toEqual({ kind: "complete" });
    expect(fns(db)).toEqual(["readAiKey", "aiCopyBegin", "aiCopyFinish"]);
    expect(finished(db)).toMatchObject({ outcome: "ok", inputTokens: 900, outputTokens: 600, model: "claude-sonnet-5-5", flags: [] });
    const draft = finished(db).content as Draft;
    expect(draft.title).toBe("Folding Desk Lamp");
    expect(draft.bullets).toContain("Weight: 320 g");
    expect(redactText(`x ${key("ok")} y`)).toBe("x [redacted] y");
  });
  it("sends nothing without the go-ahead", async () => {
    for (const [state, code] of [["already_sent", "interrupted"], ["gone", "product_unavailable"]] as const) {
      const db = new FakeDb();
      db.copyBegin = { state };
      const { outcome } = await run("ok", { db });
      expect(outcome, state).toMatchObject({ kind: "fail", code, retryable: false });
      expect(db.of("aiCopyFinish")).toHaveLength(0);
    }
    expect(mock.calls()).toHaveLength(0);
  });
  it("never reads text from a declined answer, even when some arrived", async () => {
    const partial = { type: "message", id: "msg_1", role: "assistant", model: "claude-sonnet-5-5", stop_reason: "refusal", content: [{ type: "text", text: "PARTIALTEXT" }], usage: { input_tokens: 500, output_tokens: 3 } };
    const client = new AnthropicGateway({ baseUrl: mock.url, timeoutMs: 800, fetch: async () => new Response(JSON.stringify(partial), { status: 200, headers: { "content-type": "application/json" } }) });
    expect(await client.writeCopy(key("ok"), buildCopyRequest(FACTS).request, go())).toMatchObject({ stop: "refusal", text: "", inputTokens: 500, outputTokens: 3 });
  });
  it("counts both attempts when a backup model wrote it", async () => {
    const { db } = await run("mockfallback");
    expect(finished(db)).toMatchObject({ outcome: "ok", inputTokens: 1600, outputTokens: 600, model: "claude-sonnet-5" });
  });
  it("records what a refusal, a cut-off or an unusable answer cost, and keeps no draft", async () => {
    for (const [marker, code, input, output] of [["mockrefuse", "refused", 500, 3], ["mocktrunc", "truncated", 900, 4000], ["mockjunk", "unreadable", 900, 20]] as const) {
      const { db, outcome } = await run(marker);
      expect(outcome, marker).toMatchObject({ kind: "fail", code, retryable: false });
      expect(finished(db), marker).toMatchObject({ outcome: code, content: null, flags: null, inputTokens: input, outputTokens: output });
    }
    expect(mock.calls()).toHaveLength(3);
  });
  it("saves a draft with claims, with its warnings", async () => {
    const { db, outcome } = await run("mockclaims");
    expect(outcome).toEqual({ kind: "complete" });
    const codes = new Set((finished(db).flags as { code: FlagCode }[]).map((f) => f.code));
    for (const c of ["popularity", "safety", "shipping", "returns", "health", "link", "markup", "brand", "number"] as const) expect(codes, c).toContain(c);
  });
  it("a rejected or unpaid key: nothing billed, the connection says why, no retry", async () => {
    for (const [marker, code, status] of [["mockrejectwrite", "invalid_credentials", "invalid_credentials"], ["mockforbidden", "permission_denied", "invalid_credentials"], ["mockbilling", "billing", "error"], ["mockbroke", "billing", "error"]] as const) {
      const { db, outcome } = await run(marker);
      expect(outcome, marker).toMatchObject({ kind: "fail", code, retryable: false });
      expect(db.of("aiCopyNotBilled")[0]!.args[1], marker).toBe(code);
      expect(db.of("setStatus")[0]!.args[1], marker).toBe(status);
      expect(JSON.stringify(db.calls) + JSON.stringify(outcome), marker).not.toContain("COPYKEY");
      expect(JSON.stringify(db.calls), marker).not.toContain("credit balance");
    }
  });
  it("busy or rate limited: taken back and tried later, without using the one attempt", async () => {
    for (const [marker, code, wait] of [["mockwait", "rate_limit", 1], ["mock529", "anthropic_unavailable", 30]] as const) {
      const { db, outcome } = await run(marker);
      expect(outcome, marker).toMatchObject({ kind: "fail", code, retryable: true, burnAttempt: false, retryInSeconds: wait });
      expect(fns(db), marker).toEqual(["readAiKey", "aiCopyBegin", "aiCopyUnsent"]);
    }
    expect(mock.calls()).toHaveLength(2);
  });
  it("a server that could not be reached at all is also just tried later", async () => {
    const gone = await startMockAnthropic(0);
    await gone.close();                                 // nothing listens there now: the connection is refused
    const { db, outcome } = await run("ok", { baseUrl: gone.url });
    expect(outcome).toMatchObject({ kind: "fail", code: "anthropic_unavailable", retryable: true });
    expect(fns(db)).toContain("aiCopyUnsent");
  });
  it("no known answer: never retried, and never marked free", async () => {
    for (const marker of ["mock500", "mockcut", "mockhtml", "mockredirect", "mockhangwrite"]) {
      mock.reset();
      const { db, outcome } = await run(marker, { copyTimeoutMs: 300 });
      expect(outcome, marker).toMatchObject({ kind: "fail", code: "no_answer", retryable: false });
      expect(fns(db), marker).toEqual(["readAiKey", "aiCopyBegin"]);
      expect(mock.calls().length, marker).toBe(1);
    }
  });
  it("a cancelled job stays cancelled and is not marked free", async () => {
    const ac = new AbortController();
    const why = new Error("job_cancelled");
    setTimeout(() => ac.abort(why), 80);
    const db = new FakeDb();
    await expect(run("mockhangwrite", { db, signal: ac.signal })).rejects.toBe(why);
    expect(db.calls.map((c) => c.fn)).toEqual(["readAiKey", "aiCopyBegin"]);
  });
  it("with no destination or no key, nothing is billed", async () => {
    const off = await run("ok", { baseUrl: undefined });
    expect(off.outcome).toMatchObject({ kind: "fail", code: "not_configured" });
    expect(off.db.of("aiCopyNotBilled")[0]!.args[1]).toBe("not_configured");
    const db = new FakeDb();
    const logs = captureLogger();
    const outcome = await makeWriteCopy({ db, anthropic: gateway() })({ job: { ...JOB, kind: "ai_copy" }, signal: go(), log: logs.log });
    expect(outcome).toMatchObject({ kind: "fail", code: "no_secret" });
    expect(db.calls.map((c) => c.fn)).toEqual(["readAiKey", "aiCopyNotBilled", "setStatus"]);
    expect(mock.calls()).toHaveLength(0);
  });
  it("the log never has the key or the listing", async () => {
    const { logs } = await run("ok");
    expect(logs.text()).toContain("copy written");
    expect(logs.text()).not.toContain("COPYKEY");
    expect(logs.text()).not.toContain("Desk Lamp");
  });
});

describe("only surely-free failures are called free", () => {
  it("by status", () => {
    const p = (status?: number, neverSent = false) => surelyNotBilled(new AnthropicProblemError("unexpected", status, undefined, neverSent));
    for (const s of [400, 401, 402, 403, 404, 413, 429, 529]) expect(p(s), String(s)).toBe(true);
    for (const s of [undefined, 200, 408, 409, 500, 502, 503, 504]) expect(p(s), String(s)).toBe(false);
    expect(p(undefined, true)).toBe(true);
  });
});

describe("content checks", () => {
  const clean: Draft = { audience: "People with small desks.", title: "Folding Desk Lamp", paragraphs: ["A lamp that folds flat when you want the space back."], bullets: ["Black or White", "Weight: 320 g", "Size: 12.5 x 8 x 4 cm"], searchTitle: "Folding Desk Lamp", searchDescription: "A folding lamp for a desk or shelf.", tags: ["lamp", "desk"], imageAlt: "Folding desk lamp" };
  const codes = (text: string, field: keyof Draft = "paragraphs") =>
    checkDraft({ ...clean, [field]: Array.isArray(clean[field]) ? [text] : text } as Draft, FACTS).map((f) => f.code);
  it("pass plain statements of the facts", () => {
    expect(checkDraft(clean, FACTS)).toEqual([]);
    expect(codes("It weighs 320 g and measures 12,5 by 8 by 4 cm.")).toEqual([]);
    // words that merely contain a listed word
    for (const ok of ["A shipwright's lamp", "An unsafety-themed print", "A treatise on light", "The returning shape", "Safekeeping tray", "A cheaper-looking finish"]) {
      expect(codes(ok).filter((c) => c !== "safety"), ok).toEqual([]);
    }
  });
  it("flag each kind of unsupported statement", () => {
    const cases: [FlagCode, string[]][] = [
      ["shipping", ["Free shipping", "Fast delivery", "In stock now", "Ships from the US", "Arrives quickly", "With tracking"]],
      ["returns", ["Easy returns", "A 2 year warranty", "Money-back guarantee", "Full refund"]],
      ["safety", ["BPA free", "Safe for kids", "FDA approved", "Waterproof design", "Non-toxic finish", "Certified quality", "Eco-friendly"]],
      ["health", ["Relieves neck pain", "A healthy choice", "Therapeutic light", "Helps with anxiety", "Posture correcting"]],
      ["popularity", ["A best seller", "Trending now", "Loved by thousands", "Five-star reviews", "Limited stock", "50% off", "The #1 lamp", "Only $9"]],
      ["link", ["See www.shop.example", "https://example.com", "Visit mystore.com", "mail me@example"]],
      ["markup", ["<b>bold</b>", "**bold**", "[here](x)", "=SUM(A1)", "a `code` bit", "caf&eacute; light"]],
      ["brand", ["Fits your iPhone", "A Dyson-style fan", "Compatible with many things", "Lego lamp"]],
    ];
    for (const [code, texts] of cases) for (const t of texts) expect(codes(t), t).toContain(code);
  });
  it("flag numbers that are not in the facts", () => {
    for (const t of ["Holds 5 kg", "Weight: 0.32 kg", "Set of 2", "Lasts 10,000 hours", "Holds ５ pens"]) expect(codes(t), t).toContain("number");
  });
  it("look at every published field", () => {
    for (const field of ["title", "paragraphs", "bullets", "searchTitle", "searchDescription", "tags", "imageAlt"] as const) expect(codes("Free shipping", field), field).toContain("shipping");
    expect(codes("Free shipping", "audience")).toEqual([]);
    expect(codes("see www.example.com", "audience")).toEqual(["link"]);
  });
  it("use the same brand lists as the web app", () => {
    const web = readFileSync(new URL("../../../web/src/lib/scoring.ts", import.meta.url), "utf8");
    expect(web).toContain(`TRADEMARKS = ${TRADEMARKS}`);
    expect(web).toContain(`COUNTERFEIT_PHRASE = ${COUNTERFEIT_PHRASE}`);
  });
});

describe("reading the answer", () => {
  const reply = { audience: "a", title: "  A\u0000 title ​ here ", paragraphs: ["one", "", "two", "three", "four"], bullets: [], search_title: "t".repeat(200), search_description: "d", tags: ["Desk, Lamp", "desk  lamp", "x"], image_alt: "i" };
  it("cleans, shortens and limits what is stored", () => {
    const d = readDraft(JSON.stringify(reply))!;
    expect(d.title).toBe("A title here");
    expect(d.paragraphs).toEqual(["one", "two", "three"]);
    expect(d.searchTitle.length).toBe(70);
    expect(d.tags).toEqual(["desk lamp", "x"]);
  });
  it("refuses anything incomplete", () => {
    for (const bad of ["nope", "{}", "[]", "null", JSON.stringify({ ...reply, title: "  " }), JSON.stringify({ ...reply, paragraphs: [] }), JSON.stringify({ ...reply, tags: "desk" })]) expect(readDraft(bad), bad).toBeNull();
  });
});
