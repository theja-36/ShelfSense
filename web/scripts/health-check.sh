#!/usr/bin/env bash
# Staff health check of the sync engine: queue size, runs waiting too long, stuck connections, recent failures.
#   bash scripts/health-check.sh            local stack
#   PGHOST=... PGPORT=... PGUSER=postgres PGPASSWORD=... PGDATABASE=postgres bash scripts/health-check.sh    another database
# Exit 0: nothing wrong. 1: a run has waited over 10 minutes or a connection is stuck. 2: the check itself could not run.
# Prints ids, states, codes and counts only. It needs the database owner; no app or worker role may call the function.
set -uo pipefail
cd "$(dirname "$0")/.."
SQL="select public.ops_health()"
if [ -n "${PGHOST:-}" ]; then
  REPORT="$(psql -qtAX -v ON_ERROR_STOP=1 -c "$SQL")" || { echo "health check could not run"; exit 2; }
else
  DB="supabase_db_${SUPABASE_PROJECT_ID:-arcatic-inventory}"
  REPORT="$(docker exec "$DB" psql -U postgres -d postgres -qtAX -v ON_ERROR_STOP=1 -c "$SQL")" || { echo "health check could not run (is the local stack up?)"; exit 2; }
fi
REPORT="$REPORT" python3 -I - <<'PY'
import json, os, sys
try:
    r = json.loads(os.environ["REPORT"]); q = r["queue"]
except Exception:
    print("health check could not run: unreadable answer"); sys.exit(2)
oldest = q["oldest_due_minutes"]
print(f"Queue: {q['due']} due, {q['later']} scheduled for later, {q['running']} running" + (f", oldest due {oldest} min" if oldest is not None else ""))
if q["blocked_by_user"]:
    print(f"  {q['blocked_by_user']} queued run(s) wait for the user to fix their CJ account (not counted as a problem)")
engines = r["engines"] or []
print("Sync engines: " + (", ".join(f"{e['label']} ({e['status']}, seen {'never' if e['seen_minutes_ago'] is None else str(e['seen_minutes_ago']) + ' min ago'})" for e in engines) or "none registered"))
fails = r["failures_24h"]
print("Failed runs, last 24 h: " + (", ".join(f"{k} x{v}" for k, v in sorted(fails.items(), key=lambda kv: -kv[1])) or "none"))
for o in r["overdue"]:
    print(f"PROBLEM  run {o['job_id']} ({o['kind']}, {o['status']}) of connection {o['connection_id']} has waited {o['minutes']} min")
for s in r["stuck"]:
    print(f"PROBLEM  connection {s['connection_id']} (workspace {s['workspace_id']}) has been {s['status']} for {s['minutes']} min")
n = r["overdue_count"] + r["stuck_count"]
print("OK" if n == 0 else f"{n} problem(s): {r['overdue_count']} overdue run(s), {r['stuck_count']} stuck connection(s)")
sys.exit(0 if n == 0 else 1)
PY
