-- Phase 3 / S7b: saved searches (by hand or on a schedule) and the list of failed items.
-- now() does not move inside a test, so "time passing" is simulated by moving the stored timestamps back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
select ('a1000000-0000-0000-0000-00000000000' || n)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ss-' || n || '@example.com', '', now(), now(), now()
  from generate_series(1, 5) n;

create role cj_worker_q1 nologin in role sync_worker;
create role cj_worker_q2 nologin in role sync_worker;
grant cj_worker_q1, cj_worker_q2 to current_user with set true;
grant usage on schema extensions to cj_worker_q1, cj_worker_q2;
alter role cj_worker_q1 set search_path = public, extensions;
alter role cj_worker_q2 set search_path = public, extensions;
update public.worker_nodes set status = 'offline';
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('q-node-1', 'cj_worker_q1', 10), ('q-node-2', 'cj_worker_q2', 10);

-- 1 owner, 2 admin, 3 member, 4 viewer, 5 outsider
create or replace function pg_temp.as(n int) returns void language plpgsql as $$
declare uid uuid := ('a1000000-0000-0000-0000-00000000000' || n)::uuid;
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_node(r text default 'cj_worker_q1') returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); execute 'set local role ' || quote_ident(r); end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); end $$;

create temp table ids (k text primary key, v uuid);
create temp table tok (k text primary key, job uuid, token uuid, kind text);
create temp table pick (a bigint[]);
grant all on ids, tok, pick to public;
create or replace function pg_temp.id(k text) returns uuid language sql as $$ select v from ids where k = $1 $$;
grant execute on function pg_temp.as(int), pg_temp.as_node(text), pg_temp.as_admin(), pg_temp.id(text) to public;

select pg_temp.as(1);
insert into ids select 'w1', public.create_workspace('q-one');
insert into ids select 'w2', public.create_workspace('q-two');
select pg_temp.as_admin();
insert into public.workspace_members (workspace_id, user_id, role)
values (pg_temp.id('w1'), 'a1000000-0000-0000-0000-000000000002', 'admin'),
       (pg_temp.id('w1'), 'a1000000-0000-0000-0000-000000000003', 'member'),
       (pg_temp.id('w1'), 'a1000000-0000-0000-0000-000000000004', 'viewer');

create or replace function pg_temp.c() returns public.connections language sql as $$ select * from public.connections where id = pg_temp.id('c1') $$;
create or replace function pg_temp.s(k text) returns public.saved_searches language sql as $$ select * from public.saved_searches where id = pg_temp.id(k) $$;
create or replace function pg_temp.j(p_id uuid) returns public.sync_jobs language sql as $$ select * from public.sync_jobs where id = p_id $$;
create or replace function pg_temp.events(p_kind text) returns int language sql as $$
  select count(*)::int from public.integration_events where workspace_id = pg_temp.id('w1') and kind = p_kind
$$;
create or replace function pg_temp.jobs(p_kind text, p_status text default 'queued') returns int language sql as $$
  select count(*)::int from public.sync_jobs where workspace_id = pg_temp.id('w1') and kind = p_kind and status = p_status
$$;
create or replace function pg_temp.clear_jobs() returns void language sql as $$
  delete from public.sync_jobs where workspace_id = pg_temp.id('w1');
$$;
create or replace function pg_temp.fresh_day() returns void language sql as $$
  delete from public.budget_reservations where workspace_id = pg_temp.id('w1');
  delete from public.budget_usage where workspace_id = pg_temp.id('w1');
$$;
create or replace function pg_temp.set_used(p_used int) returns void language sql as $$
  insert into public.budget_usage (workspace_id, pool, period_key, used, limit_snapshot) values (pg_temp.id('w1'), 'cj', public._budget_period_key(), p_used, 30000)
  on conflict (workspace_id, pool, period_key) do update set used = excluded.used, reserved = 0
$$;
create or replace function pg_temp.due(k text) returns void language sql as $$
  update public.saved_searches set next_run_at = now() - interval '1 minute' where id = pg_temp.id(k)
$$;
create or replace function pg_temp.enqueue_due(r text default 'cj_worker_q1') returns int language plpgsql as $$
declare n int;
begin perform pg_temp.as_node(r); n := public.enqueue_due_saved_searches(); perform pg_temp.as_admin(); return n; end $$;
-- claim the next job; remembers its lease under 'run' and returns its kind
create or replace function pg_temp.claim() returns text language plpgsql as $$
declare r record;
begin
  perform pg_temp.as_node();
  select * into r from public.claim_sync_job('q-test', 600);
  perform pg_temp.as_admin();
  if r.job_id is null then return null; end if;
  insert into tok values ('run', r.job_id, r.claim_token, r.job_kind) on conflict (k) do update set job = excluded.job, token = excluded.token, kind = excluded.kind;
  return r.job_kind;
end $$;
create or replace function pg_temp.run_id() returns uuid language sql as $$ select job from tok where k = 'run' $$;
create or replace function pg_temp.work(p_sql text) returns text language plpgsql as $$
declare t record; res text;
begin
  select job, token into t from tok where k = 'run';
  perform pg_temp.as_node();
  execute format('select (%s)::text', replace(replace(p_sql, '$job', quote_literal(t.job) || '::uuid'), '$token', quote_literal(t.token) || '::uuid')) into res;
  perform pg_temp.as_admin();
  return res;
