-- Phase 3 / S2a: the database job queue — claim, lease, fencing, retry, reaper, state functions, grants.
-- Real multi-session concurrency (parallel psql sessions) is exercised by scripts/queue-concurrency-check.sh;
-- this file proves the logic and the hard database invariants deterministically inside one transaction.
-- NB: now() is frozen inside a transaction, so "time passing" is simulated by editing run_after / lease_expires_at as the test owner.
begin;
create extension if not exists pgtap with schema extensions;
select plan(189);

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-q@example.com','',now(),now(),now()),
 ('b2000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-000000000000','authenticated','authenticated','bob-q@example.com','',now(),now(),now()),
 ('c3000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-000000000000','authenticated','authenticated','carol-q@example.com','',now(),now(),now());

create role cj_worker_q1 nologin in role sync_worker;
create role cj_worker_q2 nologin in role sync_worker;
create role cj_worker_q3 nologin in role sync_worker;      -- a sync_worker member that is NOT a registered node
grant cj_worker_q1 to current_user with set true;
grant cj_worker_q2 to current_user with set true;
grant cj_worker_q3 to current_user with set true;
grant usage on schema extensions to cj_worker_q1, cj_worker_q2, cj_worker_q3;
alter role cj_worker_q1 set search_path = public, extensions;
alter role cj_worker_q2 set search_path = public, extensions;
alter role cj_worker_q3 set search_path = public, extensions;

create or replace function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_node(r text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); execute 'set local role ' || quote_ident(r); end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $$;

create temp table ids (k text primary key, v uuid);
create temp table tok (k text, job uuid, token uuid, conn uuid);
grant all on ids, tok to public;

-- ── test fixtures (run as the test owner) ──
-- a workspace + connection (+ private row), optionally already assigned to a node
create or replace function pg_temp.mk_conn(p_status text default 'verifying', p_node text default null) returns uuid language plpgsql as $$
declare ws uuid; cid uuid;
begin
  insert into public.workspaces (name) values ('q-' || gen_random_uuid()) returning id into ws;
  insert into public.connections (workspace_id, provider, label, status) values (ws, 'cj', 'q', p_status) returning id into cid;
  insert into public.connection_private (connection_id, workspace_id) values (cid, ws);
  if p_node is not null then
    update public.connection_private set worker_node_id = (select id from public.worker_nodes where label = p_node) where connection_id = cid;
    update public.worker_nodes set assigned_accounts = assigned_accounts + 1 where label = p_node;
  end if;
  return cid;
end $$;
create or replace function pg_temp.mk_job(p_conn uuid, p_kind text default 'validate', p_prio int default 100, p_after interval default '0') returns uuid language plpgsql as $$
declare jid uuid;
begin
  insert into public.sync_jobs (workspace_id, connection_id, kind, priority, run_after)
  select workspace_id, id, p_kind, p_prio, now() + p_after from public.connections where id = p_conn returning id into jid;
  return jid;
end $$;
-- claim as a node and remember the result under key k (returns the number of rows claimed); leaves the session as the test owner
create or replace function pg_temp.claim_as(p_node text, p_key text, p_lease int default 60) returns int language plpgsql as $$
declare n int;
begin
  perform pg_temp.as_node(p_node);
  insert into tok select p_key, job_id, claim_token, conn_id from public.claim_sync_job('w-' || p_key, p_lease);
  get diagnostics n = row_count;
  perform pg_temp.as_admin();
  return n;
end $$;
create or replace function pg_temp.claim_do(p_node text, p_key text, p_lease int default 60) returns void language plpgsql as $$
begin perform pg_temp.claim_as(p_node, p_key, p_lease); end $$;
create or replace function pg_temp.mkj(p_conn uuid, p_kind text default 'validate', p_prio int default 100) returns void language plpgsql as $$
begin perform pg_temp.mk_job(p_conn, p_kind, p_prio); end $$;
create or replace function pg_temp.mkjs(p_keys text[]) returns void language plpgsql as $$
declare r record;
-- now() is the same all through the test, so equal jobs would be claimed in random order: queue them in the order listed
begin for r in select i.v, u.n from unnest(p_keys) with ordinality u(k, n) join ids i on i.k = u.k order by u.n loop
  perform pg_temp.mk_job(r.v, 'validate', 100, (r.n - 100) * interval '1 second');
end loop; end $$;
create or replace function pg_temp.reset_queue() returns void language plpgsql as $$
begin
  perform pg_temp.as_admin();
  delete from public.sync_jobs;
  delete from tok;
  update public.connection_private set worker_node_id = null;
  update public.worker_nodes set assigned_accounts = 0, capacity_accounts = 50, status = 'online';
end $$;
create or replace function pg_temp.tk(p_key text) returns uuid language sql as $$ select token from tok where k = p_key limit 1 $$;
create or replace function pg_temp.jb(p_key text) returns uuid language sql as $$ select job from tok where k = p_key limit 1 $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_node(text), pg_temp.as_admin(), pg_temp.mk_conn(text, text), pg_temp.mk_job(uuid, text, int, interval),
  pg_temp.claim_as(text, text, int), pg_temp.claim_do(text, text, int), pg_temp.mkj(uuid, text, int), pg_temp.mkjs(text[]), pg_temp.reset_queue(), pg_temp.tk(text), pg_temp.jb(text) to public;

select pg_temp.as_admin();
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('node-q1', 'cj_worker_q1', 50), ('node-q2', 'cj_worker_q2', 50);

