import { test } from "node:test";
import assert from "node:assert/strict";
import { ConnectAiInput, ConnectInput, ConnectionIdInput, RotateAiInput, RotateInput, firstIssue, friendlyRpcError, statusGuide, LIVE_STATUSES, renewalWarning } from "./lifecycle";

const WS = "11111111-1111-4111-8111-111111111111";
const KEY = "CJUser1@api@0123456789abcdef0123";

test("a normal key is accepted and trimmed (pasted keys carry a trailing newline)", () => {
  const r = ConnectInput.parse({ workspaceId: WS, label: "  My CJ  ", level: "2", key: `  ${KEY}\n` });
  assert.equal(r.key, KEY); assert.equal(r.label, "My CJ"); assert.equal(r.level, 2);
});
test("keys with inner whitespace, too short, or too long are refused with fixed text", () => {
  for (const bad of ["has a space inside the api key 1234", "short", "x".repeat(2049), ""]) {
    const r = ConnectInput.safeParse({ workspaceId: WS, label: "ok", level: 1, key: bad });
    assert.equal(r.success, false, bad.slice(0, 10));
  }
});
test("validation messages never contain the submitted key", () => {
  const secret = "SECRETSECRET ZZZZ 0123456789 with spaces";
  const r = RotateInput.safeParse({ connectionId: WS, key: secret });
  assert.equal(r.success, false);
  const out = firstIssue((r as { error: import("zod").ZodError }).error);
  assert.ok(!JSON.stringify(out).includes("SECRET")); assert.equal(out.field, "key");
});
test("label and level are validated", () => {
  assert.equal(ConnectInput.safeParse({ workspaceId: WS, label: "", level: 1, key: KEY }).success, false);
  assert.equal(ConnectInput.safeParse({ workspaceId: WS, label: "x".repeat(61), level: 1, key: KEY }).success, false);
  assert.equal(ConnectInput.safeParse({ workspaceId: WS, label: "ok", level: 9, key: KEY }).success, false);
  assert.equal(ConnectInput.safeParse({ workspaceId: "nope", label: "ok", level: 1, key: KEY }).success, false);
  assert.equal(ConnectionIdInput.safeParse({ connectionId: "x" }).success, false);
});
test("database errors map to fixed sentences and never echo the DB message", () => {
  const leaky = { code: "22023", message: `invalid secret format: ${KEY}` };
  const text = friendlyRpcError(leaky, "connect");
  assert.ok(!text.includes("CJUser1") && !text.includes("0123456789abcdef"));
  assert.match(friendlyRpcError({ code: "42501", message: "insufficient privilege" }, "disconnect"), /admins/);
  assert.match(friendlyRpcError({ code: "23505", message: "connection_conflict" }, "connect"), /already has a CJ connection/);
  assert.match(friendlyRpcError({ code: "54000", message: "too_soon" }, "recheck"), /wait a few seconds/);
  assert.match(friendlyRpcError({ code: "55000", message: "no_secret" }, "recheck"), /No key is stored/);
  assert.match(friendlyRpcError({ code: "XX000", message: `boom ${KEY}` }, "connect"), /Something went wrong/);
  assert.ok(!friendlyRpcError({ code: "XX000", message: `boom ${KEY}` }, "connect").includes(KEY));
  assert.match(friendlyRpcError(null, "connect"), /Something went wrong/);
});
test("every status has guidance, and problem states always offer a way forward", () => {
  for (const s of ["pending", "verifying", "active", "invalid_credentials", "suspended", "waiting_capacity", "rate_limited", "token_expired", "error"]) {
    const g = statusGuide(s, null);
    assert.ok(g.actions.includes("disconnect"), s);
  }
  assert.ok(statusGuide("invalid_credentials", null).actions.includes("replace"));
  assert.ok(statusGuide("suspended", null).actions.includes("recheck"));
  assert.equal(statusGuide("error", "connection_conflict").headline, "This CJ account can’t be connected here");
  assert.ok(!statusGuide("error", "connection_conflict").actions.includes("recheck"));
});
test("the page keeps refreshing only while something is in flight", () => {
  for (const s of ["verifying", "waiting_capacity", "rate_limited"]) assert.ok(LIVE_STATUSES.has(s));
  for (const s of ["active", "invalid_credentials", "suspended", "error", "disconnected"]) assert.ok(!LIVE_STATUSES.has(s));
});

