-- Phase 3 / S7a: recovery from CJ's address limit, waiting through CJ outages, early token renewal and the staff health check.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- fixtures below are all CJ rows; the column has no default outside this rolled-back test
alter table public.catalog_products alter column provider set default 'cj';
alter table public.catalog_tracked alter column provider set default 'cj';
alter table public.webhook_hints alter column provider set default 'cj';


insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-r@example.com','',now(),now(),now());

create role cj_worker_r1 nologin in role sync_worker;
create role cj_worker_r2 nologin in role sync_worker;
grant cj_worker_r1, cj_worker_r2 to current_user with set true;
grant usage on schema extensions to cj_worker_r1, cj_worker_r2;
alter role cj_worker_r1 set search_path = public, extensions;
alter role cj_worker_r2 set search_path = public, extensions;
update public.worker_nodes set status = 'offline';
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('r-node-1', 'cj_worker_r1', 10), ('r-node-2', 'cj_worker_r2', 10);

create or replace function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_node(r text default 'cj_worker_r1') returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); execute 'set local role ' || quote_ident(r); end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); end $$;

create temp table ids (k text primary key, v uuid);
create temp table tok (k text primary key, job uuid, token uuid);
grant all on ids, tok to public;
create or replace function pg_temp.id(k text) returns uuid language sql as $$ select v from ids where k = $1 $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_node(text), pg_temp.as_admin(), pg_temp.id(text) to public;

select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'w1', public.create_workspace('r-one');
insert into ids select 'c1', public.connection_connect(pg_temp.id('w1'), 'cj', 'My CJ', 1::smallint, 'CJUser1@api@RESILIENTKEYAAAAAAAA1111');
select pg_temp.as_admin();
update public.sync_jobs set status = 'cancelled', finished_at = now() where status = 'queued';
update public.connections set status = 'active', points_total = 50000, connected_at = now() where id = pg_temp.id('c1');
update public.connection_private set worker_node_id = (select id from public.worker_nodes where label = 'r-node-1') where connection_id = pg_temp.id('c1');
update public.worker_nodes set assigned_accounts = 1 where label = 'r-node-1';
insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash)
select pg_temp.id('w1'), pg_temp.id('c1'), 'P' || g, 'Product ' || g, repeat('a', 64) from generate_series(1, 3) g;
insert into public.catalog_tracked (workspace_id, supplier_product_id) select pg_temp.id('w1'), 'P' || g from generate_series(1, 3) g
on conflict (workspace_id, provider, supplier_product_id) do nothing;

create or replace function pg_temp.c() returns public.connections language sql as $$ select * from public.connections where id = pg_temp.id('c1') $$;
create or replace function pg_temp.events(p_kind text) returns int language sql as $$
  select count(*)::int from public.integration_events where connection_id = pg_temp.id('c1') and kind = p_kind
$$;
create or replace function pg_temp.queued(p_kind text) returns int language sql as $$
  select count(*)::int from public.sync_jobs where connection_id = pg_temp.id('c1') and kind = p_kind and status = 'queued'
$$;
create or replace function pg_temp.clear_jobs() returns void language sql as $$
  delete from public.sync_jobs where connection_id = pg_temp.id('c1')
$$;
-- a run of this kind that ends with this status and code
create or replace function pg_temp.finish(p_kind text, p_status text, p_code text default null, p_params jsonb default '{}') returns uuid language plpgsql as $$
declare j uuid;
begin
  insert into public.sync_jobs (workspace_id, connection_id, kind, status, params)
  values (pg_temp.id('w1'), pg_temp.id('c1'), p_kind, 'cancelled', p_params) returning id into j;
  update public.sync_jobs set status = p_status, error_code = p_code, finished_at = now() where id = j;
  return j;
end $$;
create or replace function pg_temp.recoveries(r text default 'cj_worker_r1') returns int language plpgsql as $$
declare n int;
begin perform pg_temp.as_node(r); n := public.enqueue_due_recoveries(); perform pg_temp.as_admin(); return n; end $$;
create or replace function pg_temp.renewals() returns int language plpgsql as $$
declare n int;
begin perform pg_temp.as_node(); n := public.enqueue_due_token_refreshes(); perform pg_temp.as_admin(); return n; end $$;
create or replace function pg_temp.claim() returns void language plpgsql as $$
declare r record;
begin
  perform pg_temp.as_node();
  select * into r from public.claim_sync_job('r-test', 600);
  if r.job_id is null then raise exception 'nothing to claim'; end if;
  insert into tok values ('run', r.job_id, r.claim_token) on conflict (k) do update set job = excluded.job, token = excluded.token;
  perform pg_temp.as_admin();