-- ═════════════ A. grants & exposure (1–14) ═════════════
select ok(not has_table_privilege('authenticated', 'public.sync_jobs', 'INSERT,UPDATE,DELETE'), 'authenticated cannot write sync_jobs');
select ok(not has_table_privilege('anon', 'public.sync_jobs', 'SELECT,INSERT,UPDATE,DELETE'), 'anon has nothing on sync_jobs');
select ok(not has_table_privilege('sync_worker', 'public.sync_jobs', 'SELECT,INSERT,UPDATE,DELETE'), 'workers have no table grants either (functions only)');
select ok(has_column_privilege('authenticated', 'public.sync_jobs', 'status', 'SELECT'), 'status is readable by members');
select ok(not has_column_privilege('authenticated', 'public.sync_jobs', 'lease_token', 'SELECT'), 'lease_token is NOT readable by clients');
select ok(not has_column_privilege('authenticated', 'public.sync_jobs', 'locked_by', 'SELECT')
          and not has_column_privilege('authenticated', 'public.sync_jobs', 'locked_node', 'SELECT')
          and not has_column_privilege('authenticated', 'public.sync_jobs', 'params', 'SELECT')
          and not has_column_privilege('authenticated', 'public.sync_jobs', 'idempotency_key', 'SELECT'), 'worker identity / params / idempotency key are NOT readable by clients');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('worker_heartbeat','claim_sync_job','heartbeat_job','complete_job','fail_job','release_job','reap_expired_leases',
              'expire_stale_verifications','enqueue_due_token_refreshes','connection_mark_active','connection_set_status','connection_record_points','connection_set_fingerprint','job_store_derived')
              and (has_function_privilege('authenticated', p.oid, 'EXECUTE') or has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('service_role', p.oid, 'EXECUTE'))),
          0, 'no worker function is executable by authenticated / anon / service_role');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('worker_heartbeat','claim_sync_job','heartbeat_job','complete_job','fail_job','release_job','reap_expired_leases',
              'expire_stale_verifications','enqueue_due_token_refreshes','connection_mark_active','connection_set_status','connection_record_points','connection_set_fingerprint','job_store_derived')
              and has_function_privilege('sync_worker', p.oid, 'EXECUTE')),
          14, 'all 14 worker functions are executable by the sync_worker group');
select ok(not has_function_privilege('sync_worker', 'public._job_fence(uuid,uuid)', 'EXECUTE')
          and not has_function_privilege('sync_worker', 'public._caller_node()', 'EXECUTE')
          and not has_function_privilege('sync_worker', 'public._job_for_state(uuid,uuid)', 'EXECUTE')
          and not has_function_privilege('sync_worker', 'public._job_terminal_failure(public.sync_jobs,text,text)', 'EXECUTE'), 'internal helpers are not callable by workers');
select ok(has_function_privilege('authenticated', 'public.connection_store_secret(uuid,text)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.connection_store_secret(uuid,text)', 'EXECUTE'), 'connection_store_secret keeps its S1 ACL after the redefinition');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$ select * from public.claim_sync_job('hax', 60) $$, '42501', null, 'authenticated cannot claim jobs');
select throws_ok($$ select public.reap_expired_leases() $$, '42501', null, 'authenticated cannot run the reaper');
select pg_temp.as_node('cj_worker_q3');
select throws_ok($$ select * from public.claim_sync_job('hax', 60) $$, '42501', 'insufficient privilege', 'a sync_worker member that is not a registered node cannot claim');
select throws_ok($$ select public.reap_expired_leases() $$, '42501', 'insufficient privilege', 'an unregistered role cannot run the reaper');

-- ═════════════ B. hard database invariants (15–25) ═════════════
select pg_temp.as_admin();
select pg_temp.reset_queue();
insert into ids values ('b1', pg_temp.mk_conn());
insert into ids values ('bn', (select id from public.worker_nodes where label = 'node-q1'));
select lives_ok($$ insert into public.sync_jobs (workspace_id, connection_id, kind, status, lease_token, locked_node, lease_expires_at)
  select workspace_id, id, 'validate', 'running', gen_random_uuid(), (select v from ids where k='bn'), now() + interval '1 minute' from public.connections where id = (select v from ids where k='b1') $$,
  'one running job per connection is allowed');
select throws_ok($$ insert into public.sync_jobs (workspace_id, connection_id, kind, status, lease_token, locked_node, lease_expires_at)
  select workspace_id, id, 'token_refresh', 'running', gen_random_uuid(), (select v from ids where k='bn'), now() + interval '1 minute' from public.connections where id = (select v from ids where k='b1') $$,
  '23505', null, 'a SECOND running job on the same connection is rejected by the unique index');
select lives_ok($$ insert into public.sync_jobs (workspace_id, connection_id, kind) select workspace_id, id, 'validate' from public.connections where id = (select v from ids where k='b1') $$, 'one queued job per (connection, kind) is allowed');
select throws_ok($$ insert into public.sync_jobs (workspace_id, connection_id, kind) select workspace_id, id, 'validate' from public.connections where id = (select v from ids where k='b1') $$,
  '23505', null, 'a second queued job of the same kind is rejected (idempotent enqueue)');
select lives_ok($$ insert into public.sync_jobs (workspace_id, connection_id, kind) select workspace_id, id, 'token_refresh' from public.connections where id = (select v from ids where k='b1') $$, 'a queued job of a different kind is allowed');
select throws_ok($$ insert into public.sync_jobs (workspace_id, connection_id, kind, status) select workspace_id, id, 'validate', 'running' from public.connections where id = (select v from ids where k='b1') $$,
  '23514', null, 'a running job without a lease is rejected by the CHECK');
select throws_ok($$ insert into public.sync_jobs (workspace_id, connection_id, kind, status, lease_token) select workspace_id, id, 'validate', 'cancelled', gen_random_uuid() from public.connections where id = (select v from ids where k='b1') $$,
  '23514', null, 'a non-running job holding a lease token is rejected by the CHECK');
select throws_ok($$ insert into public.sync_jobs (workspace_id, connection_id, kind) select workspace_id, id, 'import' from public.connections where id = (select v from ids where k='b1') $$,
  '23514', null, 'unknown job kinds are rejected (import arrives in a later session)');
select lives_ok($$ insert into public.sync_jobs (workspace_id, connection_id, kind, status, idempotency_key, finished_at) select workspace_id, id, 'validate', 'cancelled', 'k1', now() from public.connections where id = (select v from ids where k='b1') $$, 'idempotency key accepted once');
select throws_ok($$ insert into public.sync_jobs (workspace_id, connection_id, kind, status, idempotency_key, finished_at) select workspace_id, id, 'validate', 'cancelled', 'k1', now() from public.connections where id = (select v from ids where k='b1') $$,
  '23505', null, 'the same idempotency key cannot be inserted twice for a connection');