test("sync errors map to fixed friendly text and never echo the DB message", () => {
  assert.match(friendlyRpcError({ code: "53400", message: "budget_exceeded" }, "sync_run"), /points limit/);
  assert.match(friendlyRpcError({ code: "55000", message: "connection_not_active" }, "sync_run"), /isn’t active/);
  assert.match(friendlyRpcError({ code: "55000", message: "sync_busy" }, "sync_retry"), /already running/);
  assert.match(friendlyRpcError({ code: "55000", message: "nothing_to_retry" }, "sync_retry"), /no failed pages/);
  assert.match(friendlyRpcError({ code: "55000", message: "job state" }, "sync_cancel"), /already finished/);
  assert.match(friendlyRpcError({ code: "42501", message: "insufficient privilege" }, "sync_run"), /not a viewer/);
  assert.match(friendlyRpcError({ code: "22023", message: "invalid params CJUser1@api@secretsecretsecret" }, "sync_run"), /search settings/);
  assert.doesNotMatch(friendlyRpcError({ code: "22023", message: "invalid params CJUser1@api@secretsecretsecret" }, "sync_run"), /secret/);
  assert.match(friendlyRpcError({ code: "42501", message: "x" }, "connect"), /admins/);   // connect flows unchanged
});

test("catalog actions: fixed wording, never the database message", () => {
  assert.match(friendlyRpcError({ code: "54000", message: "selection_full" }, "sync_select"), /shortlist is full/);
  assert.match(friendlyRpcError({ code: "54000", message: "too_soon" }, "recheck"), /wait a few seconds/);
  assert.match(friendlyRpcError({ code: "55000", message: "sync_busy" }, "sync_hydrate"), /already being loaded/);
  assert.match(friendlyRpcError({ code: "55000", message: "sync_busy" }, "sync_run"), /sync is already running/);
  assert.match(friendlyRpcError({ code: "22023", message: "invalid params: MOCK-0001 secret-text" }, "sync_hydrate"), /no longer in your catalog/);
  assert.doesNotMatch(friendlyRpcError({ code: "22023", message: "invalid params: MOCK-0001 secret-text" }, "sync_select"), /secret-text|MOCK/);
  assert.match(friendlyRpcError({ code: "53400", message: "budget_exceeded" }, "sync_hydrate"), /points limit/);
  assert.match(friendlyRpcError({ code: "42501", message: "x" }, "sync_hydrate"), /not a viewer/);
});

test("tracking, schedule and alert errors map to fixed sentences", () => {
  assert.match(friendlyRpcError({ code: "42501" }, "sync_track"), /not a viewer/);
  assert.match(friendlyRpcError({ code: "42501" }, "set_refresh"), /admins/);
  assert.match(friendlyRpcError({ code: "42501" }, "set_alerts"), /admins/);
  assert.match(friendlyRpcError({ code: "54000", message: "tracking_full" }, "sync_track"), /up to 200/);
  assert.match(friendlyRpcError({ code: "54000", message: "too_soon" }, "set_alerts"), /wait a few seconds/);
  assert.match(friendlyRpcError({ code: "55000", message: "no_secret" }, "set_alerts"), /Replace the key/);
  assert.match(friendlyRpcError({ code: "55000", message: "connection_not_active" }, "set_alerts"), /isn’t active/);
});

test("renewal warning only for a working connection after three failures in a row", () => {
  const now = Date.parse("2026-11-27T10:00:00Z");
  assert.equal(renewalWarning("active", 2, "2026-12-20T00:00:00Z", now), null);
  assert.equal(renewalWarning("invalid_credentials", 9, null, now), null);
  assert.match(renewalWarning("active", 3, "2026-12-20T00:00:00Z", now)!, /failed 3 times in a row\. The current access works until 2026-12-20\./);
  assert.match(renewalWarning("active", 4, "2026-11-01T00:00:00Z", now)!, /has expired/);
  assert.doesNotMatch(renewalWarning("active", 3, null, now)!, /current access/);
});

