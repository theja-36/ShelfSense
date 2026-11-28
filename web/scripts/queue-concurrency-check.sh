#!/usr/bin/env bash
# Real concurrency check for the job queue (Phase 3 / S2a). Local stack only; never touches another Supabase project.
# pgTAP proves the logic inside one transaction. This script proves it across REAL parallel database sessions:
#   * 4 runner sessions on 2 node roles claim + "work on" + complete 40 validate jobs and 10 same-connection job pairs
#   * every job is executed exactly once; jobs of one connection never overlap in time
#   * node capacity is never exceeded
#   * one runner "crashes" (claims, then vanishes): the reaper requeues the job, another runner finishes it,
#     and the crashed runner's late completion is rejected (fencing)
# Everything it creates is removed at the end (workspaces, connections, jobs, node rows, roles, schema cc_test).
set -u
cd "$(dirname "$0")/.."
PROJECT="${SUPABASE_PROJECT_ID:-arcatic-inventory}"
DB="supabase_db_${PROJECT}"
docker ps --format '{{.Names}}' | grep -q "^${DB}$" || { echo "Local Supabase (${DB}) is not running: npm run db:start"; exit 2; }
export DB
python3 - <<'PY'
import os, subprocess, sys, threading, time, random, uuid
DB = os.environ["DB"]

