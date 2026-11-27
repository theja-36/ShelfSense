#!/usr/bin/env bash
# Scans every place a secret could have landed for a canary pattern. Use after driving the REAL browser flow with a canary key
# (the S1 check covers the SQL path, the S2 check the worker path; this one covers the server-action path you exercised by hand).
#   bash scripts/web-leak-scan.sh 'WEBCANARY' [extra-log-file ...]
# Surfaces: all local Supabase container logs, a pg_dump of public+vault, every public table (as text), integration_events,
# plus any log files you pass (worker output, Next dev server output). Exit 1 if the pattern is found anywhere.
set -u
cd "$(dirname "$0")/.."
NEEDLE="${1:-}"; shift || true
[ -z "$NEEDLE" ] && { echo "usage: $0 <regex> [log-file ...]"; exit 2; }
PROJECT="${SUPABASE_PROJECT_ID:-arcatic-inventory}"; DB="supabase_db_${PROJECT}"
docker ps --format '{{.Names}}' | grep -q "^${DB}$" || { echo "Local Supabase (${DB}) is not running"; exit 2; }
FAIL=0
echo "── container logs"
for c in $(docker ps --format '{{.Names}}' | grep "_${PROJECT}$"); do
  n=$(docker logs "$c" 2>&1 | grep -c -E "$NEEDLE" || true); [ "$n" != "0" ] && { echo "  LEAK  $c: $n line(s)"; FAIL=1; }
done; echo "  scanned $(docker ps --format '{{.Names}}' | grep -c "_${PROJECT}$") containers"
echo "── extra log files"
for f in "$@"; do [ -f "$f" ] || { echo "  missing: $f"; continue; }; n=$(grep -c -E "$NEEDLE" "$f" || true); echo "  $f: $n"; [ "$n" != "0" ] && FAIL=1; done
echo "── dump of public + vault"
n=$(docker exec "$DB" pg_dump -U postgres -d postgres --schema=public --schema=vault --data-only 2>/dev/null | grep -c -E "$NEEDLE" || true); echo "  matches: $n"; [ "$n" != "0" ] && FAIL=1
echo "── every public table (text cast)"
n=$(docker exec -i "$DB" psql -U postgres -d postgres -qtA 2>&1 <<SQL | grep -o 'TOTAL=[0-9]*' | cut -d= -f2
do \$\$ declare t record; c int; tot int := 0; begin
 for t in select tablename from pg_tables where schemaname='public' loop
   execute format('select count(*) from public.%I x where x::text ~ %L', t.tablename, '${NEEDLE}') into c; tot := tot + c; end loop;
 raise notice 'TOTAL=%', tot; end \$\$;
SQL
); echo "  rows matching: ${n:-?}"; [ "${n:-1}" != "0" ] && FAIL=1
echo
[ "$FAIL" = "0" ] && echo "RESULT: pattern ABSENT from every inspected surface." || echo "RESULT: pattern FOUND — treat as a leak."
exit $FAIL
