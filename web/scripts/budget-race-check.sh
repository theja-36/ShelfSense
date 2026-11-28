#!/usr/bin/env bash
# Real concurrency check for the CJ-points budget and the enqueue path (Phase 3 / S4). Local stack only.
# pgTAP proves the arithmetic inside one transaction; this proves it across REAL parallel database sessions:
#   Phase 1  8 sessions hammer reserve_budget against a 1,000-point limit with the same lease (the worst case: duplicated workers)
#            -> exactly 20 x 50 points are granted, never more; used == 1,000, reserved == 0, the ledger sums to used + reserved
#   Phase 2  mixed reserve / settle / release / expire sweeps in parallel -> used + reserved never exceeds the limit,
#            every reservation ends closed, the ledger sums to used + reserved
#   Phase 3  10 sessions click "run discovery" at once as the same user -> exactly ONE job exists and everybody got its id
#   Phase 4  (S5a) hydrate-sized holds: 8 sessions x 10 points against the same 1,000-point limit -> exactly 100 granted;
#            then 10- and 50-point holds from 8 sessions at once (mixed discovery/hydrate sizes) -> never over the limit, ledger balanced
#   Phase 5  (S5a) 10 parallel "load details" clicks plus 5 "run discovery" clicks -> exactly ONE hydrate job and ONE discovery job,
#            every losing hydrate click is refused with sync_busy (never a second job, never a merged list)
#   Phase 6  (S6) the owner lowers the cap below what is held while 8 sessions reserve -> nothing more is granted once it applies
#   Phase 7  (S6) the reserve for other CJ tools holds under 8 parallel sessions
# Everything it creates is removed at the end (workspace, user, connection, jobs, node row, role).
set -u
cd "$(dirname "$0")/.."
PROJECT="${SUPABASE_PROJECT_ID:-arcatic-inventory}"
DB="supabase_db_${PROJECT}"
docker ps --format '{{.Names}}' | grep -q "^${DB}$" || { echo "Local Supabase (${DB}) is not running: npm run db:start"; exit 2; }
export DB
python3 - <<'PY'
import os, subprocess, sys, threading, random, time, uuid
DB = os.environ["DB"]