select lives_ok($$ insert into public.sync_jobs (workspace_id, connection_id, kind, status, error_message, finished_at)
  select workspace_id, id, 'token_refresh', 'failed', 'boom CJUser1@api@zzzzzzzzzzzzzzzzzzzz from 203.0.113.9', now() from public.connections where id = (select v from ids where k='b1') $$, 'error text is accepted');
select ok((select error_message from public.sync_jobs where error_message like 'boom%' limit 1) not like '%@api@%'
          and (select error_message from public.sync_jobs where error_message like 'boom%' limit 1) not like '%203.0.113.9%', 'error_message is redacted (key + IP) by the trigger on every write');

-- ═════════════ C. claim (26–52) ═════════════
select pg_temp.reset_queue();
insert into ids values ('c1', pg_temp.mk_conn()), ('c2', pg_temp.mk_conn()), ('c3', pg_temp.mk_conn());
insert into ids values ('j1', pg_temp.mk_job((select v from ids where k='c1'), 'validate', 100));
insert into ids values ('j2', pg_temp.mk_job((select v from ids where k='c2'), 'validate', 10));
insert into ids values ('j3', pg_temp.mk_job((select v from ids where k='c3'), 'validate', 50, interval '1 hour'));
select is(pg_temp.claim_as('cj_worker_q1', 'a'), 1, 'a node claims a job');
select is(pg_temp.jb('a'), (select v from ids where k='j2'), 'lowest priority number is claimed first');
select ok(pg_temp.tk('a') is not null, 'a fencing token is returned');
select is((select status from public.sync_jobs where id = (select v from ids where k='j2')), 'running', 'job is running');
select is((select claims::int from public.sync_jobs where id = (select v from ids where k='j2')), 1, 'claim counter incremented');
select is((select locked_node from public.sync_jobs where id = (select v from ids where k='j2')), (select id from public.worker_nodes where label='node-q1'), 'job is locked to the claiming node');
select ok((select lease_expires_at from public.sync_jobs where id = (select v from ids where k='j2')) > now() + interval '59 seconds', 'lease is ~60 s');
select is((select worker_node_id from public.connection_private where connection_id = (select v from ids where k='c2')), (select id from public.worker_nodes where label='node-q1'),
  'claiming an unassigned validate job atomically assigned the connection to the node');
select is((select assigned_accounts::int from public.worker_nodes where label='node-q1'), 1, 'node capacity counter incremented exactly once');
select is(pg_temp.claim_as('cj_worker_q2', 'b'), 1, 'a second node claims the next job (j1) — not the running one');
select is(pg_temp.jb('b'), (select v from ids where k='j1'), 'no double claim: node 2 got j1, not j2');
select is(pg_temp.claim_as('cj_worker_q1', 'c'), 0, 'future run_after is not claimable (j3); nothing else is eligible');
select is(pg_temp.claim_as('cj_worker_q2', 'd'), 0, 'a running job is never handed out twice');

-- node binding / eligibility
select pg_temp.reset_queue();
insert into ids values ('d1', pg_temp.mk_conn('active', 'node-q1'));
insert into ids values ('d2', pg_temp.mk_conn('active'));                       -- unassigned
insert into ids values ('dj1', pg_temp.mk_job((select v from ids where k='d1'), 'token_refresh'));
insert into ids values ('dj2', pg_temp.mk_job((select v from ids where k='d2'), 'token_refresh'));
select is(pg_temp.claim_as('cj_worker_q2', 'e'), 0, 'a node does not take a job of a connection assigned to another node');
select is(pg_temp.claim_as('cj_worker_q1', 'f'), 1, 'the owning node takes it');
select is(pg_temp.jb('f'), (select v from ids where k='dj1'), 'owning node got its own job, not the unassigned token_refresh');
select is((select status from public.sync_jobs where id = (select v from ids where k='dj2')), 'queued', 'a token_refresh for an unassigned connection is never claimable (only validate may assign)');

-- unworkable connection states
select pg_temp.reset_queue();
insert into ids values ('s1', pg_temp.mk_conn('suspended')), ('s2', pg_temp.mk_conn('invalid_credentials')), ('s3', pg_temp.mk_conn('pending')), ('s4', pg_temp.mk_conn('disconnected'));
select pg_temp.mkjs(array['s1','s2','s3','s4']);
select is(pg_temp.claim_as('cj_worker_q1', 'g'), 0, 'jobs of suspended / invalid / pending / disconnected connections are skipped');
update public.connections set status = 'verifying' where id = (select v from ids where k='s1');
select is(pg_temp.claim_as('cj_worker_q1', 'h'), 1, 'the job becomes claimable again once the connection is workable');

-- capacity, draining, offline
select pg_temp.reset_queue();
update public.worker_nodes set capacity_accounts = 1 where label = 'node-q2';
insert into ids values ('k1', pg_temp.mk_conn()), ('k2', pg_temp.mk_conn());
select pg_temp.mkjs(array['k1','k2']);
select is(pg_temp.claim_as('cj_worker_q2', 'i'), 1, 'node with capacity 1 claims one new account');
select is(pg_temp.claim_as('cj_worker_q2', 'j'), 0, 'a full node does not claim another unassigned account');
select is((select assigned_accounts::int from public.worker_nodes where label='node-q2'), 1, 'capacity is never exceeded');
select pg_temp.reset_queue();
insert into ids values ('m1', pg_temp.mk_conn('verifying', 'node-q1')), ('m2', pg_temp.mk_conn());
select pg_temp.mkjs(array['m1','m2']);
update public.worker_nodes set status = 'draining' where label = 'node-q1';
select is(pg_temp.claim_as('cj_worker_q1', 'k'), 1, 'a draining node only continues work for accounts it already owns');
select is((select conn from tok where k='k'), (select v from ids where k='m1'), 'and it was the job of the account it owns');
select ok((select worker_node_id is null from public.connection_private where connection_id = (select v from ids where k='m2')), 'a draining node did not take the unassigned account');
select pg_temp.reset_queue();
update public.worker_nodes set status = 'offline' where label = 'node-q1';
insert into ids values ('o1', pg_temp.mk_conn());
select pg_temp.mkj((select v from ids where k='o1'));
select is(pg_temp.claim_as('cj_worker_q1', 'l'), 0, 'an offline node claims nothing');

