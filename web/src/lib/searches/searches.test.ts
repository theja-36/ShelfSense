import { test } from "node:test";
import assert from "node:assert/strict";
import { SaveInput, ScheduleInput, savedParams, scheduledShare, scheduleLine, searchPausedText, searchPointsPerDay, searchSummary } from "./searches";
import { friendlyRpcError } from "../integrations/lifecycle";
import { waitingText } from "../updates/updates";
import { activityLabel, hasHistory } from "../budget/budget";

test("the daily estimate is 50 points per page per run, rounded up", () => {
  assert.equal(searchPointsPerDay(2, 24), 100);
  assert.equal(searchPointsPerDay(5, 12), 500);
  assert.equal(searchPointsPerDay(1, 48), 25);
  assert.equal(searchPointsPerDay(1, 168), 8);              // 50/7 rounded up
  assert.equal(searchPointsPerDay(0, 24), 0);
  assert.equal(scheduledShare(30000), 9000);
  assert.equal(scheduledShare(101), 30);
});

test("saving needs a name and one of the offered schedules", () => {
  assert.deepEqual(SaveInput.parse({ name: "  Lamps  ", hours: "off" }), { name: "Lamps", hours: null });
  assert.equal(SaveInput.parse({ name: "Lamps", hours: "168" }).hours, 168);
  assert.equal(SaveInput.safeParse({ name: "   ", hours: "24" }).success, false);
  assert.equal(SaveInput.safeParse({ name: "x".repeat(61), hours: "24" }).success, false);
  assert.equal(SaveInput.safeParse({ name: "Lamps", hours: "6" }).success, false);
  assert.equal(ScheduleInput.safeParse({ searchId: "nope", hours: "24" }).success, false);
});

test("a stored search is described from known fields only", () => {
  const p = savedParams({ keyWord: "lamp", countryCode: "US", minPrice: 2, maxPrice: 20, maxPages: 2, pageSize: 100, orderBy: 3, other: "<b>" });
  assert.equal(searchSummary(p), "“lamp” · ships to US · price 2–20 · 2 pages");
  assert.equal(searchSummary(savedParams({ maxPages: 1 })), "All listings · 1 page");
  assert.equal(searchSummary(savedParams({ minPrice: 3, maxPages: 1 })), "All listings · price from 3 · 1 page");
  assert.equal(searchSummary(savedParams({ maxPrice: 3, maxPages: 1 })), "All listings · price up to 3 · 1 page");
  assert.deepEqual(savedParams(null).maxPages, 1);
  assert.equal(savedParams({ keyWord: 5 }).keyWord, undefined);
});

test("the schedule line: off, next run, due, waiting for points, turned off", () => {
  const now = Date.parse("2026-11-27T10:00:00Z");
  const base = { every_hours: 24, next_run_at: "2026-11-27T18:30:00Z", skipped_at: null, paused_reason: null };
  assert.match(scheduleLine({ ...base, every_hours: null, next_run_at: null }, 2, now).text, /^Not scheduled/);
  assert.equal(scheduleLine(base, 2, now).text, "Next run after 18:30 UTC.");
  assert.match(scheduleLine({ ...base, next_run_at: "2026-11-27T09:00:00Z" }, 2, now).text, /^Due now/);
  const held = scheduleLine({ ...base, next_run_at: "2026-11-27T09:00:00Z", skipped_at: "2026-11-27T09:00:05Z" }, 2, now);
  assert.equal(held.tone, "warn");
  assert.match(held.text, /needs 100.*30 %/);
  // yesterday's mark says nothing about today
  assert.match(scheduleLine({ ...base, next_run_at: "2026-11-26T09:00:00Z", skipped_at: "2026-11-26T09:00:05Z" }, 2, now).text, /^Due now/);
  // held back earlier today, but an outage has since moved the next run into the future: say when, not "points"
  assert.equal(scheduleLine({ ...base, skipped_at: "2026-11-27T09:00:05Z" }, 2, now).text, "Next run after 18:30 UTC.");
  const off = scheduleLine({ every_hours: null, next_run_at: null, skipped_at: null, paused_reason: "supplier_rejected" }, 2, now);
  assert.equal(off.tone, "bad");
  assert.match(off.text, /5 runs failed in a row.*CJ rejected this search/);
});

test("unknown reasons never show their code", () => {
  assert.doesNotMatch(searchPausedText("weird_internal_code"), /weird_internal_code/);
});

test("scheduled searches have their own label, history link and waiting notice", () => {
  assert.equal(activityLabel("saved_search"), "Scheduled searches");
  assert.equal(hasHistory("saved_search"), true);
  const now = Date.parse("2026-11-27T10:00:00Z");
  assert.match(waitingText("supplier_unavailable", "2026-11-27T11:00:00Z", now, "Scheduled searches")!, /^Scheduled searches are waiting because CJ couldn’t be reached/);
});

test("database refusals become fixed sentences", () => {
  assert.equal(friendlyRpcError({ code: "23505", message: "name_taken" }, "search_save"), "You already have a saved search with that name.");
  assert.equal(friendlyRpcError({ code: "54000", message: "search_limit" }, "search_save"), "You can keep up to 5 saved searches. Delete one first.");
  assert.equal(friendlyRpcError({ code: "55000", message: "sync_busy" }, "failed_retry"), "Something is already being fetched. Wait for it to finish, or stop it first.");
  assert.equal(friendlyRpcError({ code: "22023", message: "mixed_selection" }, "failed_retry"), "Retry products, or the pages of one search, at a time.");
  assert.equal(friendlyRpcError({ code: "22023", message: "invalid name secret-value" }, "search_save"), "Please check the name, the search settings and the schedule.");
  assert.equal(friendlyRpcError({ code: "42501", message: "" }, "failed_retry"), "You need to be a member of this workspace (not a viewer) to do that.");
  assert.equal(friendlyRpcError({ code: "42501", message: "" }, "search_schedule"), "Only workspace admins can do that.");
});
