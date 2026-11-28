/**
 * "Testco": a made-up second supplier, used ONLY by tests. It is never wired into the engine's own list, never in a
 * migration, and never in the web app, so the product never shows it. Its answers deliberately look nothing like CJ's, to
 * prove that jobs and the database need no change for a supplier with other shapes and no change alerts.
 *
 * @data invented: every key, token, product, price, stock figure and failure here is made up. No real service exists.
 *
 * How to drive it: a key "tc-bad…" is refused. Products "TC-1".."TC-3" exist; TC-2 reports no stock at all, TC-3 reports a
 * warehouse without a quantity; "TC-GONE" is not found; "TC-GARBLED" answers something unreadable.
 */
import { registerSecret } from "../../src/redact.js";
import type { Access, CatalogRow, DetailInventory, SecretAccess, SupplierAdapter } from "../../src/suppliers/contract.js";
import { ShapeError, SupplierError, type SupplierAction } from "../../src/suppliers/errors.js";

export const TESTCO_COSTS = { page: 5, product: 2 };

// the invented service's own shapes
interface TcGood { code: string; label: string; cents: number }
interface TcOption { code: string; cents: number; warehouses: { iso: string; units: number | null }[] | null }
const GOODS: TcGood[] = [{ code: "TC-1", label: "Testco lantern", cents: 1250 }, { code: "TC-2", label: "Testco kettle", cents: 900 }, { code: "TC-3", label: "Testco stool", cents: 2100 }];
const OPTIONS: Record<string, TcOption[]> = {
  "TC-1": [{ code: "TC-1-A", cents: 1250, warehouses: [{ iso: "DE", units: 4 }] }],
  "TC-2": [{ code: "TC-2-A", cents: 900, warehouses: null }],
  "TC-3": [{ code: "TC-3-A", cents: 2100, warehouses: [{ iso: "DE", units: null }] }],
};

export function testcoSupplier(key = "testco", name = "Testco"): SupplierAdapter & { calls: string[] } {
  const calls: string[] = [];
  const messages: Record<SupplierAction, string> = {
    invalid_credentials: `${name} rejected this API key. Check the key and reconnect.`,
    refresh_invalid: `${name} rejected the stored session.`,
    suspended: `${name} has disabled this account.`,
    rate_limit: `${name} asked us to slow down. Retrying shortly.`,
    quota: `${name} points are used up for now.`,
    ip_limit: `${name} limits accounts per address. Waiting for capacity.`,
    transient: `${name} did not respond. Retrying.`,
    not_found: `${name} could not find the requested item.`,
    our_bug: `${name} returned an unexpected response.`,
    unknown: `${name} returned an unrecognised error. Retrying.`,
  };
  const refuse = (action: SupplierAction) => new SupplierError(action, messages[action]);
  const SESSION = /^tcs-[a-z0-9]{8,}$/;
  const need = (token: string) => { if (!SESSION.test(token)) throw refuse("invalid_credentials"); };

  async function signIn(_connectionId: string, secrets: SecretAccess): Promise<Access> {
    calls.push("sign-in");
    const apiKey = await secrets.read("api_key");
    if (!apiKey) throw new Error("no_secret");
    registerSecret(apiKey);
    if (!apiKey.startsWith("tc-") || apiKey.startsWith("tc-bad")) throw refuse("invalid_credentials");
    const member = "M-" + apiKey.slice(3, 9);
    const session = "tcs-" + Buffer.from(apiKey).toString("hex").slice(-16);
    registerSecret(session);
    await secrets.storeTokens(JSON.stringify({ session, member }));
    return { accessToken: session, source: "issued", accountId: member };
  }

  return {
    calls,
    key,
    name,
    costs: TESTCO_COSTS,
    capabilities: { changeAlerts: false, stockLookup: false, ordering: false },
    messages,
    signIn,
    async access(connectionId, secrets, _signal, opts = {}) {
      const stored = opts.force ? null : await secrets.read("tokens");
      if (!stored) return signIn(connectionId, secrets);
      const { session } = JSON.parse(stored) as { session: string };
      registerSecret(session);
      return { accessToken: session, source: "cached" };
    },
    async probe(_connectionId, token) { need(token); calls.push("probe"); return {}; },
    async search(_connectionId, token, query) {
      need(token); calls.push("search");
      const word = (query.keyWord ?? "").toLowerCase();
      const goods = GOODS.filter((g) => g.label.toLowerCase().includes(word));
      const rows: CatalogRow[] = goods.slice((query.page - 1) * query.pageSize, query.page * query.pageSize)
        .map((g) => ({ pid: g.code, title: g.label, sellPriceMin: g.cents / 100, sellPriceMax: g.cents / 100 }));
      return { rows, rejected: 0, total: goods.length, points: undefined };
    },
    async productDetails(_connectionId, token, productId) {
      need(token); calls.push(`details ${productId}`);
      if (productId === "TC-GARBLED") throw new ShapeError(undefined, "no options");
      const options = OPTIONS[productId];
      if (!options) throw refuse("not_found");
      return {
        rejected: 0, points: undefined,
        detail: {
          description: `Made-up product ${productId}`, images: [],
          variants: options.map((o) => ({
            vid: o.code, sellPrice: o.cents / 100,
            // a warehouse that gives no quantity stays "no quantity": never 0
            inventories: (o.warehouses ?? []).map((w): DetailInventory => ({ country: w.iso, ...(w.units === null ? {} : { total: w.units, supplier: w.units }) })),
          })),
        },
      };
    },
    accountRef: (member) => `${key}:${member}`,
  };
}