-- one running job per connection, then the next kind becomes available
select pg_temp.reset_queue();
insert into ids values ('r1', pg_temp.mk_conn('active', 'node-q1'));
insert into ids values ('rv', pg_temp.mk_job((select v from ids where k='r1'), 'validate', 10)), ('rt', pg_temp.mk_job((select v from ids where k='r1'), 'token_refresh', 50));
select is(pg_temp.claim_as('cj_worker_q1', 'm'), 1, 'first job of the connection claimed (validate, priority 10)');
select is(pg_temp.claim_as('cj_worker_q1', 'n'), 0, 'the same connection never has two running jobs, even for the same node');
select pg_temp.as_node('cj_worker_q1');
select is(public.complete_job(pg_temp.jb('m'), pg_temp.tk('m')), true, 'completing the running job…');
select pg_temp.as_admin();
select is(pg_temp.claim_as('cj_worker_q1', 'o'), 1, '…releases the connection: the queued token_refresh is now claimable');
select pg_temp.as_node('cj_worker_q1');
select throws_ok($$ select * from public.claim_sync_job('', 60) $$, '22023', null, 'empty worker id rejected');
select pg_temp.as_admin();

-- lease clamp + exactly-once over many jobs (sequential interleaving of two nodes)
select pg_temp.reset_queue();
insert into ids values ('lc', pg_temp.mk_conn());
select pg_temp.mkj((select v from ids where k='lc'));
select pg_temp.claim_do('cj_worker_q1', 'p', 1);
select ok((select lease_expires_at from public.sync_jobs where id = pg_temp.jb('p')) >= now() + interval '14 seconds', 'a tiny lease request is clamped to >= 15 s');
select pg_temp.reset_queue();
insert into ids select 'x' || g, pg_temp.mk_conn() from generate_series(1, 12) g;
select pg_temp.mkjs((select array_agg(k) from ids where k like 'x%'));
select is((select sum(pg_temp.claim_as(case when g % 2 = 0 then 'cj_worker_q1' else 'cj_worker_q2' end, 'e' || g))::int from generate_series(1, 20) g), 12, '20 interleaved claim attempts over 12 jobs claim exactly 12');
select is((select count(distinct job)::int from tok where k like 'e%'), 12, 'every claimed job is distinct (no job handed out twice)');
select is((select count(*)::int from public.sync_jobs where status = 'running' and claims = 1), 12, 'all 12 are running with exactly one claim each');
select is((select sum(assigned_accounts)::int from public.worker_nodes where label in ('node-q1','node-q2')), 12, 'assigned-account counters add up to the connections assigned');

-- ═════════════ D. fencing & stale workers (53–82) ═════════════
select pg_temp.reset_queue();
insert into ids values ('f1', pg_temp.mk_conn());
insert into ids values ('fj', pg_temp.mk_job((select v from ids where k='f1')));
select pg_temp.claim_do('cj_worker_q1', 'F1');
select pg_temp.as_node('cj_worker_q1');
select is((select alive from public.heartbeat_job(pg_temp.jb('F1'), pg_temp.tk('F1'), 60)), true, 'heartbeat with the right token is alive');
select is((select alive from public.heartbeat_job(pg_temp.jb('F1'), gen_random_uuid(), 60)), false, 'heartbeat with a wrong token is not alive');
select is((select alive from public.heartbeat_job(pg_temp.jb('F1'), null, 60)), false, 'heartbeat with a null token is not alive');
select is(public.complete_job(pg_temp.jb('F1'), gen_random_uuid()), false, 'complete with a wrong token changes nothing');
select is(public.fail_job(pg_temp.jb('F1'), gen_random_uuid(), 'x', 'y'), null, 'fail with a wrong token changes nothing');
select is(public.release_job(pg_temp.jb('F1'), gen_random_uuid()), false, 'release with a wrong token changes nothing');
select pg_temp.as_node('cj_worker_q2');
select is((select alive from public.heartbeat_job(pg_temp.jb('F1'), pg_temp.tk('F1'), 60)), false, 'even with the right token, another node cannot touch the job');
select is(public.complete_job(pg_temp.jb('F1'), pg_temp.tk('F1')), false, '…cannot complete it…');
select throws_ok($$ select public.connection_set_status(pg_temp.jb('F1'), pg_temp.tk('F1'), 'error', 'x', 'y') $$, 'LEASE', 'lease_lost', '…and cannot write connection state');
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.jb('F1')), 'running', 'after all the rejected attempts the job is untouched and still running');

-- a stalled worker is reaped; its stale token is dead; a new claim gets a new token
update public.sync_jobs set lease_expires_at = now() - interval '1 second' where id = pg_temp.jb('F1');
select pg_temp.as_node('cj_worker_q2');
select is(public.reap_expired_leases(), 1, 'the reaper takes exactly the expired lease');
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.jb('F1')), 'queued', 'expired job is requeued');
select is((select attempts::int from public.sync_jobs where id = pg_temp.jb('F1')), 1, 'a crash burns one attempt');
select ok((select lease_token is null and locked_node is null from public.sync_jobs where id = pg_temp.jb('F1')), 'lease cleared on requeue');
select ok((select run_after > now() from public.sync_jobs where id = pg_temp.jb('F1')), 'requeued with backoff (not immediately)');
select is((select error_code from public.sync_jobs where id = pg_temp.jb('F1')), 'lease_expired', 'reason recorded');
select is((select count(*)::int from public.integration_events where job_id = pg_temp.jb('F1') and kind = 'lease_expired'), 1, 'a lease_expired event is recorded');
update public.sync_jobs set run_after = now() where id = pg_temp.jb('F1');
select pg_temp.claim_do('cj_worker_q1', 'F2');
select isnt(pg_temp.tk('F2'), pg_temp.tk('F1'), 'a new claim gets a NEW fencing token');
select is(pg_temp.jb('F2'), pg_temp.jb('F1'), '…for the same job');
select pg_temp.as_node('cj_worker_q1');
select is((select alive from public.heartbeat_job(pg_temp.jb('F1'), (select token from tok where k='F1'), 60)), false, 'ZOMBIE: the old token can no longer heartbeat');
select is(public.complete_job(pg_temp.jb('F1'), (select token from tok where k='F1')), false, 'ZOMBIE: the old token can no longer complete');
select is(public.fail_job(pg_temp.jb('F1'), (select token from tok where k='F1'), 'x', 'y'), null, 'ZOMBIE: the old token can no longer fail the job');
select throws_ok($$ select public.connection_mark_active(pg_temp.jb('F1'), (select token from tok where k='F1'), now(), now()) $$, 'LEASE', 'lease_lost', 'ZOMBIE: cannot mark the connection active');
select throws_ok($$ select public.job_store_derived(pg_temp.jb('F1'), (select token from tok where k='F1'), 'tokens', '{"accessToken":"ZOMBIE-aaaaaaaaaaaaaaaaaaaa"}') $$, 'LEASE', 'lease_lost', 'ZOMBIE: cannot store credentials');
select is((select alive from public.heartbeat_job(pg_temp.jb('F2'), pg_temp.tk('F2'), 60)), true, 'the current holder is alive');
select is(public.complete_job(pg_temp.jb('F2'), pg_temp.tk('F2')), true, 'the current holder completes');
select is(public.complete_job(pg_temp.jb('F2'), pg_temp.tk('F2')), false, 'completing twice is rejected (second call is a no-op)');
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.jb('F2')), 'succeeded', 'job succeeded exactly once');
select ok((select lease_token is null and locked_node is null and lease_expires_at is null from public.sync_jobs where id = pg_temp.jb('F2')), 'lease cleared on success');