end $$;
create or replace function pg_temp.begin_search() returns text language sql as $$ select pg_temp.work('select conn_status from public.discovery_begin($job, $token)') $$;
create or replace function pg_temp.commit_page(p_page int, p_planned int, p_pid text default null) returns text language sql as $$
  select pg_temp.work(format('select inserted from public.discovery_commit_page($job, $token, %s, %s, 50, %L::jsonb)', p_page, p_planned,
                             case when p_pid is null then '[]' else jsonb_build_array(jsonb_build_object('pid', p_pid, 'title', 'Found ' || p_pid))::text end))
$$;
create or replace function pg_temp.complete() returns text language sql as $$ select pg_temp.work('public.complete_job($job, $token)') $$;
create or replace function pg_temp.fail(p_code text) returns text language sql as $$
  select pg_temp.work(format('public.fail_job($job, $token, %L, ''boom'', false)', p_code))
$$;
-- the due search is queued, claimed and ends this way; returns the job id
create or replace function pg_temp.scheduled_run(k text, p_end text) returns uuid language plpgsql as $$
begin
  perform pg_temp.due(k);
  if pg_temp.enqueue_due() <> 1 then raise exception 'nothing queued'; end if;
  if pg_temp.claim() <> 'saved_search' then raise exception 'claimed something else'; end if;
  if p_end = 'ok' then perform pg_temp.commit_page(1, 1); perform pg_temp.complete();
  else perform pg_temp.fail(p_end);
  end if;
  return pg_temp.run_id();
end $$;
-- items of the failed list as the member sees it
create or replace function pg_temp.open_items() returns setof text language plpgsql as $$
begin
  perform pg_temp.as(3);
  return query select f.group_key || ' ' || f.item_key || ' ' || coalesce(f.code, '-') from public.failed_items(pg_temp.id('w1')) f order by 1;
  perform pg_temp.as_admin();
end $$;
create or replace function pg_temp.open_count() returns int language plpgsql as $$
declare n int;
begin n := (select count(*) from pg_temp.open_items()); perform pg_temp.as_admin(); return n; end $$;
create or replace function pg_temp.item_ids(p_key text) returns bigint[] language plpgsql as $$
declare a bigint[];
begin
  perform pg_temp.as(3);
  select array_agg(f.item_id) into a from public.failed_items(pg_temp.id('w1')) f where f.item_key like p_key;
  perform pg_temp.as_admin();
  delete from pick;
  insert into pick values (a);                    -- chosen before switching to the member, then read from here
  return a;
end $$;

-- ── grants ──
select ok(has_function_privilege('sync_worker', f, 'execute'), 'worker may call ' || f)
  from unnest(array['public.enqueue_due_saved_searches()','public.job_should_yield(uuid,uuid)']) f;
select ok(not has_function_privilege(r, f, 'execute'), r || ' may not call ' || f)
  from unnest(array['anon','authenticated']) r,
       unnest(array['public.enqueue_due_saved_searches()','public.job_should_yield(uuid,uuid)','public._open_failures(uuid)','public._record_unreached(public.sync_jobs,text)','public._saved_search_params(jsonb)']) f;
select ok(not has_function_privilege(r, f, 'execute'), r || ' may not call ' || f)
  from unnest(array['anon','sync_worker']) r,
       unnest(array['public.saved_search_create(uuid,text,text,jsonb,smallint)','public.saved_search_set_schedule(uuid,smallint)','public.saved_search_delete(uuid)',
                    'public.saved_search_run(uuid)','public.failed_items(uuid,integer)','public.request_retry_items(uuid,bigint[])','public.dismiss_failed_items(uuid,bigint[])']) f;
select ok(not has_table_privilege('authenticated', 'public.saved_searches', 'INSERT,UPDATE,DELETE'), 'signed-in users cannot write saved_searches directly');
select ok(not has_table_privilege('anon', 'public.saved_searches', 'SELECT'), 'anon cannot read saved_searches');
select ok(not has_table_privilege('sync_worker', 'public.saved_searches', 'SELECT,INSERT,UPDATE,DELETE'), 'the worker role has no table access');

-- ── saving ──
select pg_temp.as(2);
select throws_ok($$ select public.saved_search_create(pg_temp.id('w1'), 'cj', 'x', '{}', 24::smallint) $$, '55000', 'connection_not_active', 'no schedule without an active connection');
insert into ids select 's0', public.saved_search_create(pg_temp.id('w1'), 'cj', 'Saved only', '{"keyWord":"lamp"}');
select pg_temp.as_admin();
select is((pg_temp.s('s0')).every_hours, null, 'saving without a connection is fine, unscheduled');
delete from public.saved_searches;

select pg_temp.as(1);
insert into ids select 'c1', public.connection_connect(pg_temp.id('w1'), 'cj', 'My CJ', 1::smallint, 'CJUser1@api@SAVEDSEARCHKEYAAAAAA1111');
select pg_temp.as_admin();
update public.sync_jobs set status = 'cancelled', finished_at = now() where status = 'queued';
update public.connections set status = 'active', points_total = 50000, connected_at = now() where id = pg_temp.id('c1');
update public.connection_private set worker_node_id = (select id from public.worker_nodes where label = 'q-node-1') where connection_id = pg_temp.id('c1');
update public.worker_nodes set assigned_accounts = 1 where label = 'q-node-1';
select pg_temp.clear_jobs();

