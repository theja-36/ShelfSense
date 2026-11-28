import { test } from "node:test";
import assert from "node:assert/strict";
import { AlertsInput, RefreshInput, REFRESH_HOURS, alertsFailureText, alertsView, pausedText, refreshPointsPerDay, waitingText } from "./updates";

const ID = "3f2b8c1e-9a4d-4e7b-8c21-5d6f7a8b9c0d";

test("projected points per day", () => {
  assert.equal(refreshPointsPerDay(0, 24), 0);
  assert.equal(refreshPointsPerDay(50, 24), 500);
  assert.equal(refreshPointsPerDay(200, 6), 8000);
  assert.equal(refreshPointsPerDay(1, 168), 2);        // rounded up, never shown as free
});

test("the schedule input accepts only the offered choices", () => {
  assert.equal(RefreshInput.parse({ connectionId: ID, hours: "off" }).hours, null);
  for (const h of REFRESH_HOURS) assert.equal(RefreshInput.parse({ connectionId: ID, hours: String(h) }).hours, h);
  for (const bad of ["1", "0", "-6", "24.5", "", "forever"]) assert.equal(RefreshInput.safeParse({ connectionId: ID, hours: bad }).success, false, bad);
  assert.equal(RefreshInput.safeParse({ connectionId: "x", hours: "24" }).success, false);
  assert.equal(AlertsInput.parse({ connectionId: ID, enabled: "false" }).enabled, false);
  assert.equal(AlertsInput.safeParse({ connectionId: ID, enabled: "yes" }).success, false);
});

test("alert states offer only actions that make sense", () => {
  assert.deepEqual(["off", "pending", "on", "disabling", "closed"].map((s) => [alertsView(s).canEnable, alertsView(s).canDisable]),
    [[true, false], [false, true], [false, true], [false, false], [true, true]]);
  assert.equal(alertsView(undefined).label, "Off");
});

test("failure text never repeats the code or stored message", () => {
  for (const code of ["webhook_url_missing", "supplier_rejected_webhook", "budget_exceeded", "something_new", "<script>", null]) {
    const t = alertsFailureText(code);
    assert.ok(t.length > 10);
    if (code) assert.ok(!t.includes(code));
  }
  assert.match(pausedText("invalid_credentials"), /5 runs failed.*rejected your key/);
  assert.doesNotMatch(pausedText("weird_code"), /weird_code/);
});

test("waiting updates: says why and until when, only while the wait lasts, from fixed words", () => {
  const now = Date.parse("2026-11-27T10:00:00Z");
  assert.equal(waitingText("supplier_unavailable", "2026-11-27T10:30:00Z", now), "Automatic updates are waiting because CJ couldn’t be reached. They stay on and try again after 10:30 UTC.");
  assert.match(waitingText("ip_limit", "2026-11-28T01:00:00Z", now)!, /server address.*after 28 Nov, 01:00 UTC/);
  assert.match(waitingText("<script>", "2026-11-27T10:30:00Z", now)!, /because CJ had a problem/);
  assert.equal(waitingText("supplier_unavailable", "2026-11-27T10:00:00Z", now), null);
  assert.equal(waitingText("supplier_unavailable", null, now), null);
  assert.equal(waitingText("supplier_unavailable", "nonsense", now), null);
});
