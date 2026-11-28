import { test } from "node:test";
import assert from "node:assert/strict";
import { groupFailures, ItemsInput, retryCost, retryLimit, type FailedRow } from "./failures";
import { itemText } from "../sync/sync";
import { hrefFor, parseQuery } from "../catalog/catalog";

const row = (item_id: number, group_key: string, group_label: string): FailedRow => ({ item_id, item_key: "x", code: null, failed_at: "2026-11-27T10:00:00Z", label: `#${item_id}`, group_key, group_label, job_id: "j", total: 3 });

test("entries are grouped by what can be retried together, keeping their order", () => {
  const g = groupFailures([row(9, "search:cj:a", "Search A"), row(8, "products:cj", "Products"), row(7, "search:cj:a", "Search A")]);
  assert.deepEqual(g.map((x) => [x.key, x.products, x.rows.map((r) => r.item_id)]), [["search:cj:a", false, [9, 7]], ["products:cj", true, [8]]]);
});

test("retry limits and cost follow the run limits", () => {
  assert.equal(retryLimit(true), 25);
  assert.equal(retryLimit(false), 20);
  assert.equal(retryCost(true, 3), 30);
  assert.equal(retryCost(false, 3), 150);
});

test("only positive whole item ids are accepted", () => {
  assert.deepEqual(ItemsInput.parse({ items: ["1", "22"] }).items, [1, 22]);
  assert.equal(ItemsInput.safeParse({ items: [] }).success, false);
  assert.equal(ItemsInput.safeParse({ items: ["0"] }).success, false);
  assert.equal(ItemsInput.safeParse({ items: ["1.5"] }).success, false);
  assert.equal(ItemsInput.safeParse({ items: ["1; drop"] }).success, false);
});

test("every recorded reason has its own sentence and unknown ones stay generic", () => {
  for (const code of ["supplier_unavailable", "ip_limit", "rate_limit", "quota", "budget_exceeded", "run_points_cap", "invalid_credentials", "connection_not_active", "supplier_rejected", "lease_expired", "not_found", "bad_shape"]) {
    assert.notEqual(itemText(code), "This couldn’t be fetched.", code);
  }
  assert.equal(itemText("<script>"), "This couldn’t be fetched.");
});

test("the catalog can show only what one run found, and drops anything that is not an id", () => {
  const id = "0b6f0c8e-9a53-4d1f-8f55-1d6a2f1b7c10";
  const q = parseQuery({ run: id });
  assert.equal(q.run, id);
  assert.equal(hrefFor(q, { page: 2 }), `/app/catalog?run=${id}&page=2`);
  assert.equal(hrefFor(q, { run: undefined }), "/app/catalog");
  assert.equal(parseQuery({ run: "' or 1=1" }).run, undefined);
});
