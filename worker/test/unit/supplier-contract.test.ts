/**
 * What every supplier adapter must do. A new adapter is added to CASES with a way to run it without any real service;
 * nothing else in this file should need to change.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cjSupplier } from "../../src/cj/adapter.js";
import { CjClient } from "../../src/cj/client.js";
import { CjLimiter } from "../../src/limits/rate-limiter.js";
import { redactText } from "../../src/redact.js";
import type { SecretAccess, SupplierAdapter } from "../../src/suppliers/contract.js";
import { ShapeError, SupplierError, type SupplierAction } from "../../src/suppliers/errors.js";
import { supplierSet } from "../../src/suppliers/set.js";
import { startMockCj, type MockCj } from "../mock-cj/server.js";
import { testcoSupplier } from "../testco/adapter.js";
import { FakeClock, captureLogger } from "./helpers.js";

const ACTIONS: SupplierAction[] = ["invalid_credentials", "refresh_invalid", "suspended", "rate_limit", "quota", "ip_limit", "transient", "not_found", "our_bug", "unknown"];
const ID = /^[A-Za-z0-9_-]{1,64}$/;

interface Case {
  name: string;
  make: () => SupplierAdapter;
  goodKey: string;
  badKey: string;
  /** exists and has no stock reported */
  noStockProduct: string;
  missingProduct: string;
  garbledProduct?: { key: string; id: string };
}

let mock: MockCj;
beforeAll(async () => { mock = await startMockCj(); });
afterAll(async () => { await mock.close(); });

const cj = () => cjSupplier(new CjClient({ baseUrl: mock.url, limiter: new CjLimiter({ nodeRps: 100, authRps: 100, connRps: 100 }, new FakeClock()), timeoutMs: 1500, log: captureLogger().log }));

const CASES: Case[] = [
  {
    name: "CJ", make: cj, goodKey: "CJUser7@api@mockokcontract0123456789", badKey: "CJUser7@api@mockinvalidcontract012345", noStockProduct: "MOCK-0002", missingProduct: "MOCK-9999",
    garbledProduct: { key: "CJUser7@api@mockbaddetailcontract01234", id: "MOCK-0011" },
  },
  {
    name: "Testco (made up)", make: () => testcoSupplier(), goodKey: "tc-goodkeycontract0123456789", badKey: "tc-badkeycontract0123456789", noStockProduct: "TC-2", missingProduct: "TC-GONE",
    garbledProduct: { key: "tc-goodkeycontract0123456789", id: "TC-GARBLED" },
  },
];

function vault(apiKey: string | null) {
  const stored: { tokens: string | null; webhookKey: string | null } = { tokens: null, webhookKey: null };
  const secrets: SecretAccess = {
    read: async (kind) => (kind === "api_key" ? apiKey : stored.tokens),
    storeTokens: async (json) => { stored.tokens = json; },
    storeWebhookKey: async (key) => { stored.webhookKey = key; },
  };
  return { secrets, stored };
}
const failureOf = async (p: Promise<unknown>): Promise<unknown> => p.then(() => { throw new Error("expected a failure"); }, (e: unknown) => e);

