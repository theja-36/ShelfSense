/**
 * A made-up second supplier ("Testco", test/testco/) through the REAL database and engine: connect, search, details,
 * pipeline. Nothing in jobs or migrations knows it; one `providers` row and one adapter are all it takes. The row exists
 * only while this file runs. It also checks that the built-in suppliers' `providers` rows match their adapters.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { builtInSuppliers, createWorker } from "../../src/app.js";
import type { CjClient } from "../../src/cj/client.js";
import { createLogger } from "../../src/log.js";
import type { Runner } from "../../src/runner.js";
import { TESTCO_COSTS, testcoSupplier } from "../testco/adapter.js";
import { admin, callAs, catalogCount, cleanup, connOf, createNode, emptyWorkspace, jobIs, jobStatusIs, ledgerBalanced, LogSink, publicTablesContain, testConfig, usageOf, waitFor, type Conn } from "./helpers.js";

const KEY = "itco";
let runner: Runner; const sink = new LogSink();
const testco = testcoSupplier(KEY, "Testco");
const dropProvider = () => admin`delete from public.providers where key = ${KEY}`;

beforeAll(async () => {
  await cleanup(); await dropProvider();
  await admin`insert into public.providers (key, kind, name, secret_pattern, change_alerts, page_cost, product_cost, daily_points, reserve_floor)
              values (${KEY}, 'supplier', 'Testco', '^tc-', false, ${TESTCO_COSTS.page}, ${TESTCO_COSTS.product}, 1000, 100)`;
  const node = await createNode("testco");
  // no CJ server: nothing here may call CJ (port 1 refuses)
  ({ runner } = createWorker(testConfig(node, "http://127.0.0.1:1/api2.0/v1"), createLogger("debug", sink), undefined, { extraSuppliers: [testco] }));
  await runner.start();
});
afterAll(async () => { await runner?.stop(); await cleanup(); await dropProvider(); await admin.end({ timeout: 5 }); });

async function rowsAs<T>(userId: string, query: string, params: string[]): Promise<T[]> {
  return admin.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`;
    await tx`select set_config('request.jwt.claim.sub', ${userId}, true)`;
    await tx.unsafe("set local role authenticated");
    return (await tx.unsafe(query, params as never[])) as unknown as T[];
  }) as Promise<T[]>;
}
async function connectTestco(apiKey: string): Promise<Conn> {
  const ws = await emptyWorkspace();
  const row = await callAs(ws.userId, "connection_connect", [ws.workspaceId, KEY, "Testco", 1, apiKey], ["uuid", "text", "text", "smallint", "text"]);
  return { ...ws, connectionId: row!.connection_connect as string, key: apiKey };
}

describe("a second supplier, with no change to jobs or database", () => {
  it("connect -> search -> details -> pipeline", async () => {
    const apiKey = `tc-IT${randomBytes(10).toString("hex")}`;
    const c = await connectTestco(apiKey);
    await waitFor("connected", async () => (await connOf(c.connectionId))!.status === "active");

    const search = (await callAs(c.userId, "enqueue_discovery", [c.connectionId, "{}"], ["uuid", "text::jsonb"]))!.enqueue_discovery as string;
    expect(await jobStatusIs(search, "succeeded", "failed")).toMatchObject({ status: "succeeded", points_used: TESTCO_COSTS.page });
    expect(await catalogCount(c.workspaceId)).toBe(3);

    const details = (await callAs(c.userId, "enqueue_hydrate", [c.connectionId, "{TC-1,TC-2,TC-3}"], ["uuid", "text::text[]"]))!.enqueue_hydrate as string;
    expect(await jobStatusIs(details, "succeeded", "failed")).toMatchObject({ status: "succeeded", points_used: 3 * TESTCO_COSTS.product });

    await callAs(c.userId, "pipeline_set", [c.workspaceId, KEY, "{TC-1,TC-2,TC-3}", true], ["uuid", "text", "text::text[]", "boolean"]);
    const products = await rowsAs<{ provider: string; supplier_product_id: string; variants: { stock: Record<string, number | null>; stockSource: string }[] }>(
      c.userId, "select provider, supplier_product_id, variants from public.pipeline_products($1::uuid) order by supplier_product_id", [c.workspaceId]);
    expect(products.map((p) => [p.provider, p.supplier_product_id])).toEqual([[KEY, "TC-1"], [KEY, "TC-2"], [KEY, "TC-3"]]);
    const [stocked, none, noQuantity] = products.map((p) => p.variants[0]!);
    expect(stocked!.stock).toEqual({ DE: 4 });
    expect(none).toMatchObject({ stock: {}, stockSource: "not_provided" });
    expect(noQuantity!.stock).toEqual({ DE: null });                         // a warehouse with no quantity is unknown, not "0 in stock"

    expect(testco.calls).toEqual(expect.arrayContaining(["sign-in", "probe", "search", "details TC-1"]));
    expect(await usageOf(c.workspaceId)).toMatchObject({ used: TESTCO_COSTS.page + 3 * TESTCO_COSTS.product, reserved: 0 });
    expect(await ledgerBalanced(c.workspaceId)).toBe(true);
    expect(sink.text()).not.toContain(apiKey);
    expect(await publicTablesContain(new RegExp(apiKey))).toBe(0);
  });

  it("a key the supplier refuses: the connection says so in that supplier's words", async () => {
    const c = await connectTestco("tc-badITkey0123456789abcdef");
    await jobIs(c.connectionId, "failed");
    expect(await connOf(c.connectionId)).toMatchObject({ status: "invalid_credentials" });
    expect((await admin<{ error_message: string }[]>`select error_message from public.sync_jobs where connection_id = ${c.connectionId}`)[0]!.error_message).toBe(testco.messages.invalid_credentials);
  });

  it("every built-in supplier's database row matches its adapter", async () => {
    for (const adapter of builtInSuppliers({} as CjClient)) {
      const [row] = await admin`select kind, name, page_cost, product_cost, change_alerts from public.providers where key = ${adapter.key}`;
      expect(row).toEqual({ kind: "supplier", name: adapter.name, page_cost: adapter.costs.page, product_cost: adapter.costs.product, change_alerts: adapter.capabilities.changeAlerts });
    }
    const keys = await admin<{ key: string }[]>`select key from public.providers where kind = 'supplier' and key <> ${KEY} order by key`;
    expect(keys.map((k) => k.key)).toEqual(builtInSuppliers({} as CjClient).map((a) => a.key));
  });
});