select pg_temp.as(3);
select throws_ok($$ select public.saved_search_create(pg_temp.id('w1'), 'cj', 'Lamps', '{}') $$, '42501', null, 'a member cannot save a search');
select pg_temp.as(4);
select throws_ok($$ select public.saved_search_create(pg_temp.id('w1'), 'cj', 'Lamps', '{}') $$, '42501', null, 'a viewer cannot');
select pg_temp.as(5);
select throws_ok($$ select public.saved_search_create(pg_temp.id('w1'), 'cj', 'Lamps', '{}') $$, '42501', null, 'an outsider cannot');
select pg_temp.as(2);
select throws_ok($$ select public.saved_search_create(pg_temp.id('w1'), 'cj', '   ', '{}') $$, '22023', 'invalid name', 'a name is required');
select throws_ok($$ select public.saved_search_create(pg_temp.id('w1'), 'cj', repeat('n', 61), '{}') $$, '22023', 'invalid name', 'at most 60 characters');
select throws_ok($$ select public.saved_search_create(pg_temp.id('w1'), 'cj', 'Lamps', '{}', 6::smallint) $$, '22023', null, 'only the offered schedules');
select throws_ok($$ select public.saved_search_create(pg_temp.id('w1'), 'cj', 'Lamps', '{"maxPages":9}') $$, '22023', null, 'search settings are validated');
insert into ids select 's1', public.saved_search_create(pg_temp.id('w1'), 'cj', E'  Lamps\t ', '{"keyWord":"lamp","orderBy":3,"maxPages":2,"junk":"x"}', 24::smallint);
select throws_ok($$ select public.saved_search_create(pg_temp.id('w1'), 'cj', 'LAMPS', '{}') $$, '23505', 'name_taken', 'names are unique, ignoring case');
select pg_temp.as_admin();
select is((pg_temp.s('s1')).name, 'Lamps', 'the name is tidied');
select is((pg_temp.s('s1')).params, '{"keyWord":"lamp","orderBy":0,"maxPages":2,"pageSize":100}'::jsonb, 'CJ''s default order and unknown keys dropped');
select is((pg_temp.s('s1')).next_run_at, now(), 'a new schedule is due at once');
select is(pg_temp.events('saved_search_created'), 2, 'saving is recorded');
select pg_temp.as(1);
insert into ids select 's2', public.saved_search_create(pg_temp.id('w1'), 'cj', 'Chairs', '{"keyWord":"chair","maxPages":5}');
insert into ids select 's3', public.saved_search_create(pg_temp.id('w1'), 'cj', 'Three', '{}');
insert into ids select 's4', public.saved_search_create(pg_temp.id('w1'), 'cj', 'Four', '{}');
insert into ids select 's5', public.saved_search_create(pg_temp.id('w1'), 'cj', 'Five', '{}');
select throws_ok($$ select public.saved_search_create(pg_temp.id('w1'), 'cj', 'Six', '{}') $$, '54000', 'search_limit', 'five saved searches at most');
select pg_temp.as(4);
select is((select count(*)::int from public.saved_searches), 5, 'every member can read them');
select pg_temp.as(5);
select is((select count(*)::int from public.saved_searches), 0, 'an outsider sees none');
select pg_temp.as_admin();
delete from public.saved_searches where id in (pg_temp.id('s3'), pg_temp.id('s4'), pg_temp.id('s5'));

-- ── scheduling ──
select pg_temp.as(3);
select throws_ok($$ select public.saved_search_set_schedule(pg_temp.id('s2'), 24::smallint) $$, '42501', null, 'a member cannot schedule');
select pg_temp.as(5);
select throws_ok($$ select public.saved_search_set_schedule(pg_temp.id('s2'), 24::smallint) $$, '42501', null, 'an outsider cannot');
select pg_temp.as(2);
select throws_ok($$ select public.saved_search_set_schedule(pg_temp.id('s2'), 3::smallint) $$, '22023', null, 'only the offered schedules');
select pg_temp.as_admin();

select is(pg_temp.enqueue_due(), 1, 'the due search is queued');
select is((select count(*)::int from public.sync_jobs where kind = 'saved_search' and status = 'queued' and trigger = 'schedule' and priority = 150
            and search_id = pg_temp.id('s1') and params = (pg_temp.s('s1')).params and pages_planned = 2 and title = 'Scheduled search: Lamps'), 1, 'as its own kind, behind people');