// ── S8a: Anthropic keys ──
const AI = "sk-ant-api03-0123456789abcdef0123456789";

test("an Anthropic key is accepted and trimmed", () => {
  const r = ConnectAiInput.parse({ workspaceId: WS, label: " Claude ", key: ` ${AI}\n` });
  assert.equal(r.key, AI); assert.equal(r.label, "Claude");
  assert.equal(RotateAiInput.parse({ connectionId: WS, key: AI }).key, AI);
});
test("keys of the wrong kind are refused before they leave the server action, without being echoed", () => {
  for (const bad of ["CJUser1@api@0123456789abcdef0123", "sk-proj-0123456789abcdef0123456789", "sk-ant-admin01-SECRET0123456789abcdef", "sk-ant-oat01-SECRET0123456789abcdef", "SK-ANT-api03-SECRET0123456789abcdef", "sk-ant-api03-SECRET with spaces inside", "sk-ant-short"]) {
    const r = ConnectAiInput.safeParse({ workspaceId: WS, label: "ok", key: bad });
    assert.equal(r.success, false, bad.slice(0, 14));
    const out = firstIssue((r as { error: import("zod").ZodError }).error);
    assert.equal(out.field, "key"); assert.ok(!JSON.stringify(out).includes("SECRET") && !JSON.stringify(out).includes(bad), bad.slice(0, 14));
  }
  // and the other way round: an Anthropic key never goes to CJ
  for (const bad of [AI, `  ${AI.toUpperCase()}`]) {
    assert.equal(ConnectInput.safeParse({ workspaceId: WS, label: "ok", level: 1, key: bad }).success, false);
    assert.equal(RotateInput.safeParse({ connectionId: WS, key: bad }).success, false);
  }
});
test("database errors name the right provider and never echo the key", () => {
  assert.match(friendlyRpcError({ code: "23505", message: "connection_conflict" }, "connect", "anthropic"), /already has an Anthropic connection/);
  assert.match(friendlyRpcError({ code: "22023", message: "wrong_key_type" }, "connect", "anthropic"), /regular Anthropic API key/);
  assert.match(friendlyRpcError({ code: "22023", message: "wrong_key_type" }, "rotate", "cj"), /looks like an Anthropic key/);
  assert.doesNotMatch(friendlyRpcError({ code: "22023", message: `wrong_key_type ${AI}` }, "connect", "anthropic"), /0123456789/);
});
test("Anthropic states use Anthropic wording, offer a way forward, and never mention CJ", () => {
  const states: [string, string | null][] = [["pending", null], ["verifying", null], ["active", null], ["invalid_credentials", "invalid_credentials"], ["invalid_credentials", "permission_denied"],
    ["error", "billing"], ["error", "anthropic_unavailable"], ["error", "not_configured"], ["error", "unexpected_response"]];
  for (const [status, code] of states) {
    const g = statusGuide(status, code, "anthropic");
    assert.ok(g.actions.includes("disconnect"), `${status} ${code}`);
    assert.doesNotMatch(`${g.headline ?? ""} ${g.body}`, /\bCJ\b/, `${status} ${code}`);
    assert.ok(g.body.length > 0, `${status} ${code}`);
  }
  assert.match(statusGuide("active", null, "anthropic").body, /doesn’t show whether your account has credit/);
  assert.ok(statusGuide("active", null, "anthropic").actions.includes("recheck"));       // nothing rechecks it on a schedule
  assert.ok(!statusGuide("invalid_credentials", "invalid_credentials", "anthropic").actions.includes("recheck"));
  assert.ok(statusGuide("invalid_credentials", "permission_denied", "anthropic").actions.includes("recheck"));
  assert.match(statusGuide("error", "billing", "anthropic").headline!, /billing/);
  assert.match(statusGuide("error", "anthropic_unavailable", "anthropic").headline!, /couldn’t be reached/);
});
