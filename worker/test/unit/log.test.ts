import { describe, expect, it } from "vitest";
import { captureLogger } from "./helpers.js";
import { clearRegisteredSecrets, registerSecret } from "../../src/redact.js";

const KEY = "CJUser77@api@CANARYKEYabcdef0123456789";
const TOK = "TOKCANARY-aaaaaaaaaaaaaaaaaaaaaaaa";

describe("logger redaction", () => {
  it("no canary survives any logging style", () => {
    registerSecret(TOK);   // the worker registers every credential it handles (CjClient does this)
    const { log, text } = captureLogger();
    log.info(`plain string with ${KEY} and ${TOK}`);
    log.info({ apiKey: KEY, accessToken: TOK, refreshToken: TOK, headers: { "CJ-Access-Token": TOK, authorization: `Bearer ${TOK}` } }, "structured");
    log.error({ err: Object.assign(new Error(`boom ${KEY}`), { query: "select f($1)", parameters: [TOK] }) }, "error object");
    log.warn({ nested: { deep: { list: [{ secret: TOK }, `x ${KEY}`] } }, ip: "from 203.0.113.9" }, "nested");
    log.child({ job: "j1", note: KEY }).info("child");
    const out = text();
    expect(out).not.toContain("CANARYKEY");
    expect(out).not.toContain("TOKCANARY");
    expect(out).not.toContain("203.0.113.9");
    expect(out).not.toContain("select f");
    expect(out).toContain("structured");
  });
  it("keeps ordinary fields", () => {
    const { log, text } = captureLogger();
    log.info({ job: "abc", kind: "validate", attempt: 2 }, "hello");
    expect(text()).toContain('"job":"abc"'); expect(text()).toContain('"kind":"validate"');
  });
});

describe("exact-value registry", () => {
  it("redacts a bare token that no pattern could recognise, only once it is registered", () => {
    clearRegisteredSecrets();
    const a = captureLogger(); a.log.info("oops printed UNPATTERNED-token-9f8e7d6c5b4a"); expect(a.text()).toContain("UNPATTERNED");   // documents the limit of pattern redaction
    registerSecret("UNPATTERNED-token-9f8e7d6c5b4a");
    const b = captureLogger(); b.log.info("oops printed UNPATTERNED-token-9f8e7d6c5b4a"); b.log.child({ x: "UNPATTERNED-token-9f8e7d6c5b4a" }).info("c");
    expect(b.text()).not.toContain("UNPATTERNED");
    clearRegisteredSecrets();
  });
});
