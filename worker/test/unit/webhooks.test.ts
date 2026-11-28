import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CjClient } from "../../src/cj/client.js";
import { TokenManager } from "../../src/cj/token-manager.js";
import { ConfigError, resolveWebhookBaseUrl } from "../../src/config.js";
import type { ClaimedJob } from "../../src/db.js";
import { makeWebhookSync } from "../../src/jobs/webhook-sync.js";
import { CjLimiter } from "../../src/limits/rate-limiter.js";
import type { Outcome } from "../../src/runner.js";
import { processInbox } from "../../src/webhooks/inbox.js";
import { parseMessage, verifySignature } from "../../src/cj/webhook.js";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import { FakeClock, FakeDb, JOB, captureLogger, cjOnly } from "./helpers.js";

// The example CJ publishes with its signing rules (developers.cjdropshipping.com, "webhook").
const CJ_KEY = "123";
const CJ_BODY = '{"messageId":"123111","messageType":"INSERT","params":"123","type":"PRODUCT"}';
const CJ_SIGN = "AHxoGFMoS/4mZfJ5vFes5//Pz2QibFQhh3GlrTtnWpk=";
const signWith = (key: string, body: string) => createHmac("sha256", key).update(body, "utf8").digest("base64");

describe("verifySignature", () => {
  it("accepts CJ's published example", () => expect(verifySignature(CJ_KEY, CJ_BODY, CJ_SIGN)).toBe(true));
  it("rejects a changed body, another key, a truncated or empty signature, an empty key", () => {
    expect(verifySignature(CJ_KEY, CJ_BODY + " ", CJ_SIGN)).toBe(false);
    expect(verifySignature("124", CJ_BODY, CJ_SIGN)).toBe(false);
    expect(verifySignature(CJ_KEY, CJ_BODY, CJ_SIGN.slice(0, 20))).toBe(false);
    expect(verifySignature(CJ_KEY, CJ_BODY, "")).toBe(false);
    expect(verifySignature("", CJ_BODY, signWith("", CJ_BODY))).toBe(false);
  });
  it("signs the exact bytes, including non-ASCII text", () => {
    const body = '{"type":"PRODUCT","params":{"pid":"A","name":"Lámpara 灯"}}';
    expect(verifySignature("open-1", body, signWith("open-1", body))).toBe(true);
  });
});

describe("parseMessage", () => {
  it("PRODUCT -> pid; VARIANT -> vid, even with CJ's trailing comma", () => {
    expect(parseMessage('{"type":"PRODUCT","params":{"pid":"P-1"}}')).toEqual({ type: "PRODUCT", pids: ["P-1"], vids: [] });
    expect(parseMessage('{"messageId":"m","type":"VARIANT","params":{"vid":"V-1","variantName":"x",},}')).toEqual({ type: "VARIANT", pids: [], vids: ["V-1"] });
  });
  it("STOCK: params is keyed by variant id", () => {
    const body = JSON.stringify({ type: "STOCK", params: { "V-1": [{ vid: "V-1", countryCode: "US", storageNum: 3 }], "V-2": [{ vid: "V-2" }, { vid: "V-3" }] } });
    expect(parseMessage(body)!.vids.sort()).toEqual(["V-1", "V-2", "V-3"]);
  });
  it("other topics and strange shapes give no ids; unsafe ids are dropped; non-messages are null", () => {
    expect(parseMessage('{"type":"ORDER","params":{"pid":"P-1","vid":"V-1"}}')).toEqual({ type: "ORDER", pids: [], vids: [] });
    expect(parseMessage('{"type":"PRODUCT","params":"123"}')).toEqual({ type: "PRODUCT", pids: [], vids: [] });
    expect(parseMessage('{"type":"PRODUCT","params":{"pid":"../x y"}}')!.pids).toEqual([]);
    expect(parseMessage('{"type":"STOCK","params":{"openId":"abc"}}')!.vids).toEqual([]);
    for (const bad of ["", "nope", "[]", "null", '{"params":{}}']) expect(parseMessage(bad)).toBeNull();
  });
  it("caps how many ids one message can carry", () => {
    const params = Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`V${i}`, []]));
    expect(parseMessage(JSON.stringify({ type: "STOCK", params }))!.vids).toHaveLength(500);
  });
});