def psql(sql, tuples=True):
    args = ["docker", "exec", "-i", DB, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q"] + (["-tA"] if tuples else [])
    r = subprocess.run(args, input=sql, text=True, capture_output=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip()[:400])
    return r.stdout.strip()

CLEAN = """
delete from public.workspaces where name like 'cc-%';
delete from public.worker_nodes where label like 'cc-node-%';
drop schema if exists cc_test cascade;
drop role if exists cj_worker_cc1; drop role if exists cj_worker_cc2;
"""
def cleanup():
    try: psql(CLEAN)
    except Exception as e: print("cleanup warning:", e)

import atexit
atexit.register(lambda: cleanup())
cleanup()
N_SINGLE, N_PAIRS = 40, 10
psql(f"""
create role cj_worker_cc1 nologin in role sync_worker;
create role cj_worker_cc2 nologin in role sync_worker;
grant cj_worker_cc1 to postgres with set true; grant cj_worker_cc2 to postgres with set true;
create schema cc_test;
create table cc_test.ledger (id bigserial primary key, job uuid not null, conn uuid not null, kind text not null, node text not null, runner text not null, token uuid not null, claimed_at timestamptz not null default clock_timestamp());
grant usage on schema cc_test to cj_worker_cc1, cj_worker_cc2;
grant select, insert on cc_test.ledger to cj_worker_cc1, cj_worker_cc2;
grant usage on sequence cc_test.ledger_id_seq to cj_worker_cc1, cj_worker_cc2;
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('cc-node-1','cj_worker_cc1',30), ('cc-node-2','cj_worker_cc2',30);
-- 40 independent connections, each with one validate job (unassigned: claiming assigns)
do $$ declare ws uuid; cid uuid; i int; begin
  for i in 1..{N_SINGLE} loop
    insert into public.workspaces (name) values ('cc-s' || i) returning id into ws;
    insert into public.connections (workspace_id, provider, label, status) values (ws,'cj','cc','verifying') returning id into cid;
    insert into public.connection_private (connection_id, workspace_id) values (cid, ws);
    insert into public.sync_jobs (workspace_id, connection_id, kind, priority) values (ws, cid, 'validate', 10);
  end loop;
  -- 10 ACTIVE connections pre-assigned to node 1, each with TWO jobs that must never run at the same time
  for i in 1..{N_PAIRS} loop
    insert into public.workspaces (name) values ('cc-p' || i) returning id into ws;
    insert into public.connections (workspace_id, provider, label, status) values (ws,'cj','cc','active') returning id into cid;
    insert into public.connection_private (connection_id, workspace_id, worker_node_id) values (cid, ws, (select id from public.worker_nodes where label='cc-node-1'));
    update public.worker_nodes set assigned_accounts = assigned_accounts + 1 where label='cc-node-1';
    insert into public.sync_jobs (workspace_id, connection_id, kind, priority) values (ws, cid, 'token_refresh', 20);
    insert into public.sync_jobs (workspace_id, connection_id, kind, priority) values (ws, cid, 'validate', 30);
  end loop;
end $$;
""")
TOTAL = N_SINGLE + 2 * N_PAIRS

def runner(name, role, results, work=(0.01, 0.04), crash_after=None, crashed=None, lease=60):
    empty, done = 0, 0
    while empty < 4:
        out = psql(f"""set role {role};
with c as (select * from public.claim_sync_job('{name}', {lease})),
     l as (insert into cc_test.ledger (job, conn, kind, node, runner, token) select job_id, conn_id, job_kind, '{role}', '{name}', claim_token from c returning job, token)
select job || '|' || token from l;""")
        if not out:
            empty += 1; time.sleep(0.25); continue
        empty = 0
        job, token = out.splitlines()[-1].split("|")
        if crash_after is not None and done >= crash_after:
            crashed.append((job, token)); return            # "kill -9": claimed, never heartbeats, never completes
        time.sleep(random.uniform(*work))                    # simulated work
        ok = psql(f"set role {role}; select public.complete_job('{job}', '{token}');").splitlines()[-1]
        results.append((name, job, ok)); done += 1

# ── Phase 1: contention (4 runners, 2 node roles) ──
t0 = time.time(); results = []
threads = [threading.Thread(target=runner, args=(f"r{i}", f"cj_worker_cc{1 + i % 2}", results)) for i in range(4)]
[t.start() for t in threads]; [t.join() for t in threads]
dt = time.time() - t0

fails = []
def check(label, cond, detail=""):
    print(("  PASS " if cond else "  FAIL ") + label + (f"  [{detail}]" if detail else ""))
    if not cond: fails.append(label)

print(f"Phase 1: {TOTAL} jobs, 4 parallel runners, {dt:.1f}s")
check("every job is succeeded", psql("select count(*) from public.sync_jobs j join public.workspaces w on w.id=j.workspace_id where w.name like 'cc-%' and j.status='succeeded'") == str(TOTAL),
      psql("select string_agg(status || ':' || n, ', ') from (select status, count(*) n from public.sync_jobs j join public.workspaces w on w.id=j.workspace_id where w.name like 'cc-%' group by status) x"))
check("every job claimed exactly once (ledger rows == jobs, no duplicates)", psql("select count(*) || '/' || count(distinct job) from cc_test.ledger") == f"{TOTAL}/{TOTAL}", psql("select count(*) || '/' || count(distinct job) from cc_test.ledger"))
check("claims counter == 1 for every job", psql("select count(*) from public.sync_jobs j join public.workspaces w on w.id=j.workspace_id where w.name like 'cc-%' and j.claims <> 1") == "0")
check("every complete_job returned true exactly once", all(r[2] == "t" for r in results) and len(results) == TOTAL, f"{len(results)} completions")
overlap = psql("""select count(*) from cc_test.ledger a join cc_test.ledger b on a.conn = b.conn and a.job < b.job
  join public.sync_jobs ja on ja.id = a.job join public.sync_jobs jb on jb.id = b.job
 where a.claimed_at < jb.finished_at and b.claimed_at < ja.finished_at""")
check("jobs of the same connection NEVER overlapped in time", overlap == "0", f"{overlap} overlaps")
check("node capacity never exceeded; counters add up", psql("select bool_and(assigned_accounts <= capacity_accounts) || ',' || sum(assigned_accounts) from public.worker_nodes where label like 'cc-node-%'") == f"true,{N_SINGLE + N_PAIRS}",
      psql("select string_agg(label || '=' || assigned_accounts || '/' || capacity_accounts, ' ') from public.worker_nodes where label like 'cc-node-%'"))
check("pair connections only ever ran on their owning node", psql("select count(*) from cc_test.ledger l join public.connection_private p on p.connection_id=l.conn join public.worker_nodes n on n.id=p.worker_node_id where n.db_role <> l.node") == "0")
check("both nodes actually did work (real parallelism)", int(psql("select count(distinct node) from cc_test.ledger")) == 2, psql("select string_agg(node || '=' || c, ' ') from (select node, count(*) c from cc_test.ledger group by node) x"))
check("no connection ever ended with two running jobs", psql("select count(*) from (select connection_id from public.sync_jobs where status='running' group by 1 having count(*)>1) x") == "0")

# ── Phase 2: crash, reaper, fencing ──
print("Phase 2: a runner claims a job and 'dies'; reaper + another runner finish it; the zombie's late write is rejected")
psql("""do $$ declare ws uuid; cid uuid; begin
  insert into public.workspaces (name) values ('cc-crash') returning id into ws;
  insert into public.connections (workspace_id, provider, label, status) values (ws,'cj','cc','verifying') returning id into cid;
  insert into public.connection_private (connection_id, workspace_id) values (cid, ws);
  insert into public.sync_jobs (workspace_id, connection_id, kind, priority) values (ws, cid, 'validate', 1);
end $$;""")
crashed = []
runner("zombie", "cj_worker_cc2", [], crash_after=0, crashed=crashed, lease=15)   # node 2 has spare capacity (node 1 is full by design)
check("the crashing runner holds the job", len(crashed) == 1 and psql(f"select status from public.sync_jobs where id='{crashed[0][0]}'") == "running")
zjob, ztok = crashed[0]
check("before the lease expires the reaper leaves it alone", psql("set role cj_worker_cc1; select public.reap_expired_leases();").splitlines()[-1] == "0")
print("  … waiting for the 15 s minimum lease to expire (no heartbeat)")
time.sleep(16)
check("reaper (run by the OTHER node) requeues exactly the dead job", psql("set role cj_worker_cc1; select public.reap_expired_leases();").splitlines()[-1] == "1")
check("job is queued, attempt burned, token cleared", psql(f"select status || ',' || attempts || ',' || (lease_token is null) from public.sync_jobs where id='{zjob}'") == "queued,1,true")
print("  … waiting for the retry backoff (≤ 6 s)")
time.sleep(7)
res2 = []; runner("rescuer", "cj_worker_cc2", res2)   # same node (the account is assigned to it), different runner = different token
check("another runner finished it", len(res2) == 1 and res2[0][1] == zjob and res2[0][2] == "t")
late = psql(f"set role cj_worker_cc2; select public.complete_job('{zjob}', '{ztok}');").splitlines()[-1]
check("the crashed runner's LATE complete is rejected (fencing)", late == "f")
late2 = psql(f"set role cj_worker_cc2; select public.fail_job('{zjob}', '{ztok}', 'x', 'late');").splitlines()[-1:] or [""]
late2 = late2[0]
check("…and its late fail is a no-op", late2 == "")
check("job succeeded once: claims=2, attempts=1, two distinct tokens in the ledger", psql(f"select j.status || ',' || j.claims || ',' || j.attempts || ',' || (select count(distinct token) from cc_test.ledger where job=j.id) from public.sync_jobs j where j.id='{zjob}'") == "succeeded,2,1,2")

cleanup()
leftover = psql("select (select count(*) from public.workspaces where name like 'cc-%') + (select count(*) from pg_roles where rolname like 'cj_worker_cc%')")
check("test data and roles removed", leftover == "0", leftover)
print("\nRESULT: " + ("PASS" if not fails else "FAIL (" + "; ".join(fails) + ")"))
sys.exit(0 if not fails else 1)
PY
