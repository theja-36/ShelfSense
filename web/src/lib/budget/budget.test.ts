import { test } from "node:test";
import assert from "node:assert/strict";
import { CAP_CHOICES, CapInput, activityLabel, budgetNotice, csvCell, dayLabel, hasHistory, ledgerCsv, receiptText, recentDays, usedPct, utcWhen, type BudgetStatus, type LedgerRow } from "./budget";

const base: BudgetStatus = {
  period_key: "2026-11-27", used: 1000, reserved: 0, limit: 30000, remaining: 29000, resets_at: "2026-11-28T00:00:00Z",
  share_pct: 60, ceiling_pct: 60, cap_pct: null, override_until: null,
  supplier_total: 50000, supplier_remaining: 49000, supplier_used_today: 1000, supplier_seen_at: "2026-11-27T09:05:00Z",
  reserve_points: 10000, floor_room: 39000, state: "ok", blocked_by: null,
};

test("no banner while everything is fine, or without a connection", () => {
  assert.equal(budgetNotice(base), null);
  assert.equal(budgetNotice({ ...base, state: "none" }), null);
  assert.equal(budgetNotice(null), null);
  assert.equal(budgetNotice(undefined), null);
});

test("80 % warning says how much is in use and when it resets", () => {
  const n = budgetNotice({ ...base, used: 24000, remaining: 6000, state: "warning" })!;
  assert.equal(n.tone, "warn");
  assert.match(n.title, /^80 % of today’s CJ points limit/);
  assert.match(n.body, /6,000 points are left/);
  assert.match(n.body, /00:00 UTC/);
});

test("a used-up limit says so, names the own cap, and keeps saved work", () => {
  const n = budgetNotice({ ...base, used: 15000, limit: 15000, remaining: 0, share_pct: 30, cap_pct: 30, state: "blocked", blocked_by: "share" })!;
  assert.equal(n.tone, "bad");
  assert.equal(n.title, "Today’s CJ points limit is used up");
  assert.match(n.body, /15,000 of 15,000/);
  assert.match(n.body, /Your own cap is 30 %/);
  assert.match(n.body, /resets at 00:00 UTC/);
  assert.match(n.body, /already saved is kept/);
  assert.doesNotMatch(budgetNotice({ ...base, used: 30000, remaining: 0, state: "blocked", blocked_by: "share" })!.body, /own cap/);
});

test("the reserve is named as the reason, with CJ's figure and when it was reported", () => {
  const n = budgetNotice({ ...base, supplier_remaining: 9000, remaining: 0, floor_room: 0, state: "blocked", blocked_by: "reserve" })!;
  assert.equal(n.title, "Paused to keep CJ points for your other tools");
  assert.match(n.body, /9,000 points left \(09:05 UTC\)/);
  assert.match(n.body, /10,000 of them are kept/);
  assert.match(n.body, /00:00 UTC/);
  const w = budgetNotice({ ...base, supplier_remaining: 10040, remaining: 40, floor_room: 40, state: "warning", blocked_by: "reserve" })!;
  assert.equal(w.tone, "warn");
  assert.match(w.title, /Only 40 CJ points/);
});

test("cap input: only the offered choices, or back to standard", () => {
  assert.deepEqual(CapInput.parse({ pct: "standard" }), { pct: null });
  assert.deepEqual(CapInput.parse({ pct: "30" }), { pct: 30 });
  for (const bad of ["60", "61", "80", "9", "0", "-10", "30.5", "", "abc"]) assert.equal(CapInput.safeParse({ pct: bad }).success, false, bad);
  assert.ok(CAP_CHOICES.every((c) => c >= 10 && c < 60));
});

test("times are shown in UTC, with the date when it is another day", () => {
  assert.equal(utcWhen("2026-11-27T23:59:00+00:00", "2026-11-27"), "23:59 UTC");
  assert.equal(utcWhen("2026-11-26T01:02:00+00:00", "2026-11-27"), "26 Nov, 01:02 UTC");
  assert.equal(utcWhen("2026-11-27T20:30:00-05:00", "2026-11-27"), "28 Nov, 01:30 UTC");
  assert.equal(utcWhen("nonsense"), "unknown");
  assert.equal(dayLabel("2026-01-05"), "5 Jan");
});

