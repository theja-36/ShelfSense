#!/usr/bin/env bash
# Secret-leak experiment (Phase 3 / S1). Pushes CANARY credentials through the real write path
# (browser-equivalent PostgREST call with a user JWT) — on success AND on failure — then looks for the canaries in:
#   Postgres/PostgREST/Kong/Auth/Realtime/Storage container logs, a pg_dump of public+vault, and every public table.
# A deliberate POSITIVE CONTROL (a literal statement that Postgres logs on error) proves the log scan is not blind.
# Local stack only. Never uses a real credential.
set -u
cd "$(dirname "$0")/.."
PROJECT="${SUPABASE_PROJECT_ID:-arcatic-inventory}"
API="${API_URL:-http://127.0.0.1:54421}"
KEY="${PUBLISHABLE_KEY:-$(grep -E '^NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=' .env.local 2>/dev/null | cut -d= -f2-)}"
DB="supabase_db_${PROJECT}"
[ -z "$KEY" ] && { echo "Set PUBLISHABLE_KEY or .env.local"; exit 2; }
docker ps --format '{{.Names}}' | grep -q "^${DB}$" || { echo "Local Supabase (${DB}) is not running: npm run db:start"; exit 2; }

RUN="$(python3 -c 'import secrets;print(secrets.token_hex(4))')"
OKCANARY="CJUserLEAK${RUN}@api@CANARYOK${RUN}0123456789abcdef"
BADCANARY="CJUserLEAK${RUN}@api@CANARYBAD${RUN} 0123456789 with spaces"     # whitespace => rejected by the function
SHORTCANARY="CANARYSHORT${RUN}"
CONTROL="CANARYCONTROL${RUN}"
# S8a: Anthropic keys. One accepted, and one in each new refusal (pasted into the wrong form, either way round).
AICANARY="sk-ant-api03-CANARYAIOK${RUN}0123456789abcdef"
AIWRONG="sk-ant-api03-CANARYAIWRONG${RUN}0123456789abcdef"
CJWRONG="CJUserLEAK${RUN}@api@CANARYCJINAI${RUN}0123456789abcdef"
EMAIL="leak-${RUN}@example.com"; PASS="$(python3 -c 'import secrets;print(secrets.token_urlsafe(18))')"

export API KEY EMAIL PASS OKCANARY BADCANARY SHORTCANARY AICANARY AIWRONG CJWRONG
python3 - <<'PY'
import json, os, urllib.request, urllib.error, sys
API, KEY = os.environ["API"], os.environ["KEY"]
def call(path, body, token=None):
    h = {"apikey": KEY, "Content-Type": "application/json"}
    if token: h["Authorization"] = "Bearer " + token
    r = urllib.request.Request(API + path, data=json.dumps(body).encode(), headers=h, method="POST")
    try:
        with urllib.request.urlopen(r) as x: return x.status, x.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode()
s, b = call("/auth/v1/signup", {"email": os.environ["EMAIL"], "password": os.environ["PASS"]})
tok = json.loads(b).get("access_token")
if not tok: print("signup failed", s, b[:200]); sys.exit(3)
s, ws = call("/rest/v1/rpc/create_workspace", {"p_name": "leak-check"}, tok); ws = json.loads(ws)
s, cid = call("/rest/v1/rpc/connection_create", {"p_workspace": ws, "p_provider": "cj", "p_label": "leak", "p_account_level": 1}, tok); cid = json.loads(cid)
res = {}
res["store_ok"] = call("/rest/v1/rpc/connection_store_secret", {"p_connection": cid, "p_secret": os.environ["OKCANARY"]}, tok)[0]
res["store_bad_whitespace"] = call("/rest/v1/rpc/connection_store_secret", {"p_connection": cid, "p_secret": os.environ["BADCANARY"]}, tok)
res["store_bad_short"] = call("/rest/v1/rpc/connection_store_secret", {"p_connection": cid, "p_secret": os.environ["SHORTCANARY"]}, tok)
# also try to READ it back through every client-visible path
res["select_secrets"] = call("/rest/v1/rpc/connection_read_secret", {"p_connection": cid, "p_kind": "api_key"}, tok)[0]
body = {"ok": res["store_ok"], "bad_status": res["store_bad_whitespace"][0], "bad_response_has_secret": os.environ["BADCANARY"].split("@")[2][:12] in res["store_bad_whitespace"][1],
        "short_status": res["store_bad_short"][0], "short_response_has_secret": os.environ["SHORTCANARY"] in res["store_bad_short"][1], "read_status": res["select_secrets"]}
