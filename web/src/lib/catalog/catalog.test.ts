import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQuery, likeTerm, rangeFor, pageCount, hrefFor, SelectInput, HydrateOneInput, priceText, hydrateCost, stockText, mmToCm, isHttpUrl, PAGE_SIZE, TrackInput, TrackSelectedInput, chunks } from "./catalog";

test("defaults when nothing is given", () => {
  assert.deepEqual(parseQuery({}), { q: "", category: "", min: undefined, max: undefined, sort: "newest", hydrated: "", tracked: "", page: 1 });
});
test("values are trimmed, bounded and typed; junk falls back instead of throwing", () => {
  const q = parseQuery({ q: "  lamp  ", min: "5", max: "abc", sort: "drop table", page: "-3", hydrated: "maybe", category: "x".repeat(200) });
  assert.equal(q.q, "lamp"); assert.equal(q.min, 5); assert.equal(q.max, undefined); assert.equal(q.sort, "newest"); assert.equal(q.page, 1); assert.equal(q.hydrated, "");
  assert.equal(q.category.length, 80);
  assert.equal(parseQuery({ page: "7" }).page, 7);
  assert.equal(parseQuery({ q: ["a", "b"] }).q, "a");                         // repeated params: the first wins
  assert.equal(parseQuery({ min: "-1" }).min, undefined);
});
test("a typed search can never become a pattern or filter syntax", () => {
  assert.equal(likeTerm("50%_off"), "50\\%\\_off");
  assert.equal(likeTerm("a,b)or(c.eq.1"), "a b or c.eq.1");
  assert.equal(likeTerm(' "x*" '), "x");
  assert.equal(likeTerm("back\\slash"), "back\\\\slash");
});
test("paging maths", () => {
  assert.deepEqual(rangeFor(1), [0, PAGE_SIZE - 1]); assert.deepEqual(rangeFor(3), [2 * PAGE_SIZE, 3 * PAGE_SIZE - 1]);
  assert.equal(pageCount(0), 1); assert.equal(pageCount(25), 1); assert.equal(pageCount(26), 2);
});
test("links keep filters and drop defaults", () => {
  const q = parseQuery({ q: "lamp", sort: "title", page: "2" });
  assert.equal(hrefFor(q), "/app/catalog?q=lamp&sort=title&page=2");
  assert.equal(hrefFor(q, { page: 1 }), "/app/catalog?q=lamp&sort=title");
  assert.equal(hrefFor(parseQuery({})), "/app/catalog");
});
test("one run's new products: the run id is kept across pages, anything else is ignored", () => {
  const run = "0b6f0c3e-2f9a-4a53-9d7e-0c6a1b2d3e4f";
  const q = parseQuery({ run, page: "2" });
  assert.equal(q.run, run);
  assert.equal(hrefFor(q), `/app/catalog?run=${run}&page=2`);
  assert.equal(parseQuery({ run: "1 or 1=1" }).run, undefined);
});
test("action inputs are validated before the server is called", () => {
  assert.equal(SelectInput.safeParse({ provider: "cj", pid: "MOCK-0001", selected: "true" }).data?.selected, true);
  assert.equal(SelectInput.safeParse({ provider: "cj", pid: "MOCK-0001", selected: "false" }).data?.selected, false);
  assert.equal(SelectInput.safeParse({ provider: "cj", pid: "a b", selected: "true" }).success, false);
  assert.equal(SelectInput.safeParse({ provider: "cj", pid: "x'; drop", selected: "true" }).success, false);
  assert.equal(SelectInput.safeParse({ provider: "cj", pid: "MOCK-1", selected: "yes" }).success, false);
  assert.equal(SelectInput.safeParse({ provider: "nosuchsupplier", pid: "MOCK-1", selected: "true" }).success, false, "only suppliers in the registry");
  assert.equal(HydrateOneInput.safeParse({ connectionId: "nope", provider: "cj", pid: "A" }).success, false);
});
test("display helpers", () => {
  assert.equal(priceText(null, null), "—"); assert.equal(priceText(5, 5), "USD 5.00"); assert.equal(priceText(5, 7.5, "EUR"), "EUR 5.00–7.50");
  assert.equal(hydrateCost(7), 70); assert.equal(stockText(1234), "1,234"); assert.equal(stockText(null), "—"); assert.equal(mmToCm(125), "12.5 cm");
  assert.equal(isHttpUrl("https://a.example/x.jpg"), true); assert.equal(isHttpUrl("javascript:alert(1)"), false); assert.equal(isHttpUrl("https://a.example/x\"onerror=1"), false);
});

test("tracked filter survives paging; track input is strict; chunking keeps every id", () => {
  const q = parseQuery({ tracked: "yes", page: "2" });
  assert.equal(q.tracked, "yes");
  assert.equal(hrefFor(q), "/app/catalog?tracked=yes&page=2");
  assert.equal(parseQuery({ tracked: "' or 1=1" }).tracked, "");
  assert.equal(TrackInput.parse({ provider: "cj", pid: "P-1", tracked: "false" }).tracked, false);
  assert.equal(TrackInput.safeParse({ provider: "cj", pid: "P 1", tracked: "true" }).success, false);
  assert.equal(TrackSelectedInput.safeParse({ provider: "cj", tracked: "1" }).success, false);
  const ids = Array.from({ length: 201 }, (_, i) => `P${i}`);
  assert.deepEqual(chunks(ids, 100).map((c) => c.length), [100, 100, 1]);
  assert.deepEqual(chunks(ids, 100).flat(), ids);
  assert.deepEqual(chunks([], 100), []);
});
