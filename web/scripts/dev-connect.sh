#!/usr/bin/env bash
# Acts as a test admin through PostgREST (exactly what the browser would do) to create a connection and store a MOCK CJ key,
# so S2 can be exercised without the S3 UI. Local stack only; the keys are fake and only the mock CJ server understands them.
#   bash scripts/dev-connect.sh <none|valid|invalid|suspended|iplimit|ratelimit|429|flaky|503|hang|badshape>
# Reuse an account:  DEV_EMAIL=... DEV_PASSWORD=... bash scripts/dev-connect.sh valid   (a NEW workspace is created each run)
# Simulate "same CJ account in two workspaces":  DEV_CJ_USER=CJUser4242 bash scripts/dev-connect.sh valid  (run twice)
set -euo pipefail
cd "$(dirname "$0")/.."
SCENARIO="${1:-}"
case "$SCENARIO" in
  none) MARK=none;; valid) MARK=mockok;; invalid) MARK=mockinvalid;; suspended) MARK=mocksuspended;; iplimit) MARK=mockiplimit;; ratelimit) MARK=mockratelimit;;
  429) MARK=mock429;; flaky) MARK=mockflaky;; 503) MARK=mock503;; hang) MARK=mockhang;; badshape) MARK=mockbadshape;;
  *) echo "usage: $0 <none|valid|invalid|suspended|iplimit|ratelimit|429|flaky|503|hang|badshape>"; exit 2;;
esac
API="${API_URL:-http://127.0.0.1:54421}"
case "$API" in http://127.0.0.1:*|http://localhost:*) ;; *) echo "dev-connect only talks to the LOCAL stack (got: $API)"; exit 2;; esac
KEY="${PUBLISHABLE_KEY:-$(grep -E '^NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=' .env.local 2>/dev/null | cut -d= -f2-)}"
[ -z "$KEY" ] && { echo "Set PUBLISHABLE_KEY or create web/.env.local"; exit 2; }
export API KEY SCENARIO MARK
python3 - <<'PY'
import json, os, secrets, sys, urllib.request, urllib.error
API, KEY, MARK, SCEN = os.environ["API"], os.environ["KEY"], os.environ["MARK"], os.environ["SCENARIO"]
def call(path, body, token=None):
    h = {"apikey": KEY, "Content-Type": "application/json"}
    if token: h["Authorization"] = "Bearer " + token
    r = urllib.request.Request(API + path, data=json.dumps(body).encode(), headers=h, method="POST")
    try:
        with urllib.request.urlopen(r) as x: return x.status, json.loads(x.read().decode() or "null")
    except urllib.error.HTTPError as e: return e.code, e.read().decode()[:200]
email, pw = os.environ.get("DEV_EMAIL"), os.environ.get("DEV_PASSWORD")
fresh = not (email and pw)
if fresh:
    email, pw = f"dev-{secrets.token_hex(3)}@example.com", secrets.token_urlsafe(14)
    s, b = call("/auth/v1/signup", {"email": email, "password": pw})
else:
    s, b = call("/auth/v1/token?grant_type=password", {"email": email, "password": pw})
tok = b.get("access_token") if isinstance(b, dict) else None
if not tok: print("auth failed:", s, b); sys.exit(3)
s, ws = call("/rest/v1/rpc/create_workspace", {"p_name": f"dev-{SCEN}-{secrets.token_hex(2)}"}, tok)
# the app sends users with an un-onboarded workspace to /onboarding; mark it done so the Integrations page is reachable
def patch(path, body, token):
    r = urllib.request.Request(API + path, data=json.dumps(body).encode(), headers={"apikey": KEY, "Content-Type": "application/json", "Authorization": "Bearer " + token}, method="PATCH")
    try:
        with urllib.request.urlopen(r) as x: return x.status
    except urllib.error.HTTPError as e: return e.code
if patch(f"/rest/v1/workspaces?id=eq.{ws}", {"onboarded": True}, tok) >= 300: print("note: could not mark the workspace onboarded; finish /onboarding in the browser")
if SCEN == "none":
    print(f"scenario: none (a workspace with NO connection, to try the Connect flow in the UI)")
    if fresh: print(f"NEW test login (local only):  {email}  /  {pw}")
    sys.exit(0)
s, cid = call("/rest/v1/rpc/connection_create", {"p_workspace": ws, "p_provider": "cj", "p_label": f"Mock CJ ({SCEN})", "p_account_level": 1}, tok)
if s >= 300: print("connection_create failed:", s, cid); sys.exit(3)
user = os.environ.get("DEV_CJ_USER") or "CJUser" + str(secrets.randbelow(90000) + 10000)
mock_key = f"{user}@api@{MARK}{secrets.token_hex(8)}"
s, r = call("/rest/v1/rpc/connection_store_secret", {"p_connection": cid, "p_secret": mock_key}, tok)
print(f"store_secret -> HTTP {s}")
print(f"scenario: {SCEN}   mock CJ account: {user}   connection: {cid}")
if fresh: print(f"NEW test login (local only):  {email}  /  {pw}")
print("Open http://localhost:3000/app/settings/integrations and watch the card (Verifying… -> result). Needs: mock CJ + worker running.")
PY
