import { describe, expect, it } from "vitest";
import type { AuthResult, CjClient } from "../../src/cj/client.js";
import { CjError } from "../../src/cj/errors.js";
import { TokenManager, type SecretAccess } from "../../src/cj/token-manager.js";

const NOW = Date.parse("2026-11-19T00:00:00Z");
const DAY = 86_400_000;
const auth = (o: Partial<AuthResult> = {}): AuthResult => ({ accessToken: "NEWTOKEN-aaaaaaaaaaaa", refreshToken: "NEWREFRESH-bbbbbbbbbb", openId: "open-1", accessExpiresAt: new Date(NOW + 15 * DAY), refreshExpiresAt: new Date(NOW + 180 * DAY), ...o });

function setup(stored: unknown | null, apiKey: string | null = "CJUser1@api@keykeykeykeykey") {
  const log: string[] = []; const writes: { tokens?: string; webhook?: string } = {};
  const secrets: SecretAccess = {
    read: async (k) => (k === "api_key" ? apiKey : stored == null ? null : typeof stored === "string" ? stored : JSON.stringify(stored)),
    storeTokens: async (j) => { writes.tokens = j; }, storeWebhookKey: async (o) => { writes.webhook = o; },
  };
  const cj = {
    getAccessToken: async () => { log.push("issue"); return auth(); },
    refreshAccessToken: async () => { log.push("refresh"); return auth({ openId: undefined }); },
  } as unknown as CjClient;
  return { tm: new TokenManager(cj, () => NOW), secrets, log, writes, cjOverride: (o: Partial<Record<"getAccessToken" | "refreshAccessToken", () => Promise<AuthResult>>>) => Object.assign(cj, o) };
}

describe("TokenManager.ensure", () => {
  it("uses cached tokens that are comfortably valid (no CJ call)", async () => {
    const s = setup({ accessToken: "CACHEDTOKEN-aaaaaa", accessExpiresAt: new Date(NOW + 10 * DAY).toISOString() });
    const r = await s.tm.ensure("c", s.secrets);
    expect(r.source).toBe("cached"); expect(r.accessToken).toBe("CACHEDTOKEN-aaaaaa"); expect(s.log).toEqual([]); expect(s.writes.tokens).toBeUndefined();
  });
  it("refreshes when the access token is about to expire, and keeps the refresh token", async () => {
    const s = setup({ accessToken: "OLDTOKEN-aaaaaaaa", refreshToken: "OLDREFRESH-bbbbbbbb", accessExpiresAt: new Date(NOW + 3600e3).toISOString(), refreshExpiresAt: new Date(NOW + 100 * DAY).toISOString() });
    const r = await s.tm.ensure("c", s.secrets);
    expect(r.source).toBe("refreshed"); expect(s.log).toEqual(["refresh"]);
    expect(JSON.parse(s.writes.tokens!).accessToken).toBe("NEWTOKEN-aaaaaaaaaaaa");
  });
  it("falls back to the API key when CJ rejects the refresh token", async () => {
    const s = setup({ accessToken: "OLDTOKEN-aaaaaaaa", refreshToken: "OLDREFRESH-bbbbbbbb", accessExpiresAt: new Date(NOW - 1000).toISOString() });
    s.cjOverride({ refreshAccessToken: async () => { s.log.push("refresh"); throw new CjError("refresh_invalid", { code: "1600003" }); } });
    const r = await s.tm.ensure("c", s.secrets);
    expect(s.log).toEqual(["refresh", "issue"]); expect(r.source).toBe("issued"); expect(s.writes.webhook).toBe("open-1");
  });
  it("does not swallow other refresh errors (rate limit must propagate)", async () => {
    const s = setup({ accessToken: "OLDTOKEN-aaaaaaaa", refreshToken: "OLDREFRESH-bbbbbbbb", accessExpiresAt: new Date(NOW - 1000).toISOString() });
    s.cjOverride({ refreshAccessToken: async () => { throw new CjError("rate_limit"); } });
    await expect(s.tm.ensure("c", s.secrets)).rejects.toMatchObject({ action: "rate_limit" });
    expect(s.log).toEqual([]);
  });
  it("issues from the API key when nothing is stored, or stored data is corrupt", async () => {
    for (const stored of [null, "{not json", { accessToken: 5 }]) { const s = setup(stored); const r = await s.tm.ensure("c", s.secrets); expect(r.source).toBe("issued"); expect(s.log).toEqual(["issue"]); }
  });
  it("skips an expired refresh token and goes straight to the API key", async () => {
    const s = setup({ accessToken: "OLDTOKEN-aaaaaaaa", refreshToken: "OLDREFRESH-bbbbbbbb", accessExpiresAt: new Date(NOW - DAY).toISOString(), refreshExpiresAt: new Date(NOW - 1000).toISOString() });
    await s.tm.ensure("c", s.secrets); expect(s.log).toEqual(["issue"]);
  });
  it("force=true never trusts the cache", async () => {
    const s = setup({ accessToken: "CACHEDTOKEN-aaaaaa", refreshToken: "REFRESHTOK-bbbbbbbb", accessExpiresAt: new Date(NOW + 100 * DAY).toISOString() });
    const r = await s.tm.ensure("c", s.secrets, undefined, { force: true }); expect(r.source).toBe("refreshed");
  });
  it("throws no_secret when there is no API key to fall back to", async () => {
    const s = setup(null, null); await expect(s.tm.ensure("c", s.secrets)).rejects.toThrow("no_secret");
  });
});

describe("TokenManager.issue", () => {
  it("always uses the API key, stores tokens and the webhook key (openId)", async () => {
    const s = setup({ accessToken: "CACHEDTOKEN-aaaaaa", accessExpiresAt: new Date(NOW + 100 * DAY).toISOString() });
    const r = await s.tm.issue("c", s.secrets);
    expect(r.source).toBe("issued"); expect(s.log).toEqual(["issue"]); expect(s.writes.webhook).toBe("open-1");
    const t = JSON.parse(s.writes.tokens!); expect(Object.keys(t).sort()).toEqual(["accessExpiresAt", "accessToken", "refreshExpiresAt", "refreshToken"]);
  });
});