select ok((pg_temp.s('s1')).last_run_at = now() and (pg_temp.s('s1')).next_run_at = now() + interval '24 hours', 'and the next run is a day later');
select is(pg_temp.enqueue_due(), 0, 'nothing more while one is waiting');
select pg_temp.as(2);
select public.saved_search_set_schedule(pg_temp.id('s1'), 24::smallint);
select pg_temp.as_admin();
select is((pg_temp.s('s1')).next_run_at, now() + interval '24 hours', 'saving the same schedule changes nothing');
select pg_temp.as(2);
select public.saved_search_set_schedule(pg_temp.id('s1'), null);
select pg_temp.as_admin();
select ok((pg_temp.s('s1')).every_hours is null and (pg_temp.s('s1')).next_run_at is null, 'turned off');
select is(pg_temp.jobs('saved_search', 'cancelled'), 1, 'and its waiting run is cancelled');
select pg_temp.as(2);
select public.saved_search_set_schedule(pg_temp.id('s1'), 48::smallint);
select public.saved_search_set_schedule(pg_temp.id('s2'), 24::smallint);
select pg_temp.as_admin();
update public.saved_searches set next_run_at = now() - interval '2 minutes' where id = pg_temp.id('s2');
update public.saved_searches set created_at = now() - interval '1 hour' where id = pg_temp.id('s1');
select pg_temp.due('s1');
select is(pg_temp.enqueue_due('cj_worker_q2'), 0, 'another engine does not queue for this account');
select is(pg_temp.enqueue_due(), 1, 'two due: one at a time');
select is((select search_id from public.sync_jobs where kind = 'saved_search' and status = 'queued'), pg_temp.id('s2'), 'the one waiting longest first');
select pg_temp.clear_jobs();
select is(pg_temp.enqueue_due(), 1, 'then the other');
select pg_temp.clear_jobs();
select is(pg_temp.enqueue_due(), 0, 'neither is due again yet');

select pg_temp.due('s1');
update public.connections set refresh_wait_until = now() + interval '1 hour' where id = pg_temp.id('c1');
select is(pg_temp.enqueue_due(), 0, 'nothing is queued while waiting for CJ');
update public.connections set refresh_wait_until = null, status = 'suspended' where id = pg_temp.id('c1');
select is(pg_temp.enqueue_due(), 0, 'nor while the connection is not active');
update public.connections set status = 'active' where id = pg_temp.id('c1');

-- ── points: a run is queued only when all of it fits ──
select pg_temp.set_used(29950);                                       -- 50 left, the 2 page search needs 100
select is(pg_temp.enqueue_due(), 0, 'not enough points: held back');
select ok((pg_temp.s('s1')).skipped_at = now() and (pg_temp.s('s1')).next_run_at < now(), 'marked, and still due');
select is(pg_temp.enqueue_due(), 0, 'still held back');
select is(pg_temp.events('saved_search_skipped'), 1, 'told once a day');
select pg_temp.fresh_day();
select is(pg_temp.enqueue_due(), 1, 'runs once there are points');
select is((pg_temp.s('s1')).skipped_at, null, 'and the mark is cleared');
select pg_temp.clear_jobs();

-- all scheduled searches together: 30 % of the limit (9000 of 30000)
insert into public.sync_jobs (workspace_id, connection_id, kind, status, points_used) values (pg_temp.id('w1'), pg_temp.id('c1'), 'saved_search', 'succeeded', 8900);
update public.saved_searches set next_run_at = now() - interval '2 minutes', skipped_at = null where id = pg_temp.id('s2');   -- 5 pages = 250
select pg_temp.due('s1');                                                                                                     -- 2 pages = 100
select is(pg_temp.enqueue_due(), 1, 'within the share something still runs');
select is((select search_id from public.sync_jobs where kind = 'saved_search' and status = 'queued'), pg_temp.id('s1'), 'the smaller one that fits');
select ok((pg_temp.s('s2')).skipped_at is not null, 'the bigger one is held back');
update public.sync_jobs set points_used = 100, status = 'succeeded' where status = 'queued' and kind = 'saved_search';
select pg_temp.due('s1');
select is(pg_temp.enqueue_due(), 0, 'the share is used up, although the day still has points');
update public.sync_jobs set created_at = now() - interval '2 days';
select is(pg_temp.enqueue_due(), 1, 'yesterday''s runs do not count today');
select pg_temp.clear_jobs();
update public.saved_searches set next_run_at = now() + interval '1 day', skipped_at = null;

-- ── a person's search is never replaced or delayed ──
select pg_temp.due('s1');
select pg_temp.enqueue_due();
select pg_temp.as(3);
insert into ids select 'person', public.enqueue_discovery(pg_temp.id('c1'), '{"keyWord":"mine"}');
select pg_temp.as_admin();
select is((pg_temp.j(pg_temp.id('person'))).kind, 'discovery', 'a person gets their own run, not the scheduled one');
select is(pg_temp.claim(), 'discovery', 'and it goes first');
select is(pg_temp.work('public.job_should_yield($job, $token)'), 'false', 'a person''s run never gives way');
select pg_temp.complete();
select is(pg_temp.claim(), 'saved_search', 'then the scheduled one');
select is(pg_temp.begin_search(), 'active', 'scheduled runs use the search steps');
select ok(exists (select 1 from public.integration_events where job_id = pg_temp.run_id() and message = 'Scheduled search started' and meta ->> 'kind' = 'saved_search'), 'and say what they are');
select is(pg_temp.work('public.job_should_yield($job, $token)'), 'false', 'nothing waiting: carry on');
select is(pg_temp.commit_page(1, 2, 'NEW1'), '1', 'a page of a scheduled run is saved');
select pg_temp.as(3);
select public.enqueue_discovery(pg_temp.id('c1'), '{"keyWord":"urgent"}');
select pg_temp.as_admin();
select is(pg_temp.work('public.job_should_yield($job, $token)'), 'true', 'a person is waiting: give way');
select pg_temp.work('public.release_job($job, $token, 0)');
select is(pg_temp.claim(), 'discovery', 'the person''s run is next');
select pg_temp.complete();
select is(pg_temp.claim(), 'saved_search', 'and the scheduled run is picked up again');
select is(pg_temp.work('select done_pages from public.discovery_begin($job, $token)'), '{1}', 'where it stopped');
select pg_temp.commit_page(2, 2);
select pg_temp.complete();
select is((pg_temp.j(pg_temp.run_id())).status, 'succeeded', 'finished');
select is((select first_seen_job from public.catalog_products where supplier_product_id = 'NEW1'), pg_temp.run_id(), 'new products are tied to the run that found them');