end $$;
create or replace function pg_temp.reopen() returns boolean language plpgsql as $$
declare t record; res boolean;
begin
  select job, token into t from tok where k = 'run';
  perform pg_temp.as_node(); res := public.connection_reopen(t.job, t.token); perform pg_temp.as_admin();
  return res;
end $$;

-- ── grants ──
select ok(has_function_privilege('sync_worker', 'public.connection_reopen(uuid,uuid)', 'execute'), 'worker may reopen');
select ok(has_function_privilege('sync_worker', 'public.enqueue_due_recoveries()', 'execute'), 'worker may queue rechecks');
select ok(not has_function_privilege(r, f, 'execute'), r || ' may not call ' || f)
  from unnest(array['anon','authenticated']) r,
       unnest(array['public.connection_reopen(uuid,uuid)','public.enqueue_due_recoveries()','public.sync_jobs_token_watch()','public.connections_status_since()','public.ops_health()']) f;
select ok(not has_function_privilege(r, 'public.ops_health()', 'execute'), r || ' may not read the health check')
  from unnest(array['sync_worker','service_role']) r;

-- ── status_since ──
update public.connections set status_since = now() - interval '2 days', refresh_wait_until = now() + interval '1 hour', refresh_wait_reason = 'ip_limit', refresh_wait_count = 2 where id = pg_temp.id('c1');
update public.connections set status = 'active' where id = pg_temp.id('c1');
select is((pg_temp.c()).status_since, now() - interval '2 days', 'writing the same status does not restart its clock');
update public.connections set status = 'waiting_capacity' where id = pg_temp.id('c1');
select is((pg_temp.c()).status_since, now(), 'a new status does');
select is((pg_temp.c()).refresh_wait_reason, 'ip_limit', 'leaving active keeps a wait');
update public.connections set status = 'active' where id = pg_temp.id('c1');
select ok((pg_temp.c()).refresh_wait_until is null and (pg_temp.c()).refresh_wait_reason is null, 'becoming active ends the wait');
select is((pg_temp.c()).refresh_wait_count::int, 2, 'but the backoff step is kept until a run succeeds');
update public.connections set refresh_wait_count = 0 where id = pg_temp.id('c1');

-- ── connection_reopen ──
update public.connections set status = 'waiting_capacity', status_code = 'ip_limit', last_validated_at = null where id = pg_temp.id('c1');
insert into public.sync_jobs (workspace_id, connection_id, kind, params) values (pg_temp.id('w1'), pg_temp.id('c1'), 'hydrate', '{"pids":["P1"]}');
select pg_temp.claim();
select is(pg_temp.reopen(), false, 'a never validated key is not reopened by a run');
select is((pg_temp.c()).status, 'waiting_capacity', 'and stays waiting');
update public.connections set last_validated_at = now() - interval '1 day' where id = pg_temp.id('c1');
update public.connection_secrets set rotated_at = now() - interval '1 hour' where connection_id = pg_temp.id('c1') and kind = 'api_key';
select is(pg_temp.reopen(), false, 'a key replaced after the last validation is not reopened either');
update public.connections set last_validated_at = now() where id = pg_temp.id('c1');
select is(pg_temp.reopen(), true, 'a validated key is reopened');
select ok((pg_temp.c()).status = 'active' and (pg_temp.c()).status_code is null and (pg_temp.c()).status_message is null, 'connection is active and the code cleared');
select is(pg_temp.events('connection_recovered'), 1, 'recovery is recorded');
select is(pg_temp.reopen(), true, 'already active: still true');
select is(pg_temp.events('connection_recovered'), 1, 'without a second event');
update public.connections set status = 'invalid_credentials' where id = pg_temp.id('c1');
select is(pg_temp.reopen(), false, 'a rejected key is never reopened');
select is((pg_temp.c()).status, 'invalid_credentials', 'and keeps its status');
select pg_temp.as_node('cj_worker_r2');
select throws_ok($$ select public.connection_reopen((select job from tok where k = 'run'), (select token from tok where k = 'run')) $$, 'LEASE', null, 'another engine cannot use this run');
select pg_temp.as_node();
select throws_ok($$ select public.connection_reopen((select job from tok where k = 'run'), gen_random_uuid()) $$, 'LEASE', null, 'a stale lease cannot reopen');
select pg_temp.as_admin();