-- ═════════════ E. fail / retry / backoff (83–98) ═════════════
select pg_temp.reset_queue();
insert into ids values ('e1', pg_temp.mk_conn());
select pg_temp.mkj((select v from ids where k='e1'));
select pg_temp.claim_do('cj_worker_q1', 'E1');
select pg_temp.as_node('cj_worker_q1');
select is(public.fail_job(pg_temp.jb('E1'), pg_temp.tk('E1'), 'http_503', 'upstream said no from 203.0.113.9 with CJUser1@api@zzzzzzzzzzzzzzzzzzzz'), 'queued', 'a retryable failure requeues');
select pg_temp.as_admin();
select is((select attempts::int from public.sync_jobs where id = pg_temp.jb('E1')), 1, 'attempt burned');
select ok((select run_after between now() + interval '3 seconds' and now() + interval '7 seconds' from public.sync_jobs where id = pg_temp.jb('E1')), 'first retry in ~5 s (±20 %)');
select ok((select error_message not like '%203.0.113.9%' and error_message not like '%@api@%' and error_code = 'http_503' from public.sync_jobs where id = pg_temp.jb('E1')), 'failure text redacted (IP, key), code kept');
select ok((select lease_token is null and locked_by is null from public.sync_jobs where id = pg_temp.jb('E1')), 'locks cleared after a requeue');
select ok(public._backoff_seconds(1) between 4 and 6 and public._backoff_seconds(4) between 32 and 48 and public._backoff_seconds(30) between 720 and 1080, 'backoff: 5 s · 2^n, ±20 %, capped at 15 min');

-- quota wait: no attempt burned, caller-chosen delay, capped
update public.sync_jobs set run_after = now() where id = pg_temp.jb('E1');
select pg_temp.claim_do('cj_worker_q1', 'E2');
select pg_temp.as_node('cj_worker_q1');
select is(public.fail_job(pg_temp.jb('E2'), pg_temp.tk('E2'), '1600200', 'rate limited', true, 120, false), 'queued', 'a quota/rate wait requeues');
select pg_temp.as_admin();
select is((select attempts::int from public.sync_jobs where id = pg_temp.jb('E2')), 1, 'a wait does NOT burn an attempt');
select is((select deferrals::int from public.sync_jobs where id = pg_temp.jb('E2')), 1, 'waits are counted separately');
select ok((select run_after between now() + interval '119 seconds' and now() + interval '121 seconds' from public.sync_jobs where id = pg_temp.jb('E2')), 'retry honours the caller-supplied delay');
update public.sync_jobs set run_after = now(), deferrals = 20 where id = pg_temp.jb('E2');
select pg_temp.claim_do('cj_worker_q1', 'E3');
select pg_temp.as_node('cj_worker_q1');
select is(public.fail_job(pg_temp.jb('E3'), pg_temp.tk('E3'), '1600200', 'rate limited', true, 120, false), 'queued', 'at the deferral cap…');
select pg_temp.as_admin();
select is((select attempts::int from public.sync_jobs where id = pg_temp.jb('E3')), 2, '…a wait is charged as a real attempt (no infinite waiting)');

-- terminal failures
update public.sync_jobs set run_after = now(), max_attempts = 3, attempts = 2 where id = pg_temp.jb('E3');
select pg_temp.claim_do('cj_worker_q1', 'E4');
select pg_temp.as_node('cj_worker_q1');
select is(public.fail_job(pg_temp.jb('E4'), pg_temp.tk('E4'), 'http_503', 'still failing'), 'failed', 'attempts exhausted -> terminal failed');
select pg_temp.as_admin();
select is((select status from public.connections where id = (select v from ids where k='e1')), 'error', 'a terminally failed validation moves a verifying connection to error');
select is((select status_code from public.connections where id = (select v from ids where k='e1')), 'http_503', 'with the reason as status_code');
select is((select count(*)::int from public.integration_events where job_id = pg_temp.jb('E4') and kind = 'job_failed' and severity = 'error'), 1, 'a job_failed event is recorded');

select pg_temp.reset_queue();
insert into ids values ('e2', pg_temp.mk_conn());
select pg_temp.mkj((select v from ids where k='e2'));
select pg_temp.claim_do('cj_worker_q1', 'E5');
select pg_temp.as_node('cj_worker_q1');
select lives_ok($$ select public.connection_set_status(pg_temp.jb('E5'), pg_temp.tk('E5'), 'invalid_credentials', '1600001', 'CJ rejected this API key.') $$, 'worker records the precise status first');
select is(public.fail_job(pg_temp.jb('E5'), pg_temp.tk('E5'), 'invalid_credentials', 'CJ rejected this API key.', false), 'failed', 'a non-retryable failure is terminal immediately');
select pg_temp.as_admin();
select is((select status from public.connections where id = (select v from ids where k='e2')), 'invalid_credentials', 'the precise status is NOT overwritten by the generic terminal-failure side effect');
select is((select attempts::int from public.sync_jobs where id = pg_temp.jb('E5')), 1, 'a terminal failure counts the attempt');
select pg_temp.mkj((select v from ids where k='e2'));
select is(pg_temp.claim_as('cj_worker_q1', 'E6'), 0, 'with the connection rejected (invalid_credentials) no new job for it is handed out');