-- ── CJ outage: wait and try again ──
select pg_temp.clear_jobs();
select pg_temp.fresh_day();
update public.saved_searches set next_run_at = now() + interval '1 day';
select pg_temp.scheduled_run('s1', 'supplier_unavailable');
select ok((pg_temp.c()).refresh_wait_until = now() + interval '30 minutes', 'the account waits 30 minutes');
select is((pg_temp.s('s1')).next_run_at, now() + interval '30 minutes', 'and the search is due right after the wait, not in two days');
select is((pg_temp.s('s1')).failures::int, 0, 'an outage is not counted against the search');
select ok(exists (select 1 from public.integration_events where kind = 'refresh_waiting' and message = 'Scheduled searches are waiting for CJ'), 'recorded');
update public.connections set refresh_wait_until = now() - interval '1 second' where id = pg_temp.id('c1');
select pg_temp.scheduled_run('s1', 'supplier_unavailable');
select ok((pg_temp.c()).refresh_wait_until = now() + interval '60 minutes', 'the wait doubles');
update public.connections set refresh_wait_until = now() - interval '1 second' where id = pg_temp.id('c1');
select pg_temp.scheduled_run('s1', 'ok');
select ok((pg_temp.c()).refresh_wait_until is null and (pg_temp.c()).refresh_wait_count = 0, 'a run that works ends the waiting');

-- ── five other failures in a row turn the schedule off ──
select pg_temp.scheduled_run('s1', 'supplier_rejected') from generate_series(1, 4);
select is((pg_temp.s('s1')).failures::int, 4, 'four counted');
select is((pg_temp.s('s1')).every_hours::int, 48, 'still scheduled');
select pg_temp.scheduled_run('s1', 'budget_exceeded');
select is((pg_temp.s('s1')).failures::int, 4, 'running out of points is not a failure of the search');
select pg_temp.scheduled_run('s1', 'ok');
select is((pg_temp.s('s1')).failures::int, 0, 'one success starts over');
select pg_temp.scheduled_run('s1', 'supplier_rejected') from generate_series(1, 5);
select ok((pg_temp.s('s1')).every_hours is null and (pg_temp.s('s1')).next_run_at is null, 'the fifth turns the schedule off');
select is((pg_temp.s('s1')).paused_reason, 'supplier_rejected', 'and says why');
select is(pg_temp.events('saved_search_paused'), 1, 'once');
select is((pg_temp.s('s2')).every_hours::int, 24, 'other searches keep their schedule');
select pg_temp.as(2);
select public.saved_search_set_schedule(pg_temp.id('s1'), 24::smallint);
select pg_temp.as_admin();
select ok((pg_temp.s('s1')).paused_reason is null and (pg_temp.s('s1')).every_hours = 24, 'choosing a schedule starts again');

-- ── run now ──
select pg_temp.clear_jobs();
update public.saved_searches set next_run_at = now() + interval '1 day' where every_hours is not null;
select pg_temp.as(4);
select throws_ok($$ select public.saved_search_run(pg_temp.id('s1')) $$, '42501', null, 'a viewer cannot run');
select pg_temp.as(5);
select throws_ok($$ select public.saved_search_run(pg_temp.id('s1')) $$, '42501', null, 'nor an outsider');
select pg_temp.as(3);
insert into ids select 'now', public.saved_search_run(pg_temp.id('s1'));
select throws_ok($$ select public.saved_search_run(pg_temp.id('s2')) $$, '55000', 'sync_busy', 'one at a time, and it says so');
select pg_temp.as_admin();
select ok((pg_temp.j(pg_temp.id('now'))).kind = 'discovery' and (pg_temp.j(pg_temp.id('now'))).trigger = 'user' and (pg_temp.j(pg_temp.id('now'))).priority = 100
          and (pg_temp.j(pg_temp.id('now'))).search_id = pg_temp.id('s1'), 'a member''s run is an ordinary search linked to the saved one');
select is((pg_temp.s('s1')).next_run_at, now() + interval '1 day', 'and does not move the schedule');
select pg_temp.clear_jobs();
select pg_temp.set_used(29990);
select pg_temp.as(3);
select throws_ok($$ select public.saved_search_run(pg_temp.id('s1')) $$, '53400', 'budget_exceeded', 'no points, no run');
select pg_temp.as_admin();
select pg_temp.fresh_day();
update public.connections set status = 'suspended' where id = pg_temp.id('c1');
select pg_temp.as(3);
select throws_ok($$ select public.saved_search_run(pg_temp.id('s1')) $$, '55000', 'connection_not_active', 'not without an active connection');
select pg_temp.as_admin();
update public.connections set status = 'active' where id = pg_temp.id('c1');