-- ── rechecking a connection left waiting ──
select pg_temp.clear_jobs();
update public.connections set status = 'waiting_capacity', last_error_at = now() - interval '29 minutes' where id = pg_temp.id('c1');
select is(pg_temp.recoveries(), 0, 'not before 30 minutes');
update public.connections set last_error_at = now() - interval '31 minutes' where id = pg_temp.id('c1');
select is(pg_temp.recoveries('cj_worker_r2'), 0, 'only the engine the connection belongs to');
insert into public.sync_jobs (workspace_id, connection_id, kind, params, run_after) values (pg_temp.id('w1'), pg_temp.id('c1'), 'hydrate', '{"pids":["P1"]}', now() + interval '1 hour');
select is(pg_temp.recoveries(), 0, 'not while a run is still waiting to retry');
select pg_temp.clear_jobs();
select is(pg_temp.recoveries(), 1, 'after 31 quiet minutes a recheck is queued');
select results_eq($$ select kind, trigger, priority::int from public.sync_jobs where connection_id = pg_temp.id('c1') and status = 'queued' $$,
  $$ values ('validate', 'schedule', 10) $$, 'it is a full validation');
select is(pg_temp.recoveries(), 0, 'and not queued twice');
update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = pg_temp.id('c1');
select is(pg_temp.recoveries(), 0, 'nor again within 30 minutes of the last one');
update public.sync_jobs set created_at = now() - interval '31 minutes' where connection_id = pg_temp.id('c1');
select is(pg_temp.recoveries(), 1, 'but again after that');
select pg_temp.clear_jobs();
update public.connections set status = 'active' where id = pg_temp.id('c1');
select is(pg_temp.recoveries(), 0, 'an active connection is not rechecked');

-- ── outages wait instead of switching updates off ──
update public.connections set refresh_every_hours = 24, refresh_failures = 0, refresh_wait_count = 0 where id = pg_temp.id('c1');
update public.catalog_tracked set refresh_attempted_at = now() where workspace_id = pg_temp.id('w1');
create temp table run (id uuid);
insert into run select pg_temp.finish('refresh', 'cancelled', null, '{"pids":["P1","P2"]}');
insert into public.sync_job_items (job_id, workspace_id, connection_id, item_key, status) select id, pg_temp.id('w1'), pg_temp.id('c1'), 'pid:P1', 'succeeded' from run;
update public.sync_jobs set status = 'failed', error_code = 'supplier_unavailable', finished_at = now() where id = (select id from run);
select is((pg_temp.c()).refresh_wait_until, now() + interval '30 minutes', 'first outage: wait 30 minutes');
select is((pg_temp.c()).refresh_wait_reason, 'supplier_unavailable', 'with the reason');
select is((pg_temp.c()).refresh_failures::int, 0, 'an outage does not count toward switching updates off');
select is((select array_agg(supplier_product_id order by supplier_product_id) from public.catalog_tracked where workspace_id = pg_temp.id('w1') and refresh_attempted_at is null),
  array['P2'], 'what the run did not update is due again; what it did, and other products, are not');
select pg_temp.finish('refresh', 'failed', 'ip_limit');
select is((pg_temp.c()).refresh_wait_until, now() + interval '60 minutes', 'second: 60 minutes');
select pg_temp.finish('refresh', 'failed', 'rate_limit');
select is((pg_temp.c()).refresh_wait_until, now() + interval '120 minutes', 'third: 120 minutes');
select pg_temp.finish('refresh', 'failed', 'quota');
select is((pg_temp.c()).refresh_wait_until, now() + interval '240 minutes', 'fourth: 240 minutes');
select pg_temp.finish('refresh', 'failed', 'supplier_unavailable');
select is((pg_temp.c()).refresh_wait_until, now() + interval '360 minutes', 'fifth: capped at 6 hours');
select pg_temp.finish('refresh', 'failed', 'supplier_unavailable') from generate_series(1, 4);
select is((pg_temp.c()).refresh_wait_until, now() + interval '360 minutes', 'and stays there');
select is((pg_temp.c()).refresh_every_hours::int, 24, 'automatic updates stay on after nine outages');
select is(pg_temp.events('refresh_waiting'), 1, 'one notice for the whole outage');

update public.catalog_tracked set refresh_attempted_at = null where workspace_id = pg_temp.id('w1');
update public.catalog_products set hydrated_at = null, availability = 'active' where workspace_id = pg_temp.id('w1');
select pg_temp.as_node();
select is(public.enqueue_due_refreshes(), 0, 'no scheduled update while waiting');
select pg_temp.as_admin();
update public.connections set webhook_state = 'on' where id = pg_temp.id('c1');
insert into public.webhook_hints (workspace_id, connection_id, supplier_product_id, first_seen_at) values (pg_temp.id('w1'), pg_temp.id('c1'), 'P3', now() - interval '1 hour');
select pg_temp.as_node();
select is(public.enqueue_due_webhook_refreshes(), 0, 'no alert-driven update while waiting');
select pg_temp.as_admin();
update public.connections set refresh_wait_until = now() - interval '1 second' where id = pg_temp.id('c1');
select pg_temp.as_node();
select is(public.enqueue_due_refreshes(), 1, 'scheduled updates resume when the wait ends');
select is(public.enqueue_due_webhook_refreshes(), 1, 'and alert-driven ones');
select pg_temp.as_admin();
select pg_temp.clear_jobs();