-- ═════════════ F. release (99–103) ═════════════
select pg_temp.reset_queue();
insert into ids values ('rl', pg_temp.mk_conn());
select pg_temp.mkj((select v from ids where k='rl'));
select pg_temp.claim_do('cj_worker_q1', 'R1');
select pg_temp.as_node('cj_worker_q1');
select is(public.release_job(pg_temp.jb('R1'), pg_temp.tk('R1'), 30), true, 'graceful release succeeds');
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.jb('R1')), 'queued', 'released job is queued again');
select is((select attempts::int from public.sync_jobs where id = pg_temp.jb('R1')), 0, 'release does not burn an attempt');
select ok((select run_after between now() + interval '29 seconds' and now() + interval '31 seconds' from public.sync_jobs where id = pg_temp.jb('R1')), 'release honours the delay');
select pg_temp.as_node('cj_worker_q1');
select is(public.release_job(pg_temp.jb('R1'), pg_temp.tk('R1'), 0), false, 'releasing with the old token afterwards is a no-op');
select pg_temp.as_admin();

-- ═════════════ G. reaper (104–111) ═════════════
select pg_temp.reset_queue();
insert into ids values ('g1', pg_temp.mk_conn()), ('g2', pg_temp.mk_conn()), ('g3', pg_temp.mk_conn()), ('g4', pg_temp.mk_conn('disconnected'));
select pg_temp.mkjs(array['g1','g2','g3','g4']);
select pg_temp.claim_do('cj_worker_q1', 'G1'); select pg_temp.claim_do('cj_worker_q1', 'G2'); select pg_temp.claim_do('cj_worker_q1', 'G3');
select is((select count(*)::int from public.sync_jobs where status = 'running'), 3, 'three running jobs');
update public.sync_jobs set lease_expires_at = now() - interval '5 seconds' where id = pg_temp.jb('G1');                       -- expired
update public.sync_jobs set lease_expires_at = now() + interval '5 seconds' where id = pg_temp.jb('G2');                       -- alive
update public.sync_jobs set lease_expires_at = now() - interval '5 seconds', cancel_requested = true where id = pg_temp.jb('G3'); -- expired but superseded
select pg_temp.as_node('cj_worker_q2');
select is(public.reap_expired_leases(), 2, 'reaper handles the two expired leases');
select is(public.reap_expired_leases(), 0, 'the reaper is idempotent (second run does nothing)');
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.jb('G2')), 'running', 'a live lease is untouched');
select is((select status from public.sync_jobs where id = pg_temp.jb('G3')), 'cancelled', 'an expired but superseded job is cancelled, not retried');
select is((select status from public.sync_jobs where connection_id = (select v from ids where k='g4')), 'cancelled', 'queued jobs of a disconnected connection are cancelled');
update public.sync_jobs set status = 'running', lease_token = gen_random_uuid(), locked_node = (select id from public.worker_nodes where label='node-q1'),
       lease_expires_at = now() - interval '1 second', attempts = max_attempts - 1, run_after = now() where id = pg_temp.jb('G1');
select pg_temp.as_node('cj_worker_q1');
select is(public.reap_expired_leases(), 1, 'a crash on the last attempt…');
select pg_temp.as_admin();
select ok((select status = 'failed' and error_code = 'lease_expired' from public.sync_jobs where id = pg_temp.jb('G1'))
          and (select status = 'error' and status_code = 'lease_expired' from public.connections where id = (select v from ids where k='g1')), '…fails the job terminally and surfaces it on the connection');

-- ═════════════ H. client path: store_secret enqueues, rotation supersedes (112–131) ═════════════
select pg_temp.reset_queue();
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'WA', public.create_workspace('Alice Q');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
insert into ids select 'WB', public.create_workspace('Bob Q');
select pg_temp.as_admin();
insert into public.workspace_members (workspace_id, user_id, role) select v, 'c3000000-0000-0000-0000-0000000000c3', 'viewer' from ids where k = 'WA';
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'hc', public.connection_create((select v from ids where k='WA'), 'cj', 'Main', 1::smallint);
select is((select count(*)::int from public.sync_jobs where connection_id = (select v from ids where k='hc')), 0, 'creating a connection enqueues nothing yet');
select lives_ok($$ select public.connection_store_secret((select v from ids where k='hc'), 'CJUserQ@api@QCANARY0123456789abcdef') $$, 'admin stores a key');
select is((select count(*)::int from public.sync_jobs where connection_id = (select v from ids where k='hc') and status = 'queued' and kind = 'validate'), 1, 'storing a key enqueues exactly one validate job');
select is((select priority::int || '/' || trigger from public.sync_jobs where connection_id = (select v from ids where k='hc')), '10/user', 'with priority 10 and trigger=user');
select pg_temp.as_admin();
select ok((select requested_by from public.sync_jobs where connection_id = (select v from ids where k='hc')) = 'a1000000-0000-0000-0000-0000000000a1'::uuid, 'requested_by is the caller');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select is((select count(*)::int from public.sync_jobs), 1, 'a viewer can see the job row (status only)');
select throws_ok($$ select lease_token from public.sync_jobs $$, '42501', null, 'but not the lease token');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select is((select count(*)::int from public.sync_jobs), 0, 'another workspace sees no jobs');
select throws_ok($$ update public.sync_jobs set status = 'succeeded' $$, '42501', null, 'a client cannot edit jobs');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select lives_ok($$ select public.connection_store_secret((select v from ids where k='hc'), 'CJUserQ@api@QCANARY0123456789abcdee') $$, 'rotating while the old job is still QUEUED…');
select is((select count(*)::int from public.sync_jobs where connection_id = (select v from ids where k='hc') and status = 'queued'), 1, '…leaves exactly one queued validate');
select is((select count(*)::int from public.sync_jobs where connection_id = (select v from ids where k='hc') and status = 'cancelled'), 1, '…and cancels the superseded one');
select pg_temp.as_admin();
select pg_temp.claim_do('cj_worker_q1', 'H1');
select is((select status from public.connections where id = (select v from ids where k='hc')), 'verifying', 'connection is verifying while the job runs');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select lives_ok($$ select public.connection_store_secret((select v from ids where k='hc'), 'CJUserQ@api@QCANARY0123456789abcdec') $$, 'rotating while the job is RUNNING…');
select pg_temp.as_admin();
select is((select cancel_requested from public.sync_jobs where id = pg_temp.jb('H1')), true, '…flags the running job for cancellation');
select is((select count(*)::int from public.sync_jobs where connection_id = (select v from ids where k='hc') and status = 'queued'), 1, '…and queues exactly one fresh validate');
select pg_temp.as_node('cj_worker_q1');
select is((select should_cancel from public.heartbeat_job(pg_temp.jb('H1'), pg_temp.tk('H1'), 60)), true, 'the old worker learns about it on its next heartbeat');
select throws_ok($$ select public.connection_set_status(pg_temp.jb('H1'), pg_temp.tk('H1'), 'invalid_credentials', '1600001', 'CJ rejected this API key.') $$, 'LEASE', 'job_cancelled',
  'a validation of the OLD key can no longer change the connection (no stale-result race)');
