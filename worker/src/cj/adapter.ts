/**
 * CJ Dropshipping behind the supplier contract. Together with the rest of src/cj/, the only code that knows CJ's addresses,
 * response shapes, error codes and signatures.
 */
import type { SupplierAdapter } from "../suppliers/contract.js";
import type { CjClient } from "./client.js";
import { CjError, SAFE_MESSAGE } from "./errors.js";
import { LIST_V2_POINTS, PRODUCT_QUERY_POINTS } from "./schemas.js";
import { TokenManager, type Ensured } from "./token-manager.js";
import { parseMessage, verifySignature } from "./webhook.js";

/** subscribe / unsubscribe cost this per call of up to 100 products (webhook/set is free). CJ's docs only. */
export const SUBSCRIPTION_CALL_POINTS = 10;

const toAccess = ({ openId, ...rest }: Ensured) => ({ ...rest, accountId: openId });
const cjCode = (err: unknown, family: RegExp): boolean => err instanceof CjError && family.test(err.code ?? "");

export function cjSupplier(client: CjClient, tokens: TokenManager = new TokenManager(client)): SupplierAdapter {
  return {
    key: "cj",
    name: "CJ",
    costs: { page: LIST_V2_POINTS, product: PRODUCT_QUERY_POINTS },
    // stockLookup: CJ's inventory lookup has not been verified against the real API, so stock stays unknown
    capabilities: { changeAlerts: true, stockLookup: false, ordering: false },
    messages: SAFE_MESSAGE,

    signIn: async (connectionId, secrets, signal) => toAccess(await tokens.issue(connectionId, secrets, signal)),
    access: async (connectionId, secrets, signal, opts) => toAccess(await tokens.ensure(connectionId, secrets, signal, opts)),
    probe: (connectionId, accessToken, signal) => client.getCategory(connectionId, accessToken, signal),
    search: (connectionId, accessToken, query, signal) => client.listProducts(connectionId, accessToken, query, signal),
    productDetails: (connectionId, accessToken, productId, signal) => client.getProductDetail(connectionId, accessToken, productId, signal),
    accountRef: (openId) => openId,                    // CJ was first: its stored fingerprints are of the bare openId

    alerts: {
      callPoints: SUBSCRIPTION_CALL_POINTS,
      callbackPath: (connectionId, pathToken) => `/api/webhooks/cj/${connectionId}/${pathToken}`,
      register: (connectionId, accessToken, url, signal) => client.setWebhook(connectionId, accessToken, "ENABLE", url, signal),
      cancel: (connectionId, accessToken, url, signal) => client.setWebhook(connectionId, accessToken, "CANCEL", url, signal),
      subscribe: (connectionId, accessToken, ids, signal) => client.subscribeProducts(connectionId, accessToken, ids, signal),
      unsubscribe: (connectionId, accessToken, ids, signal) => client.unsubscribeProducts(connectionId, accessToken, ids, signal),
      isSubscriptionRefusal: (err) => cjCode(err, /^16060\d\d$/),   // limits, unknown product, ...
      isRegistrationRefusal: (err) => cjCode(err, /^16070\d\d$/),   // bad callback address, ...
      verify: verifySignature,
      parse: parseMessage,
    },
  };
}