select pg_temp.finish('refresh', 'succeeded');
select ok((pg_temp.c()).refresh_wait_count = 0 and (pg_temp.c()).refresh_wait_until is null and (pg_temp.c()).refresh_wait_reason is null, 'a success ends the wait and the backoff');
update public.connections set refresh_failures = 2 where id = pg_temp.id('c1');
select pg_temp.finish('webhook_refresh', 'failed', 'supplier_unavailable');
select is((pg_temp.c()).refresh_wait_until, now() + interval '30 minutes', 'an outage during an alert-driven run waits too');
select pg_temp.finish('webhook_refresh', 'succeeded');
select ok((pg_temp.c()).refresh_wait_until is null, 'its success ends the wait');
select is((pg_temp.c()).refresh_failures::int, 2, 'but alert-driven runs never touch the scheduled-update failure count');
select pg_temp.finish('webhook_refresh', 'failed', 'supplier_rejected');
select is((pg_temp.c()).refresh_failures::int, 2, 'neither when they fail');
select pg_temp.finish('refresh', 'failed', 'supplier_unknown');
select is((pg_temp.c()).refresh_failures::int, 3, 'an unexplained failure still counts');

select pg_temp.finish('refresh', 'failed', 'supplier_unavailable');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select public.connection_set_refresh(pg_temp.id('c1'), 12::smallint);
select pg_temp.as_admin();
select ok((pg_temp.c()).refresh_wait_count = 0 and (pg_temp.c()).refresh_wait_until is null, 'choosing a schedule again clears the wait');

-- ── token renewal ──
select pg_temp.clear_jobs();
update public.connections set refresh_every_hours = null, access_expires_at = now() + interval '31 days', last_validated_at = now() - interval '25 hours' where id = pg_temp.id('c1');
select is(pg_temp.renewals(), 0, '31 days ahead: not yet');
update public.connections set access_expires_at = now() + interval '29 days', last_validated_at = now() - interval '1 hour' where id = pg_temp.id('c1');
select is(pg_temp.renewals(), 0, '29 days ahead but validated an hour ago: not yet');
update public.connections set last_validated_at = now() - interval '25 hours' where id = pg_temp.id('c1');
select is(pg_temp.renewals(), 1, '29 days ahead and not validated for a day: renew');
update public.sync_jobs set status = 'cancelled', finished_at = now(), created_at = now() - interval '23 hours' where connection_id = pg_temp.id('c1');
select is(pg_temp.renewals(), 0, 'at most once a day this far out');
update public.sync_jobs set created_at = now() - interval '25 hours' where connection_id = pg_temp.id('c1');
select is(pg_temp.renewals(), 1, 'again the next day');
select pg_temp.clear_jobs();
update public.connections set access_expires_at = now() + interval '2 days', last_validated_at = now() where id = pg_temp.id('c1');
select is(pg_temp.renewals(), 1, 'last 3 days: renew even if just validated');
update public.sync_jobs set status = 'cancelled', finished_at = now(), created_at = now() - interval '59 minutes' where connection_id = pg_temp.id('c1');
select is(pg_temp.renewals(), 0, 'at most hourly');
update public.sync_jobs set created_at = now() - interval '61 minutes' where connection_id = pg_temp.id('c1');
select is(pg_temp.renewals(), 1, 'again after an hour');

-- ── renewal that keeps failing ──
select pg_temp.clear_jobs();
select pg_temp.finish('token_refresh', 'failed', 'supplier_unavailable') from generate_series(1, 2);
select is((pg_temp.c()).token_renewal_failures::int, 2, 'failures are counted');
select is(pg_temp.events('token_renewal_failing'), 0, 'two are not yet worth a warning');
select pg_temp.finish('token_refresh', 'failed', 'supplier_unavailable') from generate_series(1, 2);
select is((pg_temp.c()).token_renewal_failures::int, 4, 'counting goes on');
select is(pg_temp.events('token_renewal_failing'), 1, 'one warning, at the third');
select pg_temp.finish('validate', 'failed', 'supplier_unavailable');
select is((pg_temp.c()).token_renewal_failures::int, 4, 'a failed check is not a failed renewal');
select pg_temp.finish('validate', 'succeeded');
select is((pg_temp.c()).token_renewal_failures::int, 0, 'a successful check resets it');
select pg_temp.finish('token_refresh', 'failed', 'supplier_unavailable');
select pg_temp.finish('token_refresh', 'succeeded');
select is((pg_temp.c()).token_renewal_failures::int, 0, 'so does a successful renewal');

