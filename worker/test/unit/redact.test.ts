import { describe, expect, it } from "vitest";
import { SENSITIVE_KEY_PATTERN, redactText, safeError, scrub } from "../../src/redact.js";

// Same vectors as web/src/lib/redact.test.ts and the SQL redact_text() pgTAP tests.
describe("redactText (twin of SQL redact_text)", () => {
  it("CJ IP-limit message loses the IP", () => expect(redactText("one ip limit 3 users, Your Ip is 203.0.113.7")).toBe("one ip limit 3 users, Your Ip is [ip]"));
  it("CJ API key is removed", () => { const o = redactText("bad key CJUser1@api@abcdefghijklmnop here")!; expect(o).not.toContain("abcdefgh"); expect(o).not.toContain("@api@"); });
  it("bearer tokens and JWTs are removed", () => {
    expect(redactText("Authorization: Bearer abc.def.ghi")).not.toContain("abc.def");
    expect(redactText("x eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijkl y")).not.toContain("eyJhbGci");
  });
  it("platform secrets are removed", () => {
    expect(redactText("key sb_secret_N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz leaked")).not.toContain("N7UND");
    expect(redactText("key sk-ant-api03-abcdefghijklmnop leaked")).not.toContain("abcdefgh");
  });
  it("clock times are left alone", () => expect(redactText("at 12:30:45 today")).toBe("at 12:30:45 today"));
  it("sensitive key/value pairs are redacted, ordinary words are not", () => {
    expect(redactText('{"refreshToken":"s3cretvalue123"}')).not.toContain("s3cretvalue123");
    expect(redactText("design: modern")).toBe("design: modern");
  });
  it("database connection strings lose the password", () => expect(redactText("connect postgres://cj_worker_x:hunter2hunter2@127.0.0.1:54422/postgres failed")).not.toContain("hunter2"));
  it("null in, null out", () => expect(redactText(null)).toBeNull());
});

describe("scrub / safeError", () => {
  it("masks sensitive keys at any depth and redacts strings", () => {
    const out = JSON.stringify(scrub({ a: { apiKey: "CJUser1@api@secretsecret123", accessToken: "tok", note: "ip 203.0.113.9", list: [{ refreshToken: "x" }] } }));
    expect(out).not.toContain("secretsecret"); expect(out).not.toContain("203.0.113.9"); expect(out).not.toContain('"tok"'); expect(out).toContain("[redacted]");
  });
  it("survives circular structures", () => { const a: Record<string, unknown> = {}; a.self = a; expect(() => scrub(a)).not.toThrow(); });
  it("safeError drops SQL text and bound parameters (postgres.js errors carry them)", () => {
    const e = Object.assign(new Error("duplicate key"), { code: "23505", query: "select connection_store_derived($1,$2,$3)", parameters: ["id", "tokens", "TOKCANARY-aaaaaaaaaa"] });
    const s = JSON.stringify(safeError(e));
    expect(s).toContain("23505"); expect(s).not.toContain("TOKCANARY"); expect(s).not.toContain("select ");
  });
  it("safeError redacts the message itself", () => expect(safeError(new Error("failed for CJUser1@api@zzzzzzzzzzzzzzzz from 203.0.113.9")).message).toBe("failed for [redacted-key] from [ip]"));
  it("sensitive key pattern", () => {
    for (const k of ["apiKey", "accessToken", "refresh_token", "Authorization", "cj-access-token", "openId", "password", "claimToken", "DATABASE_URL"]) expect(SENSITIVE_KEY_PATTERN.test(k), k).toBe(true);
    for (const k of ["label", "status", "count", "job", "kind"]) expect(SENSITIVE_KEY_PATTERN.test(k), k).toBe(false);
  });
});