describe("processInbox", () => {
  it("rejects a message from a supplier it has no adapter for, even if it is signed the CJ way", async () => {
    const db = new FakeDb(); db.secrets.webhook_key = "open-CJUser9";
    const body = '{"type":"PRODUCT","params":{"pid":"P-1"}}';
    db.inbox = [{ id: "1", connectionId: "c1", provider: "nobody", sign: signWith("open-CJUser9", body), body }];
    expect(await processInbox(db, captureLogger().log, SUPPLIERS)).toEqual({ accepted: 0, rejected: 1, hinted: 0 });
  });
  const msg = (id: string, body: string, key = "open-CJUser9", connectionId = "c1", provider = "cj") => ({ id, connectionId, provider, sign: signWith(key, body), body });
  it("verifies, resolves every message, reads the key once per connection, and never logs a message or the key", async () => {
    const db = new FakeDb(); const lg = captureLogger();
    db.secrets.webhook_key = "open-CJUser9";
    const good = '{"type":"PRODUCT","params":{"pid":"P-1","productNameEn":"CANARY-PRODUCT-TEXT"}}';
    db.inbox = [msg("1", good), msg("2", good.replace("P-1", "P-2"), "forged-key"), msg("3", "not json")];
    expect(await processInbox(db, lg.log, SUPPLIERS)).toEqual({ accepted: 1, rejected: 2, hinted: 1 });
    expect(db.of("inboxResolve").map((c) => [c.args[0], c.args[1], c.args[2]])).toEqual([["1", true, ["P-1"]], ["2", false, []], ["3", false, []]]);
    expect(db.of("readSecret")).toHaveLength(1);
    expect(lg.text()).not.toMatch(/CANARY-PRODUCT-TEXT|open-CJUser9/);
  });
  it("without a stored key everything is rejected", async () => {
    const db = new FakeDb(); db.inbox = [msg("1", '{"type":"PRODUCT","params":{"pid":"P"}}')];
    expect(await processInbox(db, captureLogger().log, SUPPLIERS)).toEqual({ accepted: 0, rejected: 1, hinted: 0 });
  });
  it("one connection that fails does not block the others", async () => {
    const db = new FakeDb(); db.secrets.webhook_key = "open-CJUser9";
    const body = '{"type":"PRODUCT","params":{"pid":"P"}}';
    db.inbox = [msg("1", body, "open-CJUser9", "broken"), msg("2", body, "open-CJUser9", "fine")];
    const read = db.readSecret.bind(db);
    db.readSecret = async (c, k) => { if (c === "broken") throw new Error("not_assigned"); return read(c, k); };
    expect(await processInbox(db, captureLogger().log, SUPPLIERS)).toMatchObject({ accepted: 1 });
    expect(db.inbox.map((m) => m.id)).toEqual(["1"]);
  });
});

describe("WEBHOOK_BASE_URL", () => {
  it("must be public https; localhost only in test mode; no credentials or query", () => {
    expect(resolveWebhookBaseUrl(undefined, false)).toBeUndefined();
    expect(resolveWebhookBaseUrl("https://app.example.com/", false)).toBe("https://app.example.com");
    expect(resolveWebhookBaseUrl("http://localhost:3001", true)).toBe("http://localhost:3001");
    for (const bad of ["http://app.example.com", "http://localhost:3001", "https://u:p@app.example.com", "https://app.example.com/?a=1", "nope"]) {
      expect(() => resolveWebhookBaseUrl(bad, false)).toThrow(ConfigError);
    }
  });
});

