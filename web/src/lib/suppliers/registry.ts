/**
 * The suppliers this product has an adapter for, as the web app needs to know them.
 * Pure and import-free on purpose: an engine test reads this file and checks it against the engine's adapters and the
 * database's `providers` rows, so costs and abilities cannot drift apart. How to add one: docs/08-adding-a-supplier.md.
 */
export interface Supplier {
  /** the database's provider key; also the first part of a product id */
  key: string;
  /** short name used inside sentences */
  name: string;
  title: string;
  blurb: string;
  keyPlaceholder: string;
  keyHelp: string;
  /** requests per second by account level, level 1 first */
  qpsByLevel: readonly number[];
  /** points one search page / one product-details request costs */
  costs: { page: number; product: number };
  /** daily points assumed until the supplier reports a total */
  dailyPoints: number;
  changeAlerts: boolean;
}

export const CJ: Supplier = {
  key: "cj",
  name: "CJ",
  title: "CJ Dropshipping",
  blurb: "Search CJ products, read details, variants, stock and prices, and optionally receive product-change alerts. Arcatic never places orders, and changes nothing in your CJ account unless you turn alerts on.",
  keyPlaceholder: "CJxxxxxxx@api@…",
  keyHelp: "Copy it from the API settings of your own CJ account.",
  qpsByLevel: [1, 2, 4, 6, 6],
  costs: { page: 50, product: 10 },
  dailyPoints: 50_000,
  changeAlerts: true,
};

export const SUPPLIERS: readonly Supplier[] = [CJ];
/** Screens show one supplier at a time; choosing between several is not built yet. */
export const DEFAULT_SUPPLIER = CJ;

export const supplierByKey = (key: string): Supplier | undefined => SUPPLIERS.find((s) => s.key === key);
export const supplierName = (key: string): string => supplierByKey(key)?.name ?? "your supplier";

/** One id for a supplier's product, unique across suppliers: used in addresses, approvals and drafts. */
export const productIdFor = (provider: string, pid: string) => `${provider}-${pid}`;
const PRODUCT_ID = /^([a-z][a-z0-9_]{1,19})-([A-Za-z0-9_-]{1,64})$/;
export function parseProductId(id: string): { provider: string; pid: string } | null {
  const m = PRODUCT_ID.exec(id);
  return m ? { provider: m[1]!, pid: m[2]! } : null;
}