-- ── what a failed run never reached is listed ──
select pg_temp.clear_jobs();
select is(pg_temp.open_count(), 0, 'nothing has failed');
update public.saved_searches set params = params || '{"maxPages":3}' where id = pg_temp.id('s1');
select pg_temp.due('s1');
select pg_temp.enqueue_due();
select pg_temp.claim();
select pg_temp.commit_page(1, 3);
select pg_temp.fail('budget_exceeded');
select is((select array_agg(item_key || ' ' || status || ' ' || coalesce(last_error_code, '-') order by item_key) from public.sync_job_items where job_id = pg_temp.run_id()),
          array['page:1 succeeded -', 'page:2 failed budget_exceeded', 'page:3 failed budget_exceeded'], 'the pages never reached are recorded');
select is(pg_temp.open_count(), 2, 'both on the list');

-- an alert-driven update that failed as a whole
insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, params, title)
values (pg_temp.id('w1'), pg_temp.id('c1'), 'webhook_refresh', 'system', '{"pids":["NEW1","P2","bad pid"]}', 'CJ reported changes: 2 products');
select is(pg_temp.claim(), 'webhook_refresh', 'claimed');
select pg_temp.fail('supplier_unavailable');
select is((select count(*)::int from public.sync_job_items where job_id = pg_temp.run_id()), 2, 'its products are recorded (unreadable ids are skipped)');
select is(pg_temp.open_count(), 4, 'and listed');
select is((select * from pg_temp.open_items() limit 1), 'products:cj pid:NEW1 supplier_unavailable', 'products form one group');
select pg_temp.as(3);
select is((select label from public.failed_items(pg_temp.id('w1')) where item_key = 'pid:NEW1'), 'Found NEW1', 'named by the product title');
select is((select group_label from public.failed_items(pg_temp.id('w1')) where item_key = 'page:2'), 'Saved search: Lamps', 'pages are named by their search');
select is((select total::int from public.failed_items(pg_temp.id('w1'), 1)), 4, 'a short list still says how many there are');
select pg_temp.as(4);
select is((select count(*)::int from public.failed_items(pg_temp.id('w1'))), 4, 'a viewer can see the list');
select pg_temp.as(5);
select throws_ok($$ select * from public.failed_items(pg_temp.id('w1')) $$, '42501', null, 'an outsider cannot');
select pg_temp.as_admin();

-- cancelled work and removed connections record nothing
insert into public.sync_jobs (workspace_id, connection_id, kind, params) values (pg_temp.id('w1'), pg_temp.id('c1'), 'hydrate', '{"pids":["P9"]}');
select pg_temp.claim();
select pg_temp.fail('cancelled');
select is((select count(*)::int from public.sync_job_items where job_id = pg_temp.run_id()), 0, 'a superseded run is not a failure');
-- the engine died for good: the same recording happens when the lease is reaped
insert into public.sync_jobs (workspace_id, connection_id, kind, params, attempts, max_attempts) values (pg_temp.id('w1'), pg_temp.id('c1'), 'hydrate', '{"pids":["P3"]}', 4, 5);
select pg_temp.claim();
update public.sync_jobs set lease_expires_at = now() - interval '1 minute' where id = pg_temp.run_id();
select pg_temp.as_node();
select public.reap_expired_leases();
select pg_temp.as_admin();
select is((select last_error_code from public.sync_job_items where job_id = pg_temp.run_id() and item_key = 'pid:P3'), 'lease_expired', 'recorded by the reaper too');
select is(pg_temp.open_count(), 5, 'five open');

-- ── retry ──
select pg_temp.as(4);
select throws_ok($$ select public.request_retry_items(pg_temp.id('w1'), array[1]::bigint[]) $$, '42501', null, 'a viewer cannot retry');
select throws_ok($$ select public.dismiss_failed_items(pg_temp.id('w1'), array[1]::bigint[]) $$, '42501', null, 'or dismiss');
select pg_temp.as(5);
select throws_ok($$ select public.request_retry_items(pg_temp.id('w1'), array[1]::bigint[]) $$, '42501', null, 'nor an outsider');
select pg_temp.as(3);
select throws_ok($$ select public.request_retry_items(pg_temp.id('w1'), '{}'::bigint[]) $$, '22023', null, 'something must be chosen');
select throws_ok($$ select public.request_retry_items(pg_temp.id('w1'), array[999999999]::bigint[]) $$, '55000', 'nothing_to_retry', 'unknown ids retry nothing');
select pg_temp.as_admin();
select pg_temp.item_ids('p%');
select pg_temp.as(3);
select throws_ok($$ select public.request_retry_items(pg_temp.id('w1'), (select a from pick)) $$, '22023', 'mixed_selection', 'products and pages are retried separately');
select pg_temp.as_admin();
select pg_temp.item_ids('pid:%');
select pg_temp.as(3);
insert into ids select 'retry1', public.request_retry_items(pg_temp.id('w1'), (select a from pick));
select pg_temp.as_admin();
select ok((pg_temp.j(pg_temp.id('retry1'))).kind = 'hydrate' and (pg_temp.j(pg_temp.id('retry1'))).trigger = 'user' and (pg_temp.j(pg_temp.id('retry1'))).priority = 100, 'a person''s product run');
select is((pg_temp.j(pg_temp.id('retry1'))).params -> 'pids', '["NEW1","P2","P3"]'::jsonb, 'with the chosen products');
select is(pg_temp.open_count(), 2, 'they leave the list while being fetched');
select pg_temp.as(3);
select public.cancel_sync_job(pg_temp.id('retry1'));
select pg_temp.as_admin();
select is(pg_temp.open_count(), 5, 'a retry that is stopped before reaching them puts them back');