let mock: MockCj;
beforeAll(async () => { mock = await startMockCj(0); });
afterAll(async () => { await mock.close(); });
beforeEach(() => mock.reset());

const USER = "CJUser9";
const BASE = "https://app.example.com";
const callbackUrl = (base: string, connectionId: string, token: string) => `${base}/api/webhooks/cj/${connectionId}/${token}`;
// verifying and reading an alert needs no client
const SUPPLIERS = cjOnly({} as CjClient);
function rig(over: { marker?: string; base?: string | null } = {}) {
  const db = new FakeDb(); const lg = captureLogger();
  db.secrets.api_key = `${USER}@api@${over.marker ?? "mockok"}abcdef0123456789`;
  const cj = new CjClient({ baseUrl: mock.url, limiter: new CjLimiter({ nodeRps: 100, authRps: 100, connRps: 100 }, new FakeClock()), timeoutMs: 1500, log: lg.log });
  const job: ClaimedJob = { ...JOB, kind: "webhook_sync" };
  const ac = new AbortController();
  const run = (): Promise<Outcome> => makeWebhookSync({ db, suppliers: cjOnly(cj), webhookBaseUrl: over.base === null ? undefined : (over.base ?? BASE) })({ job, signal: ac.signal, log: lg.log });
  return { db, lg, job, run, url: callbackUrl(BASE, job.connectionId, db.wh.pathToken) };
}
const pids = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `MOCK-${String(i + from).padStart(4, "0")}`);

