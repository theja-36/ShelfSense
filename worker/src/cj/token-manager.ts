import { z } from "zod";
import { registerSecret } from "../redact.js";
import { CjError } from "./errors.js";
import type { AuthResult, CjClient } from "./client.js";
import type { Points } from "./schemas.js";

const StoredTokens = z.object({
  accessToken: z.string().min(10),
  refreshToken: z.string().min(10).optional(),
  accessExpiresAt: z.string().optional(),
  refreshExpiresAt: z.string().optional(),
});
export type StoredTokens = z.infer<typeof StoredTokens>;

/** What the token manager needs from the database, already bound to ONE running job (fenced). */
export interface SecretAccess {
  read(kind: "api_key" | "tokens"): Promise<string | null>;
  storeTokens(json: string): Promise<void>;
  storeWebhookKey(openId: string): Promise<void>;
}

export interface Ensured { accessToken: string; source: "cached" | "refreshed" | "issued"; accessExpiresAt?: Date | undefined; refreshExpiresAt?: Date | undefined; openId?: string | undefined; points?: Points | undefined }

const FRESH_MARGIN_MS = 24 * 3600 * 1000;

/**
 * Obtains a usable CJ access token for a connection and persists new tokens (Vault, via the fenced worker function).
 * Order: cached tokens (if comfortably valid) -> refresh token -> API key. Correctness never depends on CJ's documented
 * "same token is returned within 24 h" behaviour: we simply store whatever we are given.
 */
export class TokenManager {
  constructor(private readonly cj: CjClient, private readonly now: () => number = Date.now) {}

  /** Always uses the API key (this is what proves the key is valid). */
  async issue(connectionId: string, secrets: SecretAccess, signal?: AbortSignal): Promise<Ensured> {
    const apiKey = await secrets.read("api_key");
    if (!apiKey) throw new Error("no_secret");
    registerSecret(apiKey);
    const r = await this.cj.getAccessToken(connectionId, apiKey, signal);
    await this.persist(r, secrets);
    if (r.openId) await secrets.storeWebhookKey(r.openId);
    return { ...toEnsured(r), source: "issued" };
  }

  async ensure(connectionId: string, secrets: SecretAccess, signal?: AbortSignal, opts: { force?: boolean } = {}): Promise<Ensured> {
    const stored = await this.readStored(secrets);
    if (stored && !opts.force) {
      const exp = stored.accessExpiresAt ? Date.parse(stored.accessExpiresAt) : NaN;
      if (Number.isFinite(exp) && exp - this.now() > FRESH_MARGIN_MS) {
        return { accessToken: stored.accessToken, source: "cached", accessExpiresAt: new Date(exp), refreshExpiresAt: stored.refreshExpiresAt ? new Date(stored.refreshExpiresAt) : undefined };
      }
    }
    const refreshExp = stored?.refreshExpiresAt ? Date.parse(stored.refreshExpiresAt) : NaN;
    if (stored?.refreshToken && (!Number.isFinite(refreshExp) || refreshExp > this.now())) {
      try {
        const r = await this.cj.refreshAccessToken(connectionId, stored.refreshToken, signal);
        await this.persist(r, secrets, stored);
        return { ...toEnsured(r), source: "refreshed" };
      } catch (err) {
        if (!(err instanceof CjError) || (err.action !== "refresh_invalid" && err.action !== "invalid_credentials")) throw err;
        // refresh token rejected: fall through to a fresh login with the API key
      }
    }
    return this.issue(connectionId, secrets, signal);
  }

  private async readStored(secrets: SecretAccess): Promise<StoredTokens | null> {
    const raw = await secrets.read("tokens");
    if (!raw) return null;
    try {
      const p = StoredTokens.safeParse(JSON.parse(raw));
      if (p.success) { registerSecret(p.data.accessToken); registerSecret(p.data.refreshToken); }
      return p.success ? p.data : null;
    } catch { return null; }
  }

  private async persist(r: AuthResult, secrets: SecretAccess, prev?: StoredTokens | null): Promise<void> {
    const body: StoredTokens = {
      accessToken: r.accessToken,
      ...((r.refreshToken ?? prev?.refreshToken) ? { refreshToken: (r.refreshToken ?? prev?.refreshToken) as string } : {}),
      ...(r.accessExpiresAt ? { accessExpiresAt: r.accessExpiresAt.toISOString() } : {}),
      ...((r.refreshExpiresAt ?? (prev?.refreshExpiresAt ? new Date(prev.refreshExpiresAt) : undefined)) ? { refreshExpiresAt: (r.refreshExpiresAt ?? new Date(prev?.refreshExpiresAt as string)).toISOString() } : {}),
    };
    await secrets.storeTokens(JSON.stringify(body));
  }
}

function toEnsured(r: AuthResult): Omit<Ensured, "source"> {
  return { accessToken: r.accessToken, accessExpiresAt: r.accessExpiresAt, refreshExpiresAt: r.refreshExpiresAt, openId: r.openId, points: r.points };
}
