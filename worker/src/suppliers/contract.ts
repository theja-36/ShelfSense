/**
 * The one contract between the engine and a product supplier. Jobs know only this file (and errors.ts): everything about a
 * supplier's addresses, response shapes, error codes and signatures stays inside its adapter.
 * How to add one: docs/08-adding-a-supplier.md. Every adapter must pass test/unit/supplier-contract.test.ts.
 */
import type { SupplierAction } from "./errors.js";

/** The supplier's own points balance, mirrored for display when it reports one. */
export interface Points { total: number; remaining: number; used: number }

export interface ListQuery {
  page: number;
  pageSize: number;
  keyWord?: string | undefined;
  categoryId?: string | undefined;
  countryCode?: string | undefined;
  minPrice?: number | undefined;
  maxPrice?: number | undefined;
  /** the supplier's own sort code. No adapter may promise "newest first" from it unless that has been proven. */
  orderBy?: number | undefined;
}

/** One summary row in exactly the shape the database function discovery_commit_page expects. */
export interface CatalogRow {
  pid: string;
  title: string;
  sku?: string | undefined;
  spu?: string | undefined;
  categoryId?: string | undefined;
  categoryPath?: string | undefined;
  image?: string | undefined;
  sellPriceMin?: number | undefined;
  sellPriceMax?: number | undefined;
  nowPrice?: number | undefined;
  discountRate?: number | undefined;
  supplier?: string | undefined;
  listedCount?: number | undefined;
  deliveryCycle?: string | undefined;
  isVideo?: boolean | undefined;
  status?: string | undefined;
}
export interface ListPage { rows: CatalogRow[]; rejected: number; total: number | undefined; points: Points | undefined }

/** Stock in one country. A quantity the supplier did not give stays undefined: unknown is never written as 0. */
export interface DetailInventory { country: string; total?: number | undefined; supplier?: number | undefined; factory?: number | undefined }
export interface DetailVariant {
  vid: string; sku?: string | undefined; key?: string | undefined; sellPrice?: number | undefined; weightG?: number | undefined;
  lengthMm?: number | undefined; widthMm?: number | undefined; heightMm?: number | undefined; inventories: DetailInventory[];
}
/** In exactly the shape the database function hydrate_commit_product expects. No inventories = stock unknown. */
export interface ProductDetail {
  description?: string | undefined; weightG?: number | undefined; packageWeightG?: number | undefined; images: string[]; variants: DetailVariant[];
}
export interface DetailResult { detail: ProductDetail; rejected: number; points: Points | undefined }

/** What an adapter needs from the database to sign in, already bound to ONE running job (fenced). */
export interface SecretAccess {
  /** "api_key" is what the user typed in the product; "tokens" is whatever the adapter stored last time. */
  read(kind: "api_key" | "tokens"): Promise<string | null>;
  storeTokens(json: string): Promise<void>;
  /** the key the supplier signs its change alerts with */
  storeWebhookKey(key: string): Promise<void>;
}

export interface Access {
  accessToken: string;
  source: "cached" | "refreshed" | "issued";
  accessExpiresAt?: Date | undefined;
  refreshExpiresAt?: Date | undefined;
  /** the supplier's stable id for the user's account, when it reports one */
  accountId?: string | undefined;
  points?: Points | undefined;
}

/** What a (verified) alert is about: ids that are merely hints to re-read those products. */
export interface AlertRefs { type: string; pids: string[]; vids: string[] }

export interface SupplierAlerts {
  /** points one subscribe or unsubscribe call costs */
  readonly callPoints: number;
  /** path on the web app the supplier posts alerts to */
  callbackPath(connectionId: string, pathToken: string): string;
  register(connectionId: string, accessToken: string, callbackUrl: string, signal?: AbortSignal): Promise<{ points?: Points | undefined }>;
  cancel(connectionId: string, accessToken: string, callbackUrl: string, signal?: AbortSignal): Promise<{ points?: Points | undefined }>;
  subscribe(connectionId: string, accessToken: string, productIds: string[], signal?: AbortSignal): Promise<{ accepted: string[]; points?: Points | undefined }>;
  unsubscribe(connectionId: string, accessToken: string, productIds: string[], signal?: AbortSignal): Promise<{ points?: Points | undefined }>;
  /** the supplier refused this subscription change (and did not charge for it) */
  isSubscriptionRefusal(err: unknown): boolean;
  /** the supplier refused the callback address itself */
  isRegistrationRefusal(err: unknown): boolean;
  /** `key` is what the adapter gave storeWebhookKey */
  verify(key: string, rawBody: string, signature: string): boolean;
  /** null = not a message at all. Only called on verified messages. */
  parse(rawBody: string): AlertRefs | null;
}

export interface SupplierCapabilities {
  readonly changeAlerts: boolean;
  /** No adapter offers a stock lookup or ordering yet: their methods are added here with the first one that does. */
  readonly stockLookup: false;
  readonly ordering: false;
}

/**
 * Failures are thrown as SupplierError (what to do) or ShapeError (answered, charged, unreadable). Anything else is treated
 * as a crash of the attempt.
 */
export interface SupplierAdapter {
  /** the database's `providers.key` */
  readonly key: string;
  /** short name used inside messages */
  readonly name: string;
  /** points one search page / one product-details request costs; must equal the `providers` row */
  readonly costs: { readonly page: number; readonly product: number };
  readonly capabilities: SupplierCapabilities;
  /** the only failure text ever stored or shown: never the supplier's own words */
  readonly messages: Readonly<Record<SupplierAction, string>>;

  /** Signs in with the user's key. This is what proves the key is valid. */
  signIn(connectionId: string, secrets: SecretAccess, signal?: AbortSignal): Promise<Access>;
  /** A usable token: stored, renewed or newly issued. `force` skips the stored one. */
  access(connectionId: string, secrets: SecretAccess, signal?: AbortSignal, opts?: { force?: boolean }): Promise<Access>;
  /** A free call that proves a token works. */
  probe(connectionId: string, accessToken: string, signal?: AbortSignal): Promise<{ points?: Points | undefined }>;
  /** Costs costs.page: the caller reserves the budget first. */
  search(connectionId: string, accessToken: string, query: ListQuery, signal?: AbortSignal): Promise<ListPage>;
  /** Costs costs.product: the caller reserves the budget first. */
  productDetails(connectionId: string, accessToken: string, productId: string, signal?: AbortSignal): Promise<DetailResult>;
  /** What the one-account-one-workspace fingerprint is computed from. Must not be equal for two different suppliers. */
  accountRef(accountId: string): string;
  /** present exactly when capabilities.changeAlerts is true */
  readonly alerts?: SupplierAlerts | undefined;
}
