import { test } from "node:test";
import assert from "node:assert/strict";
import { redactText, SENSITIVE_KEY_PATTERN } from "./redact";

test("CJ IP-limit message loses the IP", () => {
  assert.equal(redactText("one ip limit 3 users, Your Ip is 203.0.113.7"), "one ip limit 3 users, Your Ip is [ip]");
});
test("CJ API key is removed", () => {
  const out = redactText("bad key CJUser1@api@abcdefghijklmnop here")!;
  assert.ok(!out.includes("abcdefgh") && !out.includes("@api@"));
});
test("bearer tokens and JWTs are removed", () => {
  assert.ok(!redactText("Authorization: Bearer abc.def.ghi")!.includes("abc.def"));
  assert.ok(!redactText("x eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijkl y")!.includes("eyJhbGci"));
});
test("platform secrets are removed", () => {
  assert.ok(!redactText("key sb_secret_N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz leaked")!.includes("N7UND"));
  assert.ok(!redactText("key sk-ant-api03-abcdefghijklmnop leaked")!.includes("abcdefgh"));
});
test("clock times are left alone", () => {
  assert.equal(redactText("at 12:30:45 today"), "at 12:30:45 today");
});
test("sensitive key/value pairs are redacted, ordinary words are not", () => {
  assert.ok(!redactText('{"refreshToken":"s3cretvalue123"}')!.includes("s3cretvalue123"));
  assert.equal(redactText("design: modern"), "design: modern"); // 'sign' inside a word must not trigger
});
test("null in, null out", () => assert.equal(redactText(null), null));
test("sensitive key pattern", () => {
  for (const k of ["apiKey", "accessToken", "refresh_token", "Authorization", "cj-access-token", "openId", "password"]) assert.ok(SENSITIVE_KEY_PATTERN.test(k), k);
  for (const k of ["label", "status", "count"]) assert.ok(!SENSITIVE_KEY_PATTERN.test(k), k);
});