-- ── health check ──
select pg_temp.clear_jobs();
update public.connections set status = 'active' where id = pg_temp.id('c1');
create or replace function pg_temp.mine(p_key text) returns jsonb language sql as $$
  select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(public.ops_health() -> p_key) e where e ->> 'connection_id' = pg_temp.id('c1')::text
$$;
insert into public.sync_jobs (workspace_id, connection_id, kind, params, run_after) values (pg_temp.id('w1'), pg_temp.id('c1'), 'hydrate', '{"pids":["P1"]}', now() - interval '9 minutes');
select is(pg_temp.mine('overdue'), '[]'::jsonb, 'nine minutes waiting is fine');
update public.sync_jobs set run_after = now() - interval '11 minutes' where connection_id = pg_temp.id('c1');
select is(pg_temp.mine('overdue') -> 0 ->> 'minutes', '11', 'eleven is reported');
select ok((public.ops_health() ->> 'overdue_count')::int >= 1 and (public.ops_health() -> 'queue' ->> 'oldest_due_minutes')::int >= 11, 'in the counts too');
update public.connections set status = 'invalid_credentials' where id = pg_temp.id('c1');
select is(pg_temp.mine('overdue'), '[]'::jsonb, 'a run waiting for the user''s new key is not a problem of ours');
select ok((public.ops_health() -> 'queue' ->> 'blocked_by_user')::int >= 1, 'it is counted as blocked by the user');
update public.connections set status = 'active' where id = pg_temp.id('c1');
update public.sync_jobs set run_after = now() where connection_id = pg_temp.id('c1');
select pg_temp.claim();
update public.sync_jobs set lease_expires_at = now() - interval '11 minutes' where connection_id = pg_temp.id('c1');
select is(pg_temp.mine('overdue') -> 0 ->> 'status', 'running', 'a run nobody is renewing is reported');
update public.sync_jobs set lease_expires_at = now() + interval '1 minute' where connection_id = pg_temp.id('c1');
select is(pg_temp.mine('overdue'), '[]'::jsonb, 'a healthy running run is not');
select pg_temp.clear_jobs();

create or replace function pg_temp.stuck_after(p_status text, p_minutes int) returns int language plpgsql as $$
begin
  update public.connections set status = 'active' where id = pg_temp.id('c1');
  update public.connections set status = p_status where id = pg_temp.id('c1');
  update public.connections set status_since = now() - make_interval(mins => p_minutes) where id = pg_temp.id('c1');
  return jsonb_array_length(pg_temp.mine('stuck'));
end $$;
select is(pg_temp.stuck_after('waiting_capacity', 59), 0, 'waiting 59 minutes: not stuck');
select is(pg_temp.stuck_after('waiting_capacity', 61), 1, 'waiting 61 minutes: stuck');
select is(pg_temp.stuck_after('verifying', 19), 0, 'verifying 19 minutes: not stuck');
select is(pg_temp.stuck_after('verifying', 21), 1, 'verifying 21 minutes: stuck');
select is(pg_temp.stuck_after('disconnecting', 14), 0, 'disconnecting 14 minutes: not stuck');
select is(pg_temp.stuck_after('disconnecting', 16), 1, 'disconnecting 16 minutes: stuck');

select pg_temp.finish('validate', 'failed', 'supplier_unavailable');
select ok((public.ops_health() -> 'failures_24h' ->> 'supplier_unavailable')::int >= 1, 'recent failures are counted by code');
select ok(public.ops_health()::text !~ 'RESILIENTKEY', 'no key in the report');

-- ── disconnecting clears the waits ──
update public.connections set status = 'active', refresh_wait_count = 3, refresh_wait_until = now() + interval '1 hour', refresh_wait_reason = 'quota', token_renewal_failures = 3 where id = pg_temp.id('c1');
update public.connections set status = 'disconnected', disconnected_at = now() where id = pg_temp.id('c1');
select ok((pg_temp.c()).refresh_wait_count = 0 and (pg_temp.c()).refresh_wait_until is null and (pg_temp.c()).refresh_wait_reason is null and (pg_temp.c()).token_renewal_failures = 0,
  'a disconnected connection carries nothing over');

select * from finish();
rollback;
