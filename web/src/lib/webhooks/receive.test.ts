import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_WEBHOOK_BYTES, readBodyText, receiveCjWebhook, type WebhookMessage } from "./receive";

const SIGN = "AHxoGFMoS/4mZfJ5vFes5//Pz2QibFQhh3GlrTtnWpk=";
const TOKEN = "a".repeat(36);
let n = 0;
const conn = () => `3f2b8c1e-9a4d-4e7b-8c21-${String(++n).padStart(12, "0")}`;   // a new connection per test: the limiter is per connection
const post = (body: BodyInit | null, headers: Record<string, string> = { sign: SIGN }) => new Request("http://test.local/hook", { method: "POST", headers, body });

async function receive(req: Request, params = { connectionId: conn(), token: TOKEN }) {
  const stored: WebhookMessage[] = [];
  const res = await receiveCjWebhook(req, params, async (m) => { stored.push(m); });
  return { res, stored };
}

test("a well-formed alert is stored byte for byte with its signature and answered 200", async () => {
  const body = '﻿{ "messageId":"1", "type":"PRODUCT", "params":{"pid":"é-1",} }\r\n';
  const { res, stored } = await receive(post(body));
  assert.equal(res.status, 200);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].body, body);
  assert.equal(Buffer.from(stored[0].body, "utf8").equals(Buffer.from(body, "utf8")), true);
  assert.equal(stored[0].sign, SIGN);
});

test("anything malformed is answered 200 with an empty body and never stored", async () => {
  const ok = { connectionId: conn(), token: TOKEN };
  const cases: [string, Promise<{ res: Response; stored: WebhookMessage[] }>][] = [
    ["no signature", receive(post("{}", {}), ok)],
    ["bad signature", receive(post("{}", { sign: "abc" }), ok)],
    ["bad connection id", receive(post("{}"), { connectionId: "1", token: TOKEN })],
    ["bad token", receive(post("{}"), { ...ok, token: "A".repeat(36) })],
    ["empty body", receive(post(""), ok)],
    ["no body", receive(post(null), ok)],
    ["not utf-8", receive(post(new Uint8Array([0x7b, 0xff, 0x7d])), ok)],
    ["too large", receive(post("x".repeat(MAX_WEBHOOK_BYTES + 1)), ok)],
  ];
  for (const [name, p] of cases) {
    const { res, stored } = await p;
    assert.equal(res.status, 200, name);
    assert.equal(await res.text(), "", name);
    assert.equal(stored.length, 0, name);
  }
});

test("the size limit holds when the sender gives no length or lies about it", async () => {
  const chunked = () => new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(8192)); } });   // never ends by itself
  const req = new Request("http://test.local/hook", { method: "POST", body: chunked(), duplex: "half" } as RequestInit);
  assert.equal(await readBodyText(req), null);
  assert.equal(await readBodyText(post("y".repeat(MAX_WEBHOOK_BYTES))), "y".repeat(MAX_WEBHOOK_BYTES));
});

test("a storage failure still answers 200 and says nothing", async () => {
  const res = await receiveCjWebhook(post("{}"), { connectionId: conn(), token: TOKEN }, async () => { throw new Error("database down: secret detail"); });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "");
});

test("one connection cannot push more than 240 messages a minute to the database", async () => {
  const params = { connectionId: conn(), token: TOKEN };
  let stored = 0;
  for (let i = 0; i < 260; i++) assert.equal((await receiveCjWebhook(post("{}"), params, async () => { stored++; })).status, 200);
  assert.equal(stored, 240);
});