select throws_ok($$ select public.connection_mark_active(pg_temp.jb('H1'), pg_temp.tk('H1'), now(), now()) $$, 'LEASE', 'job_cancelled', '…nor mark it active');
select is(public.complete_job(pg_temp.jb('H1'), pg_temp.tk('H1')), true, 'it may still finish…');
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.jb('H1')), 'cancelled', '…and is recorded as cancelled, not succeeded');
select is((select status from public.connections where id = (select v from ids where k='hc')), 'verifying', 'the connection is still verifying (waiting for the NEW key to be validated)');
select is(pg_temp.claim_as('cj_worker_q1', 'H2'), 1, 'the fresh validate job is claimable once the old one is gone');
select isnt(pg_temp.jb('H2'), pg_temp.jb('H1'), 'it is a different job');
select is((select count(*)::int from public.sync_jobs where connection_id = (select v from ids where k='hc') and status = 'running'), 1, 'still one running job per connection');

-- ═════════════ I. worker state functions (132–150 …) ═════════════
select pg_temp.as_node('cj_worker_q1');
select lives_ok($$ select public.connection_record_points(pg_temp.jb('H2'), pg_temp.tk('H2'), 50000, 49000, 1000) $$, 'points mirror is recorded');
select throws_ok($$ select public.connection_record_points(pg_temp.jb('H2'), pg_temp.tk('H2'), -1, 0, 0) $$, '22023', null, 'negative points rejected');
select throws_ok($$ select public.connection_set_status(pg_temp.jb('H2'), pg_temp.tk('H2'), 'active', null, null) $$, '22023', null, 'set_status cannot set active (mark_active only)');
select lives_ok($$ select public.connection_set_status(pg_temp.jb('H2'), pg_temp.tk('H2'), 'waiting_capacity', 'ip_limit', 'CJ says: one ip limit 3 users, Your Ip is 203.0.113.7') $$, 'set_status accepts a worker status');
select pg_temp.as_admin();
select is((select status_message from public.connections where id = (select v from ids where k='hc')), 'CJ says: one ip limit 3 users, Your Ip is [ip]', 'IP address redacted in the stored status message');
select ok((select points_total = 50000 and points_remaining = 49000 and points_used_today = 1000 and points_seen_at is not null from public.connections where id = (select v from ids where k='hc')), 'points mirrored onto the connection');
select pg_temp.as_node('cj_worker_q1');
select lives_ok($$ select public.connection_mark_active(pg_temp.jb('H2'), pg_temp.tk('H2'), now() + interval '180 days', now() + interval '360 days') $$, 'mark_active');
select pg_temp.as_admin();
select ok((select status = 'active' and status_code is null and status_message is null and connected_at is not null and last_validated_at is not null and last_success_at is not null
                  and access_expires_at is not null and refresh_expires_at is not null from public.connections where id = (select v from ids where k='hc')), 'active, error cleared, timestamps + expiries set');
select is((select count(*)::int from public.integration_events where connection_id = (select v from ids where k='hc') and kind = 'validated'), 1, 'a validated event is recorded');
select pg_temp.as_node('cj_worker_q1');
select lives_ok($$ select public.job_store_derived(pg_temp.jb('H2'), pg_temp.tk('H2'), 'tokens', '{"accessToken":"QTOKCANARY-aaaaaaaaaaaaaaaaaaaa"}') $$, 'fenced derived-credential write');
select is(public.connection_read_secret((select v from ids where k='hc'), 'tokens'), '{"accessToken":"QTOKCANARY-aaaaaaaaaaaaaaaaaaaa"}', 'assigned node reads it back');
select throws_ok($$ select public.job_store_derived(pg_temp.jb('H2'), pg_temp.tk('H2'), 'api_key', 'CJUserZ@api@SHOULDNOTWORK000000000000') $$, '22023', null, 'job_store_derived cannot overwrite the user API key');
select lives_ok($$ select public.connection_set_fingerprint(pg_temp.jb('H2'), pg_temp.tk('H2'), repeat('a', 64)) $$, 'fingerprint stored');
select is(public.connection_set_fingerprint(pg_temp.jb('H2'), pg_temp.tk('H2'), repeat('a', 64)), true, 'setting the same fingerprint again is idempotent');
select throws_ok($$ select public.connection_set_fingerprint(pg_temp.jb('H2'), pg_temp.tk('H2'), 'not-a-hash') $$, '22023', null, 'malformed fingerprint rejected');
select is(public.complete_job(pg_temp.jb('H2'), pg_temp.tk('H2')), true, 'job completes');
select pg_temp.as_admin();
select is((select count(*)::int from public.connection_secrets where connection_id = (select v from ids where k='hc') and kind = 'tokens'), 1, 'exactly one tokens secret per connection');
create or replace function pg_temp.count_canary(needle text) returns int language plpgsql as $$
declare t record; n int := 0; c int;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('select count(*) from public.%I x where x::text like %L', t.tablename, '%' || needle || '%') into c;
    n := n + c;
  end loop;
  return n;