-- a product that has succeeded since leaves the list
insert into public.sync_jobs (workspace_id, connection_id, kind, status) values (pg_temp.id('w1'), pg_temp.id('c1'), 'hydrate', 'succeeded');
insert into public.sync_job_items (job_id, workspace_id, connection_id, item_key, status)
select id, workspace_id, connection_id, 'pid:P2', 'succeeded' from public.sync_jobs where kind = 'hydrate' and status = 'succeeded';
select is(pg_temp.open_count(), 4, 'succeeded later: gone');
update public.catalog_products set hydrated_at = now() + interval '1 minute' where supplier_product_id = 'NEW1';
select is(pg_temp.open_count(), 3, 'details loaded since by any other route: gone');

-- dismiss
select pg_temp.item_ids('pid:P3');
select pg_temp.as(3);
select is(public.dismiss_failed_items(pg_temp.id('w1'), (select a from pick)), 1, 'dismissed');
select pg_temp.as(3);
select is(public.dismiss_failed_items(pg_temp.id('w1'), array[999999999]::bigint[]), 0, 'unknown ids dismiss nothing');
select pg_temp.as_admin();
select is(pg_temp.open_count(), 2, 'and off the list');
insert into public.sync_jobs (workspace_id, connection_id, kind, params) values (pg_temp.id('w1'), pg_temp.id('c1'), 'refresh', '{"pids":["P3"]}');
select pg_temp.claim();
select pg_temp.fail('supplier_unavailable');
select is(pg_temp.open_count(), 3, 'a new failure of a dismissed product comes back');
update public.connections set refresh_wait_until = null, refresh_wait_count = 0 where id = pg_temp.id('c1');

-- the same page of ANOTHER search succeeding does not clear this one
select pg_temp.as(3);
insert into ids select 'other', public.enqueue_discovery(pg_temp.id('c1'), '{"keyWord":"other","maxPages":3}');
select pg_temp.as_admin();
select pg_temp.claim();
select pg_temp.commit_page(1, 3); select pg_temp.commit_page(2, 3); select pg_temp.commit_page(3, 3);
select pg_temp.complete();
select is(pg_temp.open_count(), 3, 'a different search says nothing about these pages');

-- retry the pages of one search
select pg_temp.item_ids('page:%');
select pg_temp.as(3);
insert into ids select 'retry2', public.request_retry_items(pg_temp.id('w1'), (select a from pick));
select pg_temp.as_admin();
select ok((pg_temp.j(pg_temp.id('retry2'))).kind = 'discovery' and (pg_temp.j(pg_temp.id('retry2'))).search_id = pg_temp.id('s1'), 'a search run for the saved search');
select is((pg_temp.j(pg_temp.id('retry2'))).params -> 'pages', '[2,3]'::jsonb, 'only the failed pages');
select is((pg_temp.j(pg_temp.id('retry2'))).params - 'pages', (pg_temp.s('s1')).params, 'with the same search settings');
select is(pg_temp.open_count(), 1, 'off the list while queued');
select pg_temp.claim();
select pg_temp.commit_page(2, 2);
select pg_temp.fail('budget_exceeded');
select is((select count(*)::int from pg_temp.open_items() as x where x like 'search:% page:%'), 1, 'the page that worked is gone, the other is back');
select pg_temp.as_admin();

-- a later complete run of the search covers pages CJ no longer has
select pg_temp.due('s1');
select pg_temp.enqueue_due();
select pg_temp.claim();
select pg_temp.commit_page(1, 1);
select pg_temp.complete();
select is((select count(*)::int from pg_temp.open_items() as x where x like 'search:%'), 0, 'the search reached its end: nothing left to retry');
select pg_temp.as_admin();

-- a run's own "retry failed" works for scheduled runs too
select pg_temp.clear_jobs();
select pg_temp.fresh_day();
update public.saved_searches set next_run_at = now() + interval '1 day' where every_hours is not null;
insert into ids select 'broke', pg_temp.scheduled_run('s1', 'budget_exceeded');
select pg_temp.as(3);
insert into ids select 'retry3', public.request_retry_failed(pg_temp.id('broke'));
select pg_temp.as_admin();
select ok((pg_temp.j(pg_temp.id('retry3'))).kind = 'discovery' and (pg_temp.j(pg_temp.id('retry3'))).search_id = pg_temp.id('s1'), 'retried as a person''s search');
select is((pg_temp.j(pg_temp.id('retry3'))).params -> 'pages', '[1,2,3]'::jsonb, 'all three unreached pages');
select pg_temp.as(3);
select is(public.cancel_sync_job(pg_temp.id('retry3')), 'cancelled', 'stoppable');