E = os.environ
ai_s, ai = call("/rest/v1/rpc/connection_connect", {"p_workspace": ws, "p_provider": "anthropic", "p_label": "leak ai", "p_account_level": 1, "p_secret": E["AICANARY"]}, tok)
ai = json.loads(ai)
wrong_cj = call("/rest/v1/rpc/connection_store_secret", {"p_connection": cid, "p_secret": E["AIWRONG"]}, tok)
wrong_ai = call("/rest/v1/rpc/connection_store_secret", {"p_connection": ai, "p_secret": E["CJWRONG"]}, tok)
body["anthropic_ok"] = ai_s
body["wrong_form_status"] = [wrong_cj[0], wrong_ai[0]]
body["wrong_form_response_has_secret"] = ("CANARYAIWRONG" in wrong_cj[1]) or ("CANARYCJINAI" in wrong_ai[1])
body["ai_read_status"] = call("/rest/v1/rpc/ai_read_key", {"p_job": ai, "p_token": ai}, tok)[0]
print("API_RESULT " + json.dumps(body))
if ai_s != 200 or wrong_cj[0] != 400 or wrong_ai[0] != 400 or body["wrong_form_response_has_secret"] or body["ai_read_status"] < 400: sys.exit(4)
PY
[ $? -ne 0 ] && { echo "client flow failed"; exit 3; }

# positive control: a literal statement that errors -> Postgres logs the statement text
docker exec -i "$DB" psql -U postgres -d postgres -qtA -c "select public.connection_store_secret('00000000-0000-0000-0000-000000000000', '${CONTROL} has spaces') " >/dev/null 2>&1
sleep 2

FAIL=0
scan() { # $1 label, $2 needle regex, $3.. = source command
  local label="$1" needle="$2"; shift 2
  local n; n=$("$@" 2>&1 | grep -c -E "$needle" || true)
  echo "$n" > /tmp/.leak_n; printf '%s' "$n"
}
echo; echo "── Container logs (all supabase_*_${PROJECT})"
NEEDLE="CANARYOK${RUN}|CANARYBAD${RUN}|CANARYSHORT${RUN}|CANARYAIOK${RUN}|CANARYAIWRONG${RUN}|CANARYCJINAI${RUN}"
for c in $(docker ps --format '{{.Names}}' | grep "_${PROJECT}$"); do
  n=$(docker logs "$c" 2>&1 | grep -c -E "$NEEDLE" || true)
  ctl=$(docker logs "$c" 2>&1 | grep -c "$CONTROL" || true)
  [ "$n" != "0" ] && { echo "  LEAK   $c: $n line(s) contain a production-path canary"; FAIL=1; }
  [ "$ctl" != "0" ] && echo "  CONTROL $c: positive control visible in $ctl line(s) (proves the log scan can see statements)"
