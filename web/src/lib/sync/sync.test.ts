import { test } from "node:test";
import assert from "node:assert/strict";
import { RunInput, toParams, jobLine, failureText, itemText, itemLabel, budgetPct, maxPoints } from "./sync";

const CID = "11111111-1111-4111-8111-111111111111";

test("defaults: 2 pages x 100, only filled filters are sent", () => {
  const r = RunInput.parse({ connectionId: CID, keyWord: "  ", countryCode: "", minPrice: "", maxPrice: "" });
  assert.deepEqual(toParams(r), { maxPages: 2, pageSize: 100 });
});
test("filters are trimmed, upper-cased and typed", () => {
  const r = RunInput.parse({ connectionId: CID, keyWord: " desk lamp ", countryCode: "us", minPrice: "5", maxPrice: "20.5", maxPages: "3", pageSize: "50" });
  assert.deepEqual(toParams(r), { maxPages: 3, pageSize: 50, keyWord: "desk lamp", countryCode: "US", minPrice: 5, maxPrice: 20.5 });
});
test("cost caps are enforced before the server is called", () => {
  assert.equal(RunInput.safeParse({ connectionId: CID, maxPages: "6" }).success, false);
  assert.equal(RunInput.safeParse({ connectionId: CID, maxPages: "0" }).success, false);
  assert.equal(RunInput.safeParse({ connectionId: CID, pageSize: "200" }).success, false);
  assert.equal(RunInput.safeParse({ connectionId: CID, countryCode: "USA" }).success, false);
  assert.equal(RunInput.safeParse({ connectionId: CID, minPrice: "-1" }).success, false);
  assert.equal(RunInput.safeParse({ connectionId: CID, minPrice: "10", maxPrice: "5" }).success, false);
  assert.equal(RunInput.safeParse({ connectionId: CID, keyWord: "x".repeat(81) }).success, false);
  assert.equal(RunInput.safeParse({ connectionId: "nope" }).success, false);
});
test("maxPoints is pages x 50", () => { assert.equal(maxPoints(5), 250); });
test("job lines use fixed text per state and never the stored message", () => {
  assert.equal(jobLine({ status: "running", pages_planned: 5 }, 2).detail, "2 of 5 pages");
  assert.equal(jobLine({ status: "running", cancel_requested: true }, 1).label, "Stopping…");
  assert.equal(jobLine({ status: "partially_failed" }, 3).tone, "warn");
  assert.equal(jobLine({ status: "cancelled" }, 1).tone, "idle");
  assert.equal(jobLine({ status: "failed", error_code: "budget_exceeded" }, 0).tone, "bad");
  assert.match(jobLine({ status: "failed", error_code: "weird<script>" }, 0).detail, /didn’t finish/);
});
test("failure and item text tables fall back safely", () => {
  assert.match(failureText("run_points_cap"), /points limit/);
  assert.match(failureText(undefined), /didn’t finish/);
  assert.match(itemText("bad_shape"), /couldn’t read/);
  assert.match(itemText("zzz"), /couldn’t be fetched/);
});
test("budget percentage is clamped", () => {
  assert.equal(budgetPct(100, 50, 300), 50);
  assert.equal(budgetPct(400, 0, 300), 100);
  assert.equal(budgetPct(0, 0, 0), 100);
});

test("hydrate runs talk about products, not pages", () => {
  assert.equal(jobLine({ status: "running", pages_planned: 5 }, 2, "hydrate").detail, "2 of 5 products");
  assert.match(jobLine({ status: "partially_failed", pages_planned: 3 }, 2, "hydrate").detail, /products could not be read/);
  assert.match(itemText("not_found"), /no longer lists/);
  assert.equal(itemLabel("page:3"), "Page 3"); assert.equal(itemLabel("pid:MOCK-0007"), "Product MOCK-0007"); assert.equal(itemLabel("zzz"), "Item");
});

test("a single product or page is not pluralised", () => {
  assert.equal(jobLine({ status: "succeeded", pages_planned: 1 }, 1, "hydrate").detail, "1 of 1 product");
  assert.equal(jobLine({ status: "succeeded", pages_planned: 3 }, 1, "hydrate").detail, "1 of 3 products");
  assert.equal(jobLine({ status: "succeeded", pages_planned: 1 }, 1).detail, "1 of 1 page");
});

test("a queued run says what it is waiting for", () => {
  assert.match(jobLine({ status: "queued", error_code: "ip_limit" }, 0).detail, /server address/);
  assert.match(jobLine({ status: "queued", error_code: "supplier_unavailable" }, 0).detail, /couldn’t be reached/);
  assert.match(jobLine({ status: "queued", error_code: "quota" }, 0).detail, /asked us to wait/);
  assert.match(jobLine({ status: "queued", error_code: "<x>" }, 0).detail, /pick this up/);
  assert.match(failureText("ip_limit"), /server address/);
  assert.match(failureText("rate_limit"), /asking us to wait/);
});