-- ── running, partly failed and stopped scheduled runs ──
select pg_temp.as_admin();
select pg_temp.clear_jobs();
select pg_temp.fresh_day();
update public.saved_searches set next_run_at = now() + interval '1 day' where every_hours is not null;
update public.connections set refresh_wait_until = null, refresh_wait_count = 0 where id = pg_temp.id('c1');
select pg_temp.due('s1');
select pg_temp.enqueue_due();
select pg_temp.claim();
select pg_temp.due('s2');
select is(pg_temp.enqueue_due(), 0, 'nothing is queued beside a running scheduled search');
select pg_temp.work('public.discovery_fail_page($job, $token, 1, ''supplier_rejected'', ''boom'', 0)');
select pg_temp.complete();
select is((pg_temp.j(pg_temp.run_id())).status, 'partially_failed', 'a scheduled run with a failed page says so');
select is(pg_temp.enqueue_due(), 1, 'the next one follows');
insert into ids select 'waiting', id from public.sync_jobs where workspace_id = pg_temp.id('w1') and kind = 'saved_search' and status = 'queued';
select pg_temp.as(3);
select is(public.cancel_sync_job(pg_temp.id('waiting')), 'cancelled', 'a member can stop a scheduled run');
select pg_temp.as_admin();

-- only scheduled searches give way
select pg_temp.clear_jobs();
insert into public.sync_jobs (workspace_id, connection_id, kind, priority, params) values (pg_temp.id('w1'), pg_temp.id('c1'), 'refresh', 200, '{"pids":["P3"]}');
select pg_temp.claim();
select pg_temp.as(3);
select public.enqueue_discovery(pg_temp.id('c1'), '{"keyWord":"someone"}');
select pg_temp.as_admin();
select is(pg_temp.work('public.job_should_yield($job, $token)'), 'false', 'an automatic update does not give way this way');

-- pages of two searches cannot be retried as one; what is retried is marked
select pg_temp.clear_jobs();
update public.saved_searches set next_run_at = now() + interval '1 day' where every_hours is not null;
select pg_temp.scheduled_run('s1', 'budget_exceeded');
update public.saved_searches set next_run_at = now() + interval '1 day' where every_hours is not null;
select pg_temp.scheduled_run('s2', 'budget_exceeded');
select pg_temp.item_ids('page:%');
select pg_temp.as(3);
select throws_ok($$ select public.request_retry_items(pg_temp.id('w1'), (select a from pick)) $$, '22023', 'mixed_selection', 'pages of two searches are retried separately');
select pg_temp.as_admin();
delete from pick;
insert into pick select array_agg(i.id) from public.sync_job_items i join public.sync_jobs j on j.id = i.job_id
                  where j.search_id = pg_temp.id('s2') and i.status = 'failed';
select pg_temp.as(3);
select public.request_retry_items(pg_temp.id('w1'), (select a from pick));
select pg_temp.as_admin();
select is((select count(*)::int from public.sync_job_items i where i.id = any((select a from pick)::bigint[]) and i.status = 'retried'), 5,
          'retried entries are marked, so the old run no longer offers them');
select pg_temp.clear_jobs();

-- ── deleting ──
select pg_temp.as_admin();
insert into public.sync_jobs (workspace_id, connection_id, kind, status, search_id)
values (pg_temp.id('w1'), pg_temp.id('c1'), 'saved_search', 'succeeded', pg_temp.id('s1'));
update public.saved_searches set next_run_at = now() + interval '1 day' where every_hours is not null;
select pg_temp.due('s1');
select pg_temp.enqueue_due();
select pg_temp.as(3);
select throws_ok($$ select public.saved_search_delete(pg_temp.id('s1')) $$, '42501', null, 'a member cannot delete');
select pg_temp.as(5);
select throws_ok($$ select public.saved_search_delete(pg_temp.id('s1')) $$, '42501', null, 'nor an outsider');
select pg_temp.as(2);
select public.saved_search_delete(pg_temp.id('s1'));
select pg_temp.as_admin();
select is((select count(*)::int from public.saved_searches where id = pg_temp.id('s1')), 0, 'deleted');
select is((select count(*)::int from public.sync_jobs where workspace_id = pg_temp.id('w1') and kind = 'saved_search' and status = 'queued'), 0, 'its waiting run is cancelled');
select is((select count(*)::int from public.sync_jobs where workspace_id = pg_temp.id('w1') and kind = 'saved_search' and status = 'succeeded' and search_id is null), 1, 'past runs stay');

-- ── disconnecting turns every schedule off ──
select ok((pg_temp.s('s2')).every_hours is not null, 's2 is scheduled');
select pg_temp.as(1);
select public.connection_request_disconnect(pg_temp.id('c1'));
select pg_temp.as_admin();
select ok((pg_temp.s('s2')).every_hours is null and (pg_temp.s('s2')).next_run_at is null, 'off after disconnecting');
select is((pg_temp.s('s2')).name, 'Chairs', 'the saved search itself stays');
select is(pg_temp.enqueue_due(), 0, 'and nothing is queued');

select pg_temp.as(1);
delete from public.workspaces where id = pg_temp.id('w1');
select pg_temp.as_admin();
select is((select count(*)::int from public.saved_searches), 0, 'deleting the workspace removes its saved searches');

select * from finish();
rollback;
