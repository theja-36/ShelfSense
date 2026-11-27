import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CjClient } from "../../src/cj/client.js";
import { CjError } from "../../src/cj/errors.js";
import { CjLimiter } from "../../src/limits/rate-limiter.js";
import { FakeClock, captureLogger } from "./helpers.js";
import { redactText } from "../../src/redact.js";

const BASE = "http://127.0.0.1:8899/api2.0/v1";
const KEY = "CJUser9@api@CANARYKEYabcdef0123456789";
const OK_TOKEN = { code: 200, result: true, message: "Success", data: { openId: "open-9", accessToken: "TOKCANARY-aaaaaaaaaaaaaaaa", accessTokenExpiryDate: new Date(Date.now() + 15 * 86400e3).toISOString(), refreshToken: "REFCANARY-bbbbbbbbbbbbbbbb", refreshTokenExpiryDate: new Date(Date.now() + 90 * 86400e3).toISOString() }, pointsInfo: { usedToday: 5, remaining: 95, total: 100 } };

type Seen = { url: string; init: RequestInit };
function make(handler: (req: Seen) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const f = (async (url: string, init: RequestInit) => { const r = { url, init }; seen.push(r); return handler(r); }) as unknown as typeof fetch;
  const lg = captureLogger();
  const client = new CjClient({ baseUrl: BASE, limiter: new CjLimiter({ nodeRps: 10, authRps: 1, connRps: 1 }, new FakeClock()), timeoutMs: 1000, log: lg.log, fetch: f });
  return { client, seen, lg };
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const hdr = (r: Seen, name: string) => new Headers(r.init.headers as Record<string, string>).get(name);

describe("CjClient requests", () => {
  it("getAccessToken posts the key in the BODY, with no auth headers, no redirects, correct URL", async () => {
    const { client, seen } = make(() => json(OK_TOKEN));
    const r = await client.getAccessToken("c1", KEY);
    expect(seen[0]!.url).toBe(BASE + "/authentication/getAccessToken");
    expect(seen[0]!.init.method).toBe("POST");
    expect(JSON.parse(seen[0]!.init.body as string)).toEqual({ apiKey: KEY });
    expect(seen[0]!.url).not.toContain("CANARYKEY");
    expect(hdr(seen[0]!, "authorization")).toBeNull();
    expect(hdr(seen[0]!, "cj-access-token")).toBeNull();
    expect(seen[0]!.init.redirect).toBe("error");
    expect(r.openId).toBe("open-9"); expect(r.accessExpiresAt).toBeInstanceOf(Date); expect(r.points).toEqual({ used: 5, remaining: 95, total: 100 });
  });
  it("getCategory sends the token in CJ-Access-Token (and never as a Bearer header)", async () => {
    const { client, seen } = make(() => json({ code: 200, result: true, data: [], pointsInfo: { usedToday: 1, remaining: 2, total: 3 } }));
    const r = await client.getCategory("c1", "TOKCANARY-aaaaaaaaaaaaaaaa");
    expect(seen[0]!.init.method).toBe("GET");
    expect(hdr(seen[0]!, "cj-access-token")).toBe("TOKCANARY-aaaaaaaaaaaaaaaa");
    expect(hdr(seen[0]!, "authorization")).toBeNull();
    expect(seen[0]!.url).not.toContain("TOKCANARY");
    expect(r.points?.total).toBe(3);
  });
  it("refreshAccessToken posts the refresh token in the body", async () => {
    const { client, seen } = make(() => json(OK_TOKEN));
    await client.refreshAccessToken("c1", "REFCANARY-bbbbbbbbbbbbbbbb");
    expect(seen[0]!.url).toBe(BASE + "/authentication/refreshAccessToken");
    expect(seen[0]!.url).not.toContain("REFCANARY");
  });
});

describe("CjClient failure mapping", () => {
  const expectAction = async (res: () => Response | Promise<Response>, action: string, extra?: (e: CjError) => void) => {
    const { client } = make(res);
    const e = await client.getAccessToken("c1", KEY).then(() => null, (x) => x);
    expect(e).toBeInstanceOf(CjError); expect((e as CjError).action).toBe(action); extra?.(e as CjError);
  };
  it("1600001 -> invalid_credentials", () => expectAction(() => json({ code: 1600001, result: false, message: "bad" }), "invalid_credentials", (e) => expect(e.code).toBe("1600001")));
  it("CJ's recorded answer to a wrong key -> invalid_credentials", () => {
    const recorded = JSON.parse(readFileSync(new URL("../fixtures/cj/sign-in-wrong-key.json", import.meta.url), "utf8")) as { httpStatus: number; body: unknown };
    return expectAction(() => json(recorded.body, recorded.httpStatus), "invalid_credentials", (e) => { expect(e.code).toBe("1600005"); expect(e.info.points?.total).toBe(50000); });
  });
  it("1600014 -> suspended", () => expectAction(() => json({ code: 1600014, result: false, message: "disabled" }), "suspended"));
  it("1600200 -> rate_limit", () => expectAction(() => json({ code: 1600200, result: false }), "rate_limit"));
  it("HTTP 429 -> quota, carrying pointsInfo and Retry-After", () => expectAction(() => json({ code: 1600201, result: false, pointsInfo: { usedToday: 50000, remaining: 0, total: 50000 } }, 429, { "retry-after": "42" }), "quota", (e) => { expect(e.info.points?.remaining).toBe(0); expect(e.info.retryAfterSec).toBe(42); }));
  it("IP limit by message; the IP never reaches the error", () => expectAction(() => json({ code: 1600100, result: false, message: "one ip limit 3 users, Your Ip is 203.0.113.7" }), "ip_limit", (e) => { expect(e.message).not.toContain("203.0.113.7"); expect(JSON.stringify(e.info)).not.toContain("203.0.113.7"); }));
  it("HTTP 503 with an HTML body -> transient", () => expectAction(() => new Response("<html>bad gateway</html>", { status: 503 }), "transient"));
  it("HTTP 200 with a non-JSON body -> our_bug", () => expectAction(() => new Response("<html>hi</html>", { status: 200 }), "our_bug"));
  it("a 200 envelope without accessToken -> our_bug", () => expectAction(() => json({ code: 200, result: true, data: { openId: "x" } }), "our_bug"));
  it("a body over 1 MB -> our_bug", () => expectAction(() => new Response("x".repeat(1_000_001), { status: 200 }), "our_bug"));
  it("result:false with code 200 is not success", () => expectAction(() => json({ code: 200, result: false, message: "nope" }), "unknown"));
  it("network failure -> transient, without leaking the URL", async () => {
    const { client } = make(() => { throw new TypeError("fetch failed: connect ECONNREFUSED http://127.0.0.1:8899/api2.0/v1?k=" + KEY); });
    const e = (await client.getAccessToken("c1", KEY).then(() => null, (x) => x)) as CjError;
    expect(e.action).toBe("transient"); expect(JSON.stringify([e.message, e.info])).not.toContain("CANARYKEY"); expect(e.message).not.toContain("127.0.0.1");
  });
  it("caller cancellation is rethrown as-is (not a CJ failure)", async () => {
    const ac = new AbortController(); const reason = new Error("shutdown");
    const { client } = make((r) => new Promise((_res, rej) => (r.init.signal as AbortSignal).addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))));
    const p = client.getAccessToken("c1", KEY, ac.signal);
    setTimeout(() => ac.abort(reason), 10);
    await expect(p).rejects.toBe(reason);
  });
  it("a hung CJ times out as transient", async () => {
    const { client } = make((r) => new Promise((_res, rej) => (r.init.signal as AbortSignal).addEventListener("abort", () => rej(new DOMException("t", "TimeoutError")))));
    const e = (await client.getAccessToken("c1", KEY).then(() => null, (x) => x)) as CjError;
    expect(e.action).toBe("transient"); expect(e.info.detail).toBe("timeout");
  });
  it("every credential the client handles is auto-registered: a bare token in free text is redacted afterwards", async () => {
    const { client } = make(() => json(OK_TOKEN));
    await client.getAccessToken("c1", KEY);
    expect(redactText("oops: TOKCANARY-aaaaaaaaaaaaaaaa and REFCANARY-bbbbbbbbbbbbbbbb")).toBe("oops: [redacted] and [redacted]");
  });
  it("debug logs contain neither the key nor the token", async () => {
    const { client, lg } = make(() => json(OK_TOKEN));
    await client.getAccessToken("c1", KEY);
    expect(lg.text()).not.toContain("CANARYKEY"); expect(lg.text()).not.toContain("TOKCANARY");
  });
});
