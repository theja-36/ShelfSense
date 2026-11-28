/** The adapters one engine process has, and how a job finds its own. */
import type { Handler, HandlerCtx, Outcome } from "../runner.js";
import type { SupplierAdapter } from "./contract.js";

export type Suppliers = ReadonlyMap<string, SupplierAdapter>;

export function supplierSet(adapters: readonly SupplierAdapter[]): Suppliers {
  const set = new Map<string, SupplierAdapter>();
  for (const a of adapters) {
    if (set.has(a.key)) throw new Error(`two adapters for supplier "${a.key}"`);
    set.set(a.key, a);
  }
  return set;
}

/** Runs the job with the adapter the database named ("_provider"). A supplier this engine does not know is refused. */
export function forSupplier(suppliers: Suppliers, run: (supplier: SupplierAdapter, ctx: HandlerCtx) => Promise<Outcome>): Handler {
  return async (ctx) => {
    const provider = ctx.job.params._provider;
    const supplier = typeof provider === "string" ? suppliers.get(provider) : undefined;
    if (!supplier) return { kind: "fail", code: "unsupported_provider", message: "This worker cannot run jobs for that connection.", retryable: false };
    return run(supplier, ctx);
  };
}
