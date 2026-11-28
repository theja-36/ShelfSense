import { test } from "node:test";
import assert from "node:assert/strict";
import { SUPPLIERS, parseProductId, productIdFor, supplierByKey, supplierName } from "./registry";

test("a product id names its supplier and that supplier's own id, and reads back", () => {
  assert.equal(productIdFor("cj", "A-1_b"), "cj-A-1_b");
  assert.deepEqual(parseProductId("cj-A-1_b"), { provider: "cj", pid: "A-1_b" });
  assert.notEqual(productIdFor("cj", "7"), productIdFor("other", "7"));
});

test("demo product ids and odd input are not mistaken for supplier products", () => {
  for (const id of ["p001", "", "cj-", "-7", "CJ-7", "cj-a b", "cj-../x", "cj-" + "x".repeat(65)]) assert.equal(parseProductId(id), null, id);
});

test("every supplier has what the screens need, and keys cannot break a product id", () => {
  for (const s of SUPPLIERS) {
    assert.match(s.key, /^[a-z][a-z0-9_]{1,19}$/);
    assert.ok(s.name && s.title && s.blurb && s.keyPlaceholder && s.keyHelp, s.key);
    assert.ok(s.qpsByLevel.length >= 1 && s.costs.page > 0 && s.costs.product > 0 && s.dailyPoints > 0, s.key);
    assert.equal(supplierByKey(s.key), s);
  }
  assert.equal(supplierByKey("anthropic"), undefined, "the AI service is not a supplier");
  assert.equal(supplierName("nosuchsupplier"), "your supplier");
});