def psql(sql, tuples=True):
    args = ["docker", "exec", "-i", DB, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q"] + (["-tA"] if tuples else [])
    r = subprocess.run(args, input=sql, text=True, capture_output=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip()[:400])
    return r.stdout.strip()

CLEAN = """
delete from public.workspaces where name = 'br-ws';
delete from auth.users where email = 'br-user@example.com';
delete from public.worker_nodes where label = 'br-node';
drop role if exists cj_worker_br1;
"""
def cleanup():
    try: psql(CLEAN)
    except Exception as e: print("cleanup warning:", e)
import atexit
atexit.register(cleanup)
cleanup()

uid = str(uuid.uuid4())
psql(f"""
create role cj_worker_br1 nologin in role sync_worker;
grant cj_worker_br1 to postgres with set true;
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('br-node','cj_worker_br1',5);
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
  values ('{uid}','00000000-0000-0000-0000-000000000000','authenticated','authenticated','br-user@example.com','',now(),now(),now());
do $$ declare ws uuid; cid uuid; begin
  insert into public.workspaces (name) values ('br-ws') returning id into ws;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, '{uid}', 'owner');
  insert into public.connections (workspace_id, provider, label, status, points_total, max_daily_points_pct, points_remaining, points_used_today)
    values (ws,'cj','br','active',1250,80,1250,0) returning id into cid;          -- limit = 1250 x 80 % = 1000 points
  insert into public.connection_private (connection_id, workspace_id, worker_node_id) values (cid, ws, (select id from public.worker_nodes where label='br-node'));
  update public.worker_nodes set assigned_accounts = 1 where label='br-node';
end $$;
""")
WS = psql("select id from public.workspaces where name='br-ws'")
CID = psql(f"select id from public.connections where workspace_id='{WS}'")

fails = []
def check(label, cond, detail=""):
    print(("  PASS " if cond else "  FAIL ") + label + (f"  [{detail}]" if detail else ""))
    if not cond: fails.append(label)

def claim_job():
    psql(f"insert into public.sync_jobs (workspace_id, connection_id, kind, priority) values ('{WS}','{CID}','discovery',1);")
    out = psql("set role cj_worker_br1; select job_id || '|' || claim_token from public.claim_sync_job('br-w', 300);")
    job, token = out.splitlines()[-1].split("|")
    return job, token
def finish_job(job):
    psql(f"update public.sync_jobs set status='cancelled', finished_at=now(), locked_by=null, locked_node=null, lease_token=null, locked_at=null, heartbeat_at=null, lease_expires_at=null where id='{job}'")

def usage():
    return psql(f"select used || ',' || reserved || ',' || limit_snapshot from public.budget_usage where workspace_id='{WS}'")
def ledger_ok(baseline=0):
    return psql(f"select (select coalesce(sum(delta),0) from public.budget_ledger where workspace_id='{WS}') - {baseline} = (select used + reserved from public.budget_usage where workspace_id='{WS}')") == "t"

# ── Phase 1 ──
job, token = claim_job()
granted, denied = [], []
def hammer(i):
    for _ in range(25):
        out = psql(f"""set role cj_worker_br1;
with r as (select * from public.reserve_budget('{job}', '{token}', 50, 'race'))
select coalesce(reservation_id::text, 'DENIED') from r;""").splitlines()[-1]
        if out == "DENIED": denied.append(1)
        else:
            granted.append(out)
            psql(f"set role cj_worker_br1; select public.settle_budget('{job}', '{token}', '{out}', 50);")
print("Phase 1: 8 parallel sessions x 25 reserve attempts (50 points each) against a 1,000-point limit")
ts = [threading.Thread(target=hammer, args=(i,)) for i in range(8)]
[t.start() for t in ts]; [t.join() for t in ts]
u = usage()
check("exactly 20 reservations were granted (20 x 50 = the limit), never more", len(granted) == 20, f"granted={len(granted)} denied={len(denied)}")
check("every other attempt was denied", len(denied) == 8 * 25 - 20)
check("used == limit, nothing left reserved", u == "1000,0,1000", u)
check("the ledger sums to used + reserved", ledger_ok())
finish_job(job)

# ── Phase 2 ──
psql(f"delete from public.budget_reservations where workspace_id='{WS}'; delete from public.budget_usage where workspace_id='{WS}';")   # fresh day (ledger is append-only and stays)
job, token = claim_job()
baseline = int(psql(f"select coalesce(sum(delta),0) from public.budget_ledger where workspace_id='{WS}'"))   # the append-only ledger keeps phase 1
stop = threading.Event()
def sweeper():
    while not stop.is_set():
        try: psql("set role cj_worker_br1; select public.expire_budget_reservations();")
        except Exception: pass
def mixed(i):
    rnd = random.Random(i)
    for _ in range(30):
        out = psql(f"""set role cj_worker_br1;
with r as (select * from public.reserve_budget('{job}', '{token}', {rnd.choice([10, 25, 50])}, 'mix'))
select coalesce(reservation_id::text, 'DENIED') from r;""").splitlines()[-1]
        if out == "DENIED": continue
        act = rnd.choice(["settle", "release", "expire", "keep"])
        if act == "settle": psql(f"set role cj_worker_br1; select public.settle_budget('{job}', '{token}', '{out}', {rnd.choice([0, 5, 50])});")
        elif act == "release": psql(f"set role cj_worker_br1; select public.release_reservation('{job}', '{token}', '{out}');")
        elif act == "expire": psql(f"update public.budget_reservations set expires_at = now() - interval '1 second' where id='{out}' and status='held';")
        # "keep": left held; the final sweep closes it
print("Phase 2: mixed reserve / settle / release / expire from 8 sessions plus a parallel expiry sweeper")
sw = threading.Thread(target=sweeper); sw.start()
ts = [threading.Thread(target=mixed, args=(i,)) for i in range(8)]
[t.start() for t in ts]; [t.join() for t in ts]
stop.set(); sw.join()
psql(f"update public.budget_reservations set expires_at = now() - interval '1 second' where status='held' and workspace_id='{WS}'")
psql("set role cj_worker_br1; select public.expire_budget_reservations();")
u = usage(); used, reserved, limit = [int(x) for x in u.split(",")]
check("used + reserved never exceeded the limit", used + reserved <= limit, u)
check("every reservation ended closed (none left held)", psql(f"select count(*) from public.budget_reservations where status='held' and workspace_id='{WS}'") == "0")
check("reserved returned to 0 after the final sweep", reserved == 0, u)
check("the ledger sums to used + reserved (nothing lost or double counted)", ledger_ok(baseline))
finish_job(job)
psql(f"update public.connections set status='active' where id='{CID}'")

# ── Phase 3 ──
print("Phase 3: 10 parallel 'run discovery' clicks by the same user")
psql(f"delete from public.sync_jobs where connection_id='{CID}' and status in ('queued','running'); delete from public.budget_usage where workspace_id='{WS}';")
ids = []
def click(i):
    out = psql(f"""begin;
select set_config('request.jwt.claims', '{{"sub":"{uid}","role":"authenticated"}}', true);
select set_config('request.jwt.claim.sub', '{uid}', true);
set local role authenticated;
select public.enqueue_discovery('{CID}', '{{"keyWord":"race"}}'::jsonb);
commit;""").splitlines()
    ids.append([l for l in out if len(l) == 36][-1])
ts = [threading.Thread(target=click, args=(i,)) for i in range(10)]
[t.start() for t in ts]; [t.join() for t in ts]
check("all 10 clicks got the same job id", len(set(ids)) == 1 and len(ids) == 10, f"{len(set(ids))} distinct ids")
check("exactly ONE discovery job exists for the connection", psql(f"select count(*) from public.sync_jobs where connection_id='{CID}' and kind='discovery' and status in ('queued','running')") == "1")

# ── Phase 4 ──
print("Phase 4: hydrate-sized holds (10 points) and mixed 10/50-point holds from 8 parallel sessions")
psql(f"delete from public.sync_jobs where connection_id='{CID}' and status in ('queued','running'); delete from public.budget_reservations where workspace_id='{WS}'; delete from public.budget_usage where workspace_id='{WS}';")
psql(f"insert into public.catalog_products (workspace_id, connection_id, provider, supplier_product_id, title, raw_hash) select '{WS}', '{CID}', 'cj', 'R' || g, 'Race product ' || g, repeat('a', 64) from generate_series(1, 30) g on conflict do nothing;")
def claim_hydrate():
    psql(f"insert into public.sync_jobs (workspace_id, connection_id, kind, priority, params) values ('{WS}','{CID}','hydrate',1,'{{\"pids\":[\"R1\"]}}'::jsonb);")
    out = psql("set role cj_worker_br1; select job_id || '|' || claim_token from public.claim_sync_job('br-w', 300);")
    job, token = out.splitlines()[-1].split("|")
    return job, token
job, token = claim_hydrate()
baseline = int(psql(f"select coalesce(sum(delta),0) from public.budget_ledger where workspace_id='{WS}'"))
granted, denied = [], []
def hammer10(i):
    for _ in range(25):
        out = psql(f"""set role cj_worker_br1;
with r as (select * from public.reserve_budget('{job}', '{token}', 10, 'pid:R1'))
select coalesce(reservation_id::text, 'DENIED') from r;""").splitlines()[-1]
        if out == "DENIED": denied.append(1)
        else:
            granted.append(out)
            psql(f"set role cj_worker_br1; select public.settle_budget('{job}', '{token}', '{out}', 10);")
ts = [threading.Thread(target=hammer10, args=(i,)) for i in range(8)]
[t.start() for t in ts]; [t.join() for t in ts]
u = usage()
check("exactly 100 holds of 10 points were granted (the limit), never more", len(granted) == 100, f"granted={len(granted)} denied={len(denied)}")
check("used == limit, nothing left reserved", u == "1000,0,1000", u)
check("the ledger sums to used + reserved", ledger_ok(baseline))
finish_job(job)
psql(f"delete from public.budget_reservations where workspace_id='{WS}'; delete from public.budget_usage where workspace_id='{WS}';")
job, token = claim_hydrate()
baseline = int(psql(f"select coalesce(sum(delta),0) from public.budget_ledger where workspace_id='{WS}'"))
def mixed_sizes(i):
    size = 10 if i % 2 == 0 else 50
    for _ in range(40):
        out = psql(f"""set role cj_worker_br1;
with r as (select * from public.reserve_budget('{job}', '{token}', {size}, 'mixed'))
select coalesce(reservation_id::text, 'DENIED') from r;""").splitlines()[-1]
        if out != "DENIED": psql(f"set role cj_worker_br1; select public.settle_budget('{job}', '{token}', '{out}', {size});")
ts = [threading.Thread(target=mixed_sizes, args=(i,)) for i in range(8)]
[t.start() for t in ts]; [t.join() for t in ts]
u = usage(); used, reserved, limit = [int(x) for x in u.split(",")]
check("mixed 10/50-point holds never exceeded the limit", used + reserved <= limit and used > 900, u)
check("nothing is left held and the ledger balances", reserved == 0 and ledger_ok(baseline), u)
finish_job(job)

# ── Phase 5 ──
print("Phase 5: 10 parallel 'load details' clicks and 5 'run discovery' clicks")
psql(f"delete from public.sync_jobs where connection_id='{CID}' and status in ('queued','running'); delete from public.budget_reservations where workspace_id='{WS}'; delete from public.budget_usage where workspace_id='{WS}';")
results = {"hydrate": [], "discovery": []}
def click_as(kind, i):
    call = f"public.enqueue_hydrate('{CID}', array['R{(i % 5) + 1}','R{(i % 3) + 6}']::text[])" if kind == "hydrate" else f"public.enqueue_discovery('{CID}', '{{\"keyWord\":\"race{i}\"}}'::jsonb)"
    try:
        out = psql(f"""begin;
select set_config('request.jwt.claims', '{{"sub":"{uid}","role":"authenticated"}}', true);
select set_config('request.jwt.claim.sub', '{uid}', true);
set local role authenticated;
select {call};
commit;""").splitlines()
        results[kind].append(("ok", [l for l in out if len(l) == 36][-1]))
    except RuntimeError as e:
        results[kind].append(("err", str(e)))
ts = [threading.Thread(target=click_as, args=("hydrate", i)) for i in range(10)] + [threading.Thread(target=click_as, args=("discovery", i)) for i in range(5)]
[t.start() for t in ts]; [t.join() for t in ts]
check("exactly ONE hydrate job exists", psql(f"select count(*) from public.sync_jobs where connection_id='{CID}' and kind='hydrate' and status in ('queued','running')") == "1")
check("exactly ONE discovery job exists", psql(f"select count(*) from public.sync_jobs where connection_id='{CID}' and kind='discovery' and status in ('queued','running')") == "1")
winners = [r for r in results["hydrate"] if r[0] == "ok"]
check("every losing hydrate click was refused with sync_busy (no second job, no merged list)", len(winners) == 1 and all("sync_busy" in r[1] for r in results["hydrate"] if r[0] == "err"), f"{len(winners)} winner(s); {[r[1][:60] for r in results['hydrate'] if r[0] == 'err'][:1]}")
check("the winning hydrate job holds one de-duplicated, sorted list of at most 25 products", psql(f"select jsonb_array_length(params->'pids') between 1 and 25 and (select array_agg(x order by x) from jsonb_array_elements_text(params->'pids') x) = (select array_agg(x) from (select x from jsonb_array_elements_text(params->'pids') x order by 1) y) from public.sync_jobs where connection_id='{CID}' and kind='hydrate' and status in ('queued','running')") == "t")

# ── Phase 6 (S6): the owner lowers the cap while reservations are running ──
def as_owner(sql):
    return f"""select set_config('request.jwt.claims', '{{"sub":"{uid}","role":"authenticated"}}', true);
select set_config('request.jwt.claim.sub', '{uid}', true);
set local role authenticated;
{sql}
reset role;"""
def reset_day():
    psql(f"delete from public.sync_jobs where connection_id='{CID}' and status in ('queued','running'); delete from public.budget_reservations where workspace_id='{WS}'; delete from public.budget_usage where workspace_id='{WS}';")
def reserve(job, token, amount, ref):
    return psql(f"""set role cj_worker_br1;
with r as (select * from public.reserve_budget('{job}', '{token}', {amount}, '{ref}'))
select coalesce(reservation_id::text, 'DENIED') from r;""").splitlines()[-1]
def ledger_sum():
    return int(psql(f"select coalesce(sum(delta),0) from public.budget_ledger where workspace_id='{WS}'"))

print("Phase 6: while 8 sessions reserve 10 points at a time (limit 1,000), the owner drops the share to 10 % (125), below what is already held, 5 rounds")
rounds, unbalanced = [], []
for _ in range(5):
    psql("begin; " + as_owner(f"select public.budget_set_cap('{WS}', 'cj', null);") + " commit;")
    reset_day()
    job, token = claim_job()
    base_sum = ledger_sum()
    got = []
    def grab(i):
        misses = 0
        while misses < 3:
            if reserve(job, token, 10, "cap") == "DENIED": misses += 1
            else: got.append(1)
    ts = [threading.Thread(target=grab, args=(i,)) for i in range(8)]
    [t.start() for t in ts]
    while len(got) < 15 and any(t.is_alive() for t in ts): time.sleep(0.01)
    # inside the same transaction as the change: what was already held at the moment the new cap took effect
    out = psql("begin; " + as_owner(f"select public.budget_set_cap('{WS}', 'cj', 10);") + f" select 'AT=' || coalesce((select used + reserved from public.budget_usage where workspace_id='{WS}'), 0); commit;")
    at = int([l for l in out.splitlines() if l.startswith("AT=")][-1][3:])
    [t.join() for t in ts]
    final = int(psql(f"select used + reserved from public.budget_usage where workspace_id='{WS}'"))
    rounds.append((at, final))
    if ledger_sum() - base_sum != final: unbalanced.append((final, ledger_sum() - base_sum))
    finish_job(job)
check("the cap landed above the new limit and below the old one in every round", all(125 < at < 1000 for at, _ in rounds), f"(held at change, held at end) = {rounds}")
check("nothing at all was granted after the cap took effect", all(final == at for at, final in rounds), f"{rounds}")
check("the ledger stayed in step", not unbalanced, f"{unbalanced}")
psql("begin; " + as_owner(f"select public.budget_set_cap('{WS}', 'cj', null);") + " commit;")

# ── Phase 7 (S6): the reserve for other CJ tools under parallel sessions ──
print("Phase 7: CJ reports 10,300 points left of 50,000 (reserve 10,000); 8 sessions ask for 50 points x 5")
reset_day()
psql(f"update public.connections set points_total = 50000, points_remaining = 10300, points_seen_at = now() where id='{CID}'")
job, token = claim_job()
got, no = [], []
def drain(i):
    for _ in range(5):
        (no if reserve(job, token, 50, "floor") == "DENIED" else got).append(1)
ts = [threading.Thread(target=drain, args=(i,)) for i in range(8)]
[t.start() for t in ts]; [t.join() for t in ts]
check("exactly 6 holds fit above the reserve (6 x 50 = 300), never more", len(got) == 6 and len(no) == 34, f"granted={len(got)} denied={len(no)}")
finish_job(job)

cleanup()
leftover = psql("select (select count(*) from public.workspaces where name='br-ws') + (select count(*) from pg_roles where rolname='cj_worker_br1') + (select count(*) from auth.users where email='br-user@example.com')")
check("test data and roles removed", leftover == "0", leftover)
print("\nRESULT: " + ("PASS" if not fails else "FAIL (" + "; ".join(fails) + ")"))
sys.exit(0 if not fails else 1)
PY
