/** The web app keeps its own short list of suppliers. It must say the same as the engine's adapters. */
import { describe, expect, it } from "vitest";
import { builtInSuppliers } from "../../src/app.js";
import type { CjClient } from "../../src/cj/client.js";

interface WebSupplier { key: string; name: string; costs: { page: number; product: number }; changeAlerts: boolean }
// imported by URL: the web app is a separate package with its own compiler settings
const web = (await import(new URL("../../../web/src/lib/suppliers/registry.ts", import.meta.url).href)) as { SUPPLIERS: WebSupplier[] };
const engine = builtInSuppliers({} as CjClient);

describe("web and engine supplier lists", () => {
  it("name the same suppliers, and no made-up one", () => {
    expect(web.SUPPLIERS.map((s) => s.key).sort()).toEqual(engine.map((s) => s.key).sort());
    expect(engine.map((s) => s.key)).toEqual(["cj"]);
  });
  it.each(engine)("agree on $key", (adapter) => {
    const listed = web.SUPPLIERS.find((s) => s.key === adapter.key)!;
    expect(listed).toMatchObject({ name: adapter.name, costs: adapter.costs, changeAlerts: adapter.capabilities.changeAlerts });
  });
});