test("used percentage is bounded and treats no limit as full", () => {
  assert.equal(usedPct(50, 25, 100), 75);
  assert.equal(usedPct(500, 0, 100), 100);
  assert.equal(usedPct(0, 0, 0), 100);
  assert.equal(usedPct(4990, 0, 5000), 99);       // 10 points left is not "100 %"
  assert.equal(usedPct(4000, 0, 5000), 80);
});

test("activity and receipt wording", () => {
  assert.equal(activityLabel("discovery"), "Product searches");
  assert.equal(activityLabel(null), "Other");
  assert.equal(activityLabel("<script>"), "Other");
  assert.equal(hasHistory("webhook_sync"), false);
  assert.equal(hasHistory("hydrate"), true);
  assert.deepEqual(receiptText({ status: "charged", points: 50, pct: null, job_kind: "discovery" }), { what: "Product searches", outcome: "Charged", points: 50 });
  assert.equal(receiptText({ status: "charged", points: 0, pct: null, job_kind: "hydrate" }).outcome, "Not charged");
  assert.equal(receiptText({ status: "returned", points: 0, pct: null, job_kind: "hydrate" }).outcome, "Not charged");
  assert.match(receiptText({ status: "assumed", points: 30, pct: null, job_kind: "refresh" }).outcome, /Counted as spent/);
  assert.equal(receiptText({ status: "cap", points: 0, pct: 30, job_kind: null }).outcome, "Set to 30 %");
  assert.equal(receiptText({ status: "cap", points: 0, pct: null, job_kind: null }).outcome, "Removed");
  assert.equal(receiptText({ status: "override", points: 0, pct: 70, job_kind: null }).points, null);
});

test("recent days: newest first, with that day's work, biggest first", () => {
  const days = recentDays(
    [{ period_key: "2026-11-26", used: 60, reserved: 0, limit_snapshot: 30000 }, { period_key: "2026-11-27", used: 50, reserved: 10, limit_snapshot: 15000 }],
    [{ period_key: "2026-11-27", kind: "hydrate", points: 10 }, { period_key: "2026-11-27", kind: "discovery", points: 50 }],
  );
  assert.equal(days[0]!.day, "2026-11-27");
  assert.equal(days[0]!.points, 60);
  assert.deepEqual(days[0]!.parts.map((p) => p.kind), ["discovery", "hydrate"]);
  assert.deepEqual(days[1]!.parts, []);
});

test("CSV: quoting, no spreadsheet formulas, negative numbers stay numbers", () => {
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  assert.equal(csvCell("=1+1"), "'=1+1");
  assert.equal(csvCell("@x"), "'@x");
  assert.equal(csvCell("-2+3"), "'-2+3");
  assert.equal(csvCell(-50), "-50");
  assert.equal(csvCell(null), "");
});

test("CSV: one line per ledger entry, and nothing about who", () => {
  const rows: LedgerRow[] = [
    { id: 2, created_at: "2026-11-27T10:00:00+00:00", period_key: "2026-11-27", kind: "refund", delta: -50, job_id: "j1", reservation_id: "h1", meta: {} },
    { id: 1, created_at: "2026-11-27T09:00:00+00:00", period_key: "2026-11-27", kind: "cap", delta: 0, job_id: null, reservation_id: null, meta: { pct: 30, by: "11111111-secret-user" } },
  ];
  const csv = ledgerCsv(rows, new Map([["j1", "discovery"]]));
  const lines = csv.trimEnd().split("\r\n");
  assert.equal(lines[0], "time_utc,day_utc,entry,points_change,activity,run_id,hold_id,share_pct");
  assert.equal(lines[1], "2026-11-27T10:00:00+00:00,2026-11-27,returned,-50,Product searches,j1,h1,");
  assert.equal(lines[2], "2026-11-27T09:00:00+00:00,2026-11-27,own_cap,0,,,,30");
  assert.doesNotMatch(csv, /secret-user/);
});