describe("webhook_sync job against the mock CJ", () => {
  it("pending: registers ONLY the product and stock topics, then subscribes, 10 points per call", async () => {
    const r = rig();
    r.db.wh.toSubscribe = pids(3);
    expect(await r.run()).toEqual({ kind: "complete" });
    const a = mock.account(USER);
    expect(a.sets).toEqual([{ product: { type: "ENABLE", callbackUrls: [r.url] }, stock: { type: "ENABLE", callbackUrls: [r.url] } }]);
    expect(a.subscribed).toEqual(pids(3));
    expect(r.db.of("reserveBudget").map((c) => c.args.slice(1))).toEqual([[10, "subscribe"]]);
    expect(r.db.of("settleBudget").map((c) => c.args[2])).toEqual([10]);
    expect(r.db.of("webhookSyncSubscribed")[0]!.args.slice(1)).toEqual([pids(3), pids(3)]);
    expect(r.lg.text()).not.toContain(r.db.wh.pathToken);          // the callback address is a secret
  });
  it("records what CJ refused", async () => {
    const r = rig({ marker: "mocksubrefuse" });
    r.db.wh.state = "on"; r.db.wh.toSubscribe = ["MOCK-0013", "MOCK-0014"];
    await r.run();
    expect(r.db.of("webhookSyncSubscribed")[0]!.args.slice(1)).toEqual([["MOCK-0013", "MOCK-0014"], ["MOCK-0014"]]);
    expect(mock.account(USER).sets).toEqual([]);                    // already on: no re-registration
  });
  it("a connection that is not active gets no CJ call at all", async () => {
    const r = rig();
    r.db.wh.connStatus = "invalid_credentials"; r.db.wh.toSubscribe = pids(2);
    expect(await r.run()).toMatchObject({ kind: "fail", code: "connection_not_active", retryable: false });
    expect(mock.account(USER).sets).toEqual([]);
    expect(mock.account(USER).subscribeCalls).toEqual([]);
    expect(r.db.of("readSecret")).toHaveLength(0);
    expect(r.db.of("reserveBudget")).toHaveLength(0);
  });
  it("a run that finds the connection waiting for CJ reopens it and carries on", async () => {
    const r = rig();
    r.db.wh.state = "on"; r.db.wh.connStatus = "waiting_capacity"; r.db.wh.toSubscribe = pids(2);
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("reopen")).toHaveLength(1);
    expect(mock.account(USER).subscribed).toEqual(pids(2));
  });
  it("ids CJ reports that were never asked for are ignored", async () => {
    const cj = new CjClient({ baseUrl: "https://cj.invalid", limiter: new CjLimiter({ nodeRps: 100, authRps: 100, connRps: 100 }, new FakeClock()), timeoutMs: 1500, log: captureLogger().log,
      fetch: (async () => new Response(JSON.stringify({ code: 200, result: true, success: true, message: "Success", data: { successProductIds: ["MOCK-0001", "SOMEONE-ELSE"], failProductIds: [], subscribeAll: false }, requestId: "r" }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch });
    expect((await cj.subscribeProducts("c1", "t", ["MOCK-0001"])).accepted).toEqual(["MOCK-0001"]);
  });
  it("a CJ limit error is a refusal of the whole batch: not charged, not retried now", async () => {
    const r = rig({ marker: "mocksublimit" });
    r.db.wh.state = "on"; r.db.wh.toSubscribe = pids(2);
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(r.db.of("releaseReservation")).toHaveLength(1);
    expect(r.db.of("settleBudget")).toHaveLength(0);
    expect(r.db.of("webhookSyncSubscribed")[0]!.args.slice(1)).toEqual([pids(2), []]);
    expect(r.db.of("setStatus")).toHaveLength(0);
  });
  it("disabling: cancels FIRST (with the address), unsubscribes everything, then off", async () => {
    const r = rig();
    r.db.wh.state = "disabling"; r.db.wh.toUnsubscribe = pids(2);
    expect(await r.run()).toEqual({ kind: "complete" });
    const a = mock.account(USER);
    expect(a.sets).toEqual([{ product: { type: "CANCEL", callbackUrls: [r.url] }, stock: { type: "CANCEL", callbackUrls: [r.url] } }]);
    expect(a.unsubscribeCalls).toEqual([pids(2)]);
    expect(r.db.of("webhookSyncDisabled")).toHaveLength(1);
  });
  it("on: unsubscribes untracked products before subscribing new ones", async () => {
    const r = rig();
    r.db.wh.state = "on"; r.db.wh.toUnsubscribe = pids(1); r.db.wh.toSubscribe = pids(1, 5);
    await r.run();
    expect(r.db.of("reserveBudget").map((c) => c.args[2])).toEqual(["unsubscribe", "subscribe"]);
  });
  it("no budget: stops with budget_exceeded and makes no paid call", async () => {
    const r = rig();
    r.db.budgetLeft = 0; r.db.wh.toSubscribe = pids(3);
    expect(await r.run()).toMatchObject({ kind: "fail", code: "budget_exceeded", retryable: false });
    expect(mock.account(USER).subscribeCalls).toEqual([]);
    expect(r.db.wh.state).toBe("on");                               // registration is free and already done
  });
  it("no public address configured: fails without calling CJ", async () => {
    const r = rig({ base: null });
    expect(await r.run()).toMatchObject({ kind: "fail", code: "webhook_url_missing", retryable: false });
    expect(mock.stats().calls).toHaveLength(0);
  });
  it("a refused address is terminal and does not mark the connection as broken", async () => {
    const r = rig({ marker: "mockwebhookbad" });
    expect(await r.run()).toMatchObject({ kind: "fail", code: "supplier_rejected_webhook", retryable: false });
    expect(r.db.of("setStatus")).toHaveLength(0);
    expect(r.db.wh.state).toBe("pending");
  });
  it("CJ unavailable: normal retry", async () => {
    const r = rig({ marker: "mockwebhook503" });
    expect(await r.run()).toMatchObject({ kind: "fail", code: "supplier_unavailable", retryable: true });
  });
  it("turned off meanwhile: nothing to do, nothing sent", async () => {
    const r = rig();
    r.db.wh.state = "off";
    expect(await r.run()).toEqual({ kind: "complete" });
    expect(mock.stats().calls).toHaveLength(0);
  });
});