done
echo "── Dump of public + vault schemas"
DUMP="$(docker exec "$DB" pg_dump -U postgres -d postgres --schema=public --schema=vault --data-only 2>/dev/null)"
n=$(printf '%s' "$DUMP" | grep -c -E "$NEEDLE" || true); echo "  canaries in dump: $n"; [ "$n" != "0" ] && FAIL=1
echo "── Every public table (text cast)"
n=$(docker exec -i "$DB" psql -U postgres -d postgres -qtA 2>&1 <<SQL | grep -o 'TOTAL=[0-9]*' | cut -d= -f2
do \$\$ declare t record; c int; tot int := 0; begin
 for t in select tablename from pg_tables where schemaname='public' loop
   execute format('select count(*) from public.%I x where x::text ~ %L', t.tablename, '${NEEDLE}') into c; tot := tot + c; end loop;
 raise notice 'TOTAL=%', tot; end \$\$;
SQL
)
echo "  rows containing a canary: ${n:-?}"; [ "${n:-1}" != "0" ] && FAIL=1
echo "── integration_events / audit_log"
n=$(docker exec "$DB" psql -U postgres -d postgres -qtA -c "select count(*) from public.integration_events where message ~ 'CANARY' or meta::text ~ 'CANARY'"); echo "  events containing a canary: $n"; [ "$n" != "0" ] && FAIL=1
echo "── pg_stat_statements (if installed)"
if docker exec "$DB" psql -U postgres -d postgres -qtA -c "select 1 from pg_extension where extname='pg_stat_statements'" | grep -q 1; then
  # exclude this script's own scan statements (DO blocks embed the needle as text)
  n=$(docker exec "$DB" psql -U postgres -d postgres -qtA -c "select count(*) from pg_stat_statements where query ~ 'CANARY' and query !~* '^(do |select count)' and query !~ 'pg_stat_statements'"); echo "  statements containing a canary (excluding this script's own scans): $n"; [ "$n" != "0" ] && FAIL=1
else echo "  not installed (n/a)"; fi

# cleanup (workspace delete cascades through connections, secrets and Vault)
docker exec "$DB" psql -U postgres -d postgres -qtA -c "delete from public.workspaces where name='leak-check' and created_by in (select id from auth.users where email='${EMAIL}'); delete from auth.users where email='${EMAIL}'; " >/dev/null 2>&1
left=$(docker exec "$DB" psql -U postgres -d postgres -qtA -c "select count(*) from vault.secrets where name like 'conn:%'")
echo "── cleanup: leftover vault secrets for connections = ${left}"; [ "${left}" != "0" ] && FAIL=1
echo "── Worker path (S2): success, CJ failures and database errors, real worker role + mock CJ"
if [ -d ../worker/node_modules ]; then
  if (cd ../worker && npm run -s test:leak >/tmp/.worker_leak.out 2>&1); then echo "  worker-path canaries absent from container logs, worker log, dump and tables (positive control visible)"
  else echo "  LEAK or failure in the worker path:"; sed 's/^/    /' /tmp/.worker_leak.out | tail -25; FAIL=1; fi
else echo "  skipped: run 'npm install' in worker/ to include the worker path"; fi
echo "── Product text (S5a): a CJ-sourced canary through the hydrate write path, real worker role"
if [ -d ../worker/node_modules ]; then
  if (cd ../worker && npx vitest run --config vitest.integration.config.ts test/integration/hydrate.test.ts -t "server logs|nothing secret or product-shaped" >/tmp/.worker_hyd_leak.out 2>&1); then echo "  product-text canary absent from database logs and every public table; worker logs carry no product content (positive control visible)"
  else echo "  LEAK or failure in the hydrate path:"; sed 's/^/    /' /tmp/.worker_hyd_leak.out | tail -25; FAIL=1; fi
else echo "  skipped: run 'npm install' in worker/ to include the hydrate path"; fi
echo "── Change alerts (S5b): signing key, callback token and alert text, real worker role + mock CJ"
if [ -d ../worker/node_modules ]; then
  if (cd ../worker && npx vitest run --config vitest.integration.config.ts test/integration/webhooks.test.ts -t "database server logs|reaches the logs or the public tables|nothing is changed at CJ|enable -> registers" >/tmp/.worker_wh_leak.out 2>&1); then echo "  signing key, callback token and alert text absent from database logs, worker log and public tables (positive control visible)"
  else echo "  LEAK or failure in the change-alert path:"; sed 's/^/    /' /tmp/.worker_wh_leak.out | tail -25; FAIL=1; fi
else echo "  skipped: run 'npm install' in worker/ to include the change-alert path"; fi
echo
if [ "$FAIL" = "0" ]; then echo "RESULT: CANARY ABSENT from every inspected surface (see CONTROL lines above for scanner validity)."; else echo "RESULT: LEAK DETECTED — adopt hardening H1 (client-side encryption to the worker key) before S3 ships."; fi
exit $FAIL