end $$;
select is(pg_temp.count_canary('QCANARY0123456789') + pg_temp.count_canary('QTOKCANARY'), 0, 'no key / token canary anywhere in public tables (jobs, events, connections included)');

-- fingerprint conflict is generic and never says where
insert into ids values ('fc', pg_temp.mk_conn('verifying', 'node-q1'));
select pg_temp.mkj((select v from ids where k='fc'));
select pg_temp.claim_do('cj_worker_q1', 'FC');
select pg_temp.as_node('cj_worker_q1');
select is(public.connection_set_fingerprint(pg_temp.jb('FC'), pg_temp.tk('FC'), repeat('a', 64)), false, 'the same CJ account on a second workspace is refused');
select pg_temp.as_admin();
select ok((select status = 'error' and status_code = 'connection_conflict' and status_message = 'This CJ account cannot be connected to this workspace.' from public.connections where id = (select v from ids where k='fc')), 'with a deliberately generic message');
select ok(not exists (select 1 from public.integration_events where kind = 'connection_conflict' and (message ilike '%workspace%' and message not like 'This CJ account cannot be connected to this workspace.')), 'events do not reveal the other workspace');

-- state functions refuse removed connections
insert into ids values ('dc', pg_temp.mk_conn('verifying', 'node-q1'));
select pg_temp.mkj((select v from ids where k='dc'));
select pg_temp.claim_do('cj_worker_q1', 'DC');
update public.connections set status = 'disconnecting' where id = (select v from ids where k='dc');
select pg_temp.as_node('cj_worker_q1');
select throws_ok($$ select public.connection_set_status(pg_temp.jb('DC'), pg_temp.tk('DC'), 'error', 'x', 'y') $$, 'LEASE', 'connection_unavailable', 'a worker cannot resurrect a connection that is being removed');
select pg_temp.as_admin();

-- ═════════════ J. verification timeout ═════════════
select pg_temp.reset_queue();
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'WA2', public.create_workspace('Alice Q2');
insert into ids select 'vt', public.connection_create((select v from ids where k='WA2'), 'cj', 'Stale', 1::smallint);
select public.connection_store_secret((select v from ids where k='vt'), 'CJUserV@api@VCANARY0123456789abcdef');
select pg_temp.as_admin();
select pg_temp.as_node('cj_worker_q1');
select is(public.expire_stale_verifications(), 0, 'a fresh pending verification is not expired');
select pg_temp.as_admin();
update public.connection_secrets set created_at = now() - interval '16 minutes' where connection_id = (select v from ids where k='vt');
select pg_temp.claim_do('cj_worker_q1', 'V1');                                   -- a live running job protects the connection
select pg_temp.as_node('cj_worker_q1');
select is(public.expire_stale_verifications(), 0, 'a connection whose validation is actively running (live lease) is left alone');
select is(public.fail_job(pg_temp.jb('V1'), pg_temp.tk('V1'), 'http_503', 'try later', true, 3600), 'queued', 'the validation is parked far in the future');
select is(public.expire_stale_verifications(), 1, 'a verification older than 15 minutes is expired');
select pg_temp.as_admin();
select ok((select status = 'error' and status_code = 'validation_timeout' and key_hint is null from public.connections where id = (select v from ids where k='vt')), 'connection -> error: validation_timeout, key hint cleared');
select is((select count(*)::int from vault.secrets where name like 'conn:' || (select v from ids where k='vt') || '%'), 0, 'the pending key is purged from Vault');
select is((select count(*)::int from public.sync_jobs where connection_id = (select v from ids where k='vt') and status = 'queued'), 0, 'its queued jobs are cancelled');
select is((select count(*)::int from public.integration_events where connection_id = (select v from ids where k='vt') and kind = 'verification_timeout'), 1, 'a verification_timeout event is recorded');
select pg_temp.as_node('cj_worker_q1');
select is(public.expire_stale_verifications(), 0, 'idempotent');
select pg_temp.as_admin();

-- ═════════════ K. token refresh scheduling ═════════════
select pg_temp.reset_queue();
insert into ids values ('t1', pg_temp.mk_conn('active', 'node-q1')), ('t2', pg_temp.mk_conn('active', 'node-q1')), ('t3', pg_temp.mk_conn('active', 'node-q2'));
update public.connections set access_expires_at = now() + interval '2 days' where id in (select v from ids where k in ('t1','t3'));
update public.connections set access_expires_at = now() + interval '90 days' where id = (select v from ids where k='t2');
select pg_temp.as_node('cj_worker_q1');
select is(public.enqueue_due_token_refreshes(), 1, 'only this node''s connection that is near expiry gets a refresh job');
select is(public.enqueue_due_token_refreshes(), 0, 'and only once');
select pg_temp.as_admin();
select ok((select kind = 'token_refresh' and trigger = 'schedule' and priority = 50 from public.sync_jobs where connection_id = (select v from ids where k='t1')), 'token_refresh / schedule / priority 50');
select is((select count(*)::int from public.sync_jobs where connection_id = (select v from ids where k='t3')), 0, 'another node''s connection is not touched');

-- ═════════════ L. node heartbeat ═════════════
select pg_temp.as_node('cj_worker_q1');
select is((select node_status from public.worker_heartbeat('worker 1.2.3 for 203.0.113.7')), 'online', 'node heartbeat returns the node state');
select pg_temp.as_admin();
select ok((select last_seen_at is not null and version not like '%203.0.113.7%' from public.worker_nodes where label = 'node-q1'), 'last_seen_at set, version redacted');
select ok((select last_seen_at is null from public.worker_nodes where label = 'node-q2'), 'a node cannot heartbeat for another node');
select pg_temp.as_node('cj_worker_q3');
select throws_ok($$ select * from public.worker_heartbeat('x') $$, '42501', null, 'an unregistered role cannot heartbeat');
select pg_temp.as_admin();

select * from finish();
rollback;