describe.each(CASES)("supplier contract: $name", (c) => {
  const signedIn = async (key = c.goodKey) => {
    const adapter = c.make(); const v = vault(key);
    const access = await adapter.signIn("conn-contract", v.secrets);
    return { adapter, access, ...v };
  };

  it("declares who it is, what it costs and what it can do", () => {
    const a = c.make();
    expect(a.key).toMatch(/^[a-z][a-z0-9_]{1,19}$/);                 // product ids are "<key>-<product>"
    expect(a.name.trim()).not.toBe("");
    for (const cost of [a.costs.page, a.costs.product]) expect(Number.isInteger(cost) && cost > 0).toBe(true);
    expect(a.capabilities.changeAlerts).toBe(a.alerts !== undefined);
    expect(a.capabilities).toMatchObject({ stockLookup: false, ordering: false });
    for (const action of ACTIONS) expect(a.messages[action]?.trim(), action).toBeTruthy();
  });

  it("fingerprints an account differently from every other supplier's account with the same id", () => {
    const refs = CASES.map((other) => other.make().accountRef("12345"));
    expect(new Set(refs).size).toBe(refs.length);
  });

  it("signs in with a good key, keeps the tokens, and reuses them", async () => {
    const { adapter, access, secrets, stored } = await signedIn();
    expect(access.accessToken).toBeTruthy();
    expect(access.accountId).toBeTruthy();
    expect(stored.tokens).toContain(access.accessToken);
    const again = await adapter.access("conn-contract", secrets);
    expect(again).toMatchObject({ source: "cached", accessToken: access.accessToken });
    await adapter.probe("conn-contract", access.accessToken);
    // whatever it handles as a secret is masked in logs afterwards
    for (const secret of [c.goodKey, access.accessToken]) expect(redactText(`x ${secret} y`)).not.toContain(secret);
  });

  it("says a bad key is a bad key, in its own safe words", async () => {
    const adapter = c.make();
    const err = await failureOf(adapter.signIn("conn-contract", vault(c.badKey).secrets));
    expect(err).toBeInstanceOf(SupplierError);
    expect(err).toMatchObject({ action: "invalid_credentials", message: adapter.messages.invalid_credentials });
    expect((err as Error).message).not.toContain(c.badKey);
  });

  it("without a stored key, fails as no_secret", async () => {
    await expect(c.make().signIn("conn-contract", vault(null).secrets)).rejects.toThrow("no_secret");
  });

  it("searches into rows the database accepts", async () => {
    const { adapter, access } = await signedIn();
    const page = await adapter.search("conn-contract", access.accessToken, { page: 1, pageSize: 20 });
    expect(page.rows.length).toBeGreaterThan(0);
    for (const row of page.rows) {
      expect(row.pid).toMatch(ID);
      expect(row.title.trim()).not.toBe("");
      for (const n of [row.sellPriceMin, row.sellPriceMax]) if (n !== undefined) expect(Number.isFinite(n) && n >= 0).toBe(true);
    }
  });

  it("reads details, and never turns unreported stock into zero", async () => {
    const { adapter, access } = await signedIn();
    const { detail } = await adapter.productDetails("conn-contract", access.accessToken, c.noStockProduct);
    expect(detail.variants.length).toBeGreaterThan(0);
    for (const v of detail.variants) {
      expect(v.vid).toMatch(ID);
      for (const inv of v.inventories) {
        expect(inv.country).toMatch(/^[A-Z]{2}$/);
        expect([inv.total, inv.supplier, inv.factory]).toEqual([undefined, undefined, undefined]);
      }
    }
  });

  it("says a missing product is not found", async () => {
    const { adapter, access } = await signedIn();
    expect(await failureOf(adapter.productDetails("conn-contract", access.accessToken, c.missingProduct))).toMatchObject({ action: "not_found" });
  });

  it.runIf(c.garbledProduct)("reports an unreadable answer as ShapeError", async () => {
    const { adapter, access } = await signedIn(c.garbledProduct!.key);
    expect(await failureOf(adapter.productDetails("conn-contract", access.accessToken, c.garbledProduct!.id))).toBeInstanceOf(ShapeError);
  });

  it("if it offers change alerts, rejects a forged one and reads nothing from a non-message", () => {
    const { alerts } = c.make();
    if (!alerts) return;
    const body = '{"type":"PRODUCT","params":{"pid":"P1"}}';
    expect(alerts.verify("the-signing-key", body, Buffer.alloc(32).toString("base64"))).toBe(false);
    expect(alerts.verify("", body, "")).toBe(false);
    expect(alerts.parse("not a message")).toBeNull();
    expect(alerts.callbackPath("c-1", "t-1")).toMatch(/^\/api\/webhooks\/.*c-1.*t-1$/);
    expect(Number.isInteger(alerts.callPoints) && alerts.callPoints >= 0).toBe(true);
    expect(alerts.isSubscriptionRefusal(new Error("x"))).toBe(false);
    expect(alerts.isRegistrationRefusal(new Error("x"))).toBe(false);
  });
});

describe("the engine's supplier set", () => {
  it("refuses two adapters with one key", () => {
    expect(() => supplierSet([testcoSupplier(), testcoSupplier()])).toThrow(/two adapters/);
  });
});
