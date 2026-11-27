import { describe, expect, it } from "vitest";
import { ConfigError, REAL_CJ_BASE_URL, loadConfig, resolveCjBaseUrl } from "../../src/config.js";

const base = { DATABASE_URL: "postgres://u:supersecretpw@127.0.0.1:54422/postgres", WORKER_FINGERPRINT_PEPPER: "p".repeat(40) };

describe("CJ_BASE_URL guard (SSRF)", () => {
  it("defaults to the real CJ API", () => expect(resolveCjBaseUrl(undefined)).toBe(REAL_CJ_BASE_URL));
  it("accepts the real CJ origin", () => expect(resolveCjBaseUrl("https://developers.cjdropshipping.com/api2.0/v1/")).toBe(REAL_CJ_BASE_URL));
  it.each([
    "http://developers.cjdropshipping.com/api2.0/v1",            // downgrade
    "https://developers.cjdropshipping.com.evil.example/api2.0/v1", // look-alike host
    "https://evil.example/api2.0/v1",
    "https://developers.cjdropshipping.com@evil.example/api2.0/v1", // userinfo trick
    "https://user:pw@developers.cjdropshipping.com/api2.0/v1",
    "https://developers.cjdropshipping.com/other",
    "https://developers.cjdropshipping.com:8443/api2.0/v1",
    "http://169.254.169.254/latest/meta-data",                    // cloud metadata
    "http://10.0.0.5:8899/api2.0/v1",
    "http://localhost:8899/api2.0/v1",                            // localhost WITHOUT the test flag
    "not a url",
  ])("refuses %s", (u) => expect(() => resolveCjBaseUrl(u)).toThrow(ConfigError));
  it("allows localhost only with the explicit test flag", () => {
    expect(resolveCjBaseUrl("http://127.0.0.1:8899/api2.0/v1", { allowTest: "1" })).toBe("http://127.0.0.1:8899/api2.0/v1");
    expect(resolveCjBaseUrl("http://localhost:8899/api2.0/v1", { nodeEnv: "test" })).toBe("http://localhost:8899/api2.0/v1");
    expect(() => resolveCjBaseUrl("http://10.0.0.5:8899/api2.0/v1", { allowTest: "1" })).toThrow(ConfigError);
    expect(() => resolveCjBaseUrl("http://evil.example/x", { nodeEnv: "test" })).toThrow(ConfigError);
  });
  it("never echoes the rejected URL (it may contain credentials)", () => {
    try { resolveCjBaseUrl("https://admin:topsecret@evil.example/x"); } catch (e) { expect((e as Error).message).not.toContain("topsecret"); expect((e as Error).message).not.toContain("evil.example"); return; }
    throw new Error("should have thrown");
  });
});

describe("loadConfig", () => {
  it("loads defaults", () => { const c = loadConfig({ ...base }); expect(c.cjBaseUrl).toBe(REAL_CJ_BASE_URL); expect(c.authRps).toBe(1); expect(c.testMode).toBe(false); });
  it("refuses to start with a non-local, non-test CJ_BASE_URL", () => expect(() => loadConfig({ ...base, CJ_BASE_URL: "https://evil.example/api2.0/v1" })).toThrow(ConfigError));
  it("accepts the local mock only with ALLOW_TEST_CJ_BASE_URL=1", () => {
    expect(() => loadConfig({ ...base, CJ_BASE_URL: "http://127.0.0.1:8899/api2.0/v1" })).toThrow(ConfigError);
    expect(loadConfig({ ...base, CJ_BASE_URL: "http://127.0.0.1:8899/api2.0/v1", ALLOW_TEST_CJ_BASE_URL: "1" }).testMode).toBe(true);
  });
  it("requires the pepper and a postgres URL", () => {
    expect(() => loadConfig({ DATABASE_URL: base.DATABASE_URL })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, WORKER_FINGERPRINT_PEPPER: "short" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, DATABASE_URL: "mysql://x" })).toThrow(ConfigError);
  });
  it("error text never contains the DATABASE_URL password or the pepper", () => {
    try { loadConfig({ DATABASE_URL: "postgres://u:supersecretpw@h/db", WORKER_FINGERPRINT_PEPPER: "tooshort-pepper-value" }); } catch (e) { expect((e as Error).message).not.toContain("supersecretpw"); expect((e as Error).message).not.toContain("tooshort-pepper"); return; }
    throw new Error("should have thrown");
  });
  it("CJ's documented rate limits are ceilings outside test mode", () => {
    expect(() => loadConfig({ ...base, CJ_AUTH_RPS: "5" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, CJ_NODE_RPS: "11" })).toThrow(ConfigError);
    expect(loadConfig({ ...base, CJ_NODE_RPS: "10", CJ_CONN_RPS: "1" }).nodeRps).toBe(10);
    expect(loadConfig({ ...base, CJ_AUTH_RPS: "50", ALLOW_TEST_CJ_BASE_URL: "1", CJ_BASE_URL: "http://127.0.0.1:1/api2.0/v1" }).authRps).toBe(50);
  });
  it("heartbeat must leave room inside the lease", () => expect(() => loadConfig({ ...base, LEASE_SECONDS: "15", HEARTBEAT_MS: "10000" })).toThrow(ConfigError));
});
