-- Phase 3 / S5b: tracked products, scheduled refresh, CJ change alerts (inbox, hints, sync) and their cleanup.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- fixtures below are all CJ rows; the column has no default outside this rolled-back test
alter table public.catalog_products alter column provider set default 'cj';
alter table public.catalog_variants alter column provider set default 'cj';
alter table public.webhook_hints alter column provider set default 'cj';


insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-w@example.com','',now(),now(),now()),
 ('b2000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-000000000000','authenticated','authenticated','bob-w@example.com','',now(),now(),now()),
 ('c3000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-000000000000','authenticated','authenticated','carol-w@example.com','',now(),now(),now()),
 ('d4000000-0000-0000-0000-0000000000d4','00000000-0000-0000-0000-000000000000','authenticated','authenticated','dave-w@example.com','',now(),now(),now());

create role cj_worker_w1 nologin in role sync_worker;
create role cj_worker_w2 nologin in role sync_worker;
grant cj_worker_w1 to current_user with set true;
grant cj_worker_w2 to current_user with set true;
grant usage on schema extensions to cj_worker_w1, cj_worker_w2;
alter role cj_worker_w1 set search_path = public, extensions;
alter role cj_worker_w2 set search_path = public, extensions;
-- other nodes (a developer's, say) must not take part
update public.worker_nodes set status = 'offline';
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('w-node-1', 'cj_worker_w1', 10), ('w-node-2', 'cj_worker_w2', 10);

create or replace function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_anon() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); execute 'set local role anon'; end $$;
create or replace function pg_temp.as_node(r text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); execute 'set local role ' || quote_ident(r); end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $$;

create temp table ids (k text primary key, v uuid);
create temp table txt (k text primary key, v text);
create temp table tok (k text primary key, job uuid, token uuid);
grant all on ids, txt, tok to public;
create or replace function pg_temp.id(k text) returns uuid language sql as $$ select v from ids where k = $1 $$;
create or replace function pg_temp.t(k text) returns text language sql as $$ select v from txt where k = $1 $$;
create or replace function pg_temp.job(k text) returns uuid language sql as $$ select job from tok where k = $1 $$;
create or replace function pg_temp.tk(k text) returns uuid language sql as $$ select token from tok where k = $1 $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_anon(), pg_temp.as_node(text), pg_temp.as_admin(), pg_temp.id(text), pg_temp.t(text), pg_temp.job(text), pg_temp.tk(text) to public;
-- claim the next job on node 1 and remember it under k
create or replace function pg_temp.claim(p_key text) returns text language plpgsql as $$
declare r record;
begin
  perform pg_temp.as_node('cj_worker_w1');
  select * into r from public.claim_sync_job('w-test', 60);
  if r.job_id is null then perform pg_temp.as_admin(); return null; end if;
  insert into tok values (p_key, r.job_id, r.claim_token) on conflict (k) do update set job = excluded.job, token = excluded.token;
  perform pg_temp.as_admin();
  return r.job_kind;
end $$;
create or replace function pg_temp.state(c uuid) returns text language sql as $$ select webhook_state from public.connections where id = c $$;

grant execute on function pg_temp.claim(text), pg_temp.state(uuid) to public;

-- alice owns W1, bob is a member, dave a viewer; carol owns W2
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'w1', public.create_workspace('w-one');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'w2', public.create_workspace('w-two');
select pg_temp.as_admin();
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('w1'), 'b2000000-0000-0000-0000-0000000000b2', 'member'),
  (pg_temp.id('w1'), 'd4000000-0000-0000-0000-0000000000d4', 'viewer');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'c1', public.connection_connect(pg_temp.id('w1'), 'cj', 'My CJ', 1::smallint, 'CJUser1@api@TRACKKEYAAAAAAAAAAAA1111');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'c2', public.connection_connect(pg_temp.id('w2'), 'cj', 'Other CJ', 1::smallint, 'CJUser2@api@TRACKKEYBBBBBBBBBBBB2222');
select pg_temp.as_admin();
update public.sync_jobs set status = 'cancelled', finished_at = now() where status = 'queued';
update public.connections set status = 'active', points_total = 50000, connected_at = now() where id in (pg_temp.id('c1'), pg_temp.id('c2'));
update public.connection_private set worker_node_id = (select id from public.worker_nodes where label = 'w-node-1') where connection_id = pg_temp.id('c1');
update public.connection_private set worker_node_id = (select id from public.worker_nodes where label = 'w-node-2') where connection_id = pg_temp.id('c2');
update public.worker_nodes set assigned_accounts = 1 where label in ('w-node-1','w-node-2');
select pg_temp.as_node('cj_worker_w1');
select public.connection_store_derived(pg_temp.id('c1'), 'webhook_key', 'open-id-w1');
select pg_temp.as_admin();
insert into txt select 'pt1', webhook_path_token from public.connection_private where connection_id = pg_temp.id('c1');
insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash)
select pg_temp.id('w1'), pg_temp.id('c1'), 'P' || g, 'Product ' || g, repeat('a', 64) from generate_series(1, 230) g;
insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash) values (pg_temp.id('w2'), pg_temp.id('c2'), 'Q1', 'Other', repeat('b', 64));
insert into public.catalog_variants (workspace_id, supplier_product_id, supplier_variant_id) values (pg_temp.id('w1'), 'P2', 'V2a'), (pg_temp.id('w1'), 'P4', 'V4a');

-- ── grants ──
select is((select array_agg(p.proname::text order by 1) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'EXECUTE')), array['inbox_insert_webhook'],
          'inbox_insert_webhook is the only security definer function anon can execute');
select ok(not has_function_privilege('authenticated', 'public.inbox_insert_webhook(uuid,text,text,text)', 'EXECUTE'), 'signed-in users have no reason to call the inbox');
select ok(not has_table_privilege('authenticated', 'public.webhook_inbox', 'SELECT,INSERT,UPDATE,DELETE'), 'authenticated has nothing on webhook_inbox');
select ok(not has_table_privilege('authenticated', 'public.webhook_hints', 'SELECT,INSERT,UPDATE,DELETE'), 'authenticated has nothing on webhook_hints');
select ok(not has_table_privilege('anon', 'public.webhook_inbox', 'SELECT,INSERT,UPDATE,DELETE'), 'anon has nothing on webhook_inbox');
select ok(not has_table_privilege('anon', 'public.catalog_tracked', 'SELECT'), 'anon cannot read tracked products');
select ok(not has_table_privilege('authenticated', 'public.catalog_tracked', 'INSERT,UPDATE,DELETE'), 'tracked products change only through the function');
select ok(not has_table_privilege('sync_worker', 'public.webhook_inbox', 'SELECT,INSERT,UPDATE,DELETE'), 'workers have no table grant on the inbox');
select ok(not has_function_privilege('authenticated', f, 'EXECUTE') and not has_function_privilege('anon', f, 'EXECUTE') and has_function_privilege('sync_worker', f, 'EXECUTE'), 'worker only: ' || f)
  from unnest(array['public.webhook_sync_begin(uuid,uuid)','public.webhook_sync_registered(uuid,uuid)','public.webhook_sync_subscribed(uuid,uuid,text[],text[])',
    'public.webhook_sync_unsubscribed(uuid,uuid,text[])','public.webhook_sync_disabled(uuid,uuid)','public.webhook_inbox_pending(integer)',
    'public.webhook_inbox_resolve(bigint,boolean,text[],text[])','public.enqueue_due_refreshes()','public.enqueue_due_webhook_refreshes(integer)',
    'public.enqueue_due_webhook_syncs()']) f;

-- ── tracking ──
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$ select public.catalog_track_set(pg_temp.id('w1'), 'cj', array['P1'], true) $$, '42501', null, 'viewer cannot track');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$ select public.catalog_track_set(pg_temp.id('w1'), 'cj', array['P1'], true) $$, '42501', null, 'outsider cannot track');
select throws_ok($$ select public.catalog_track_set(pg_temp.id('w2'), 'cj', array['P1'], true) $$, '22023', null, 'cannot track another workspace''s product');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select is(public.catalog_track_set(pg_temp.id('w1'), 'cj', array['P1','P2','P3','P1'], true), 3, 'member tracks; duplicates count once');
select throws_ok($$ select public.catalog_track_set(pg_temp.id('w1'), 'cj', array['NOPE'], true) $$, '22023', null, 'unknown product refused');
select throws_ok($$ select public.catalog_track_set(pg_temp.id('w1'), 'cj', array['a b'], true) $$, '22023', null, 'malformed id refused');
select throws_ok($$ select public.catalog_track_set(pg_temp.id('w1'), 'cj', '{}'::text[], true) $$, '22023', null, 'empty list refused');
select throws_ok($$ select public.catalog_track_set(pg_temp.id('w1'), 'cj', (select array_agg('P' || g) from generate_series(1,101) g), true) $$, '22023', null, 'more than 100 in one call refused');
select is(public.catalog_track_set(pg_temp.id('w1'), 'cj', (select array_agg('P' || g) from generate_series(1,100) g), true), 100, '100 tracked');
select is(public.catalog_track_set(pg_temp.id('w1'), 'cj', (select array_agg('P' || g) from generate_series(101,199) g), true), 199, '199 tracked');
select throws_ok($$ select public.catalog_track_set(pg_temp.id('w1'), 'cj', array['P200','P201'], true) $$, '54000', 'tracking_full', 'the cap of 200 holds');
select is(public.catalog_track_set(pg_temp.id('w1'), 'cj', array['P200','P1'], true), 200, 'already tracked products do not count twice against the cap');
select is(public.catalog_track_set(pg_temp.id('w1'), 'cj', (select array_agg('P' || g) from generate_series(4,100) g), false), 103, 'untrack');
select is(public.catalog_track_set(pg_temp.id('w1'), 'cj', (select array_agg('P' || g) from generate_series(101,200) g), false), 3, 'untracked back to P1..P3');
select is((select count(*)::int from public.catalog_tracked), 3, 'never-subscribed rows are deleted on untrack');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select is((select count(*)::int from public.catalog_tracked), 0, 'RLS: another workspace sees no tracked products');

-- ── scheduled refresh ──
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select throws_ok($$ select public.connection_set_refresh(pg_temp.id('c1'), 24::smallint) $$, '42501', null, 'a member cannot change the schedule');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$ select public.connection_set_refresh(pg_temp.id('c1'), 1::smallint) $$, '22023', null, 'only the offered intervals');
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_refreshes(), 0, 'nothing is refreshed until an admin turns it on');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select lives_ok($$ select public.connection_set_refresh(pg_temp.id('c1'), 24::smallint) $$, 'admin turns scheduled refresh on');
select pg_temp.as_admin();
update public.catalog_products set hydrated_at = now() - interval '1 hour' where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P3';
select pg_temp.as_node('cj_worker_w2');
select is(public.enqueue_due_refreshes(), 0, 'another node does not schedule this connection');
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_refreshes(), 1, 'one refresh run queued');
select is(public.enqueue_due_refreshes(), 0, 'and not a second one while it waits');
select pg_temp.as_admin();
select results_eq($$ select kind, trigger, priority::int, params -> 'pids', pages_planned::int from public.sync_jobs where kind = 'refresh' and status = 'queued' $$,
  $$ values ('refresh', 'schedule', 150, '["P1","P2"]'::jsonb, 2) $$, 'only stale tracked products are in the run');
select is(pg_temp.claim('r1'), 'refresh', 'claimed');
select pg_temp.as_node('cj_worker_w1');
select is((select conn_status from public.hydrate_begin(pg_temp.job('r1'), pg_temp.tk('r1'))), 'active', 'hydrate functions accept a refresh run');
select is((select outcome from public.hydrate_commit_product(pg_temp.job('r1'), pg_temp.tk('r1'), 'P1', 10, '{"variants":[]}'::jsonb)), 'hydrated', 'product committed by a refresh run');
select is(public.hydrate_fail_item(pg_temp.job('r1'), pg_temp.tk('r1'), 'P2', 'not_found', 'gone', 0, true), 'dead', 'a refresh item can be dead-lettered');
select is(public.complete_job(pg_temp.job('r1'), pg_temp.tk('r1')), true, 'complete');
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.job('r1')), 'partially_failed', 'refresh with a dead product is partially_failed');
select is((select availability from public.catalog_products where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P2'), 'unavailable', 'gone product marked unavailable');
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_refreshes(), 0, 'attempted / unavailable / fresh products are not picked again');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
insert into ids select 'retry', public.request_retry_failed(pg_temp.job('r1'));
select pg_temp.as_admin();
select is((select kind from public.sync_jobs where id = pg_temp.id('retry')), 'hydrate', 'failed products of a refresh are retried as an ordinary hydrate run');
update public.sync_jobs set status = 'cancelled', finished_at = now() where id = pg_temp.id('retry');

-- budget trims the batch; no budget queues nothing
update public.catalog_tracked set refresh_attempted_at = null where workspace_id = pg_temp.id('w1');
update public.catalog_products set hydrated_at = null, availability = 'active' where workspace_id = pg_temp.id('w1');
update public.connections set points_total = 25, max_daily_points_pct = 80 where id = pg_temp.id('c1');   -- limit 20 points = 2 products
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_refreshes(), 1, 'queued within budget');
select pg_temp.as_admin();
select is((select pages_planned::int from public.sync_jobs where kind = 'refresh' and status = 'queued'), 2, 'batch trimmed to what the budget can pay for');
select is((select count(*)::int from public.catalog_tracked where workspace_id = pg_temp.id('w1') and refresh_attempted_at is not null), 2, 'only the queued ones are marked attempted');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select public.connection_set_refresh(pg_temp.id('c1'), null);
select pg_temp.as_admin();
select is((select count(*)::int from public.sync_jobs where kind = 'refresh' and status = 'queued'), 0, 'turning refresh off cancels the queued run');
update public.connections set points_total = 10, max_daily_points_pct = 80, refresh_every_hours = 24 where id = pg_temp.id('c1');
update public.catalog_tracked set refresh_attempted_at = null where workspace_id = pg_temp.id('w1');
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_refreshes(), 0, 'no budget, no run');

-- circuit breaker
select pg_temp.as_admin();
update public.connections set points_total = 50000, max_daily_points_pct = 60 where id = pg_temp.id('c1');
insert into public.sync_jobs (workspace_id, connection_id, kind, params) select pg_temp.id('w1'), pg_temp.id('c1'), 'refresh', '{"pids":["P1"]}'::jsonb;
create or replace function pg_temp.finish(p_status text, p_code text) returns void language plpgsql as $$
declare j uuid;
begin
  insert into public.sync_jobs (workspace_id, connection_id, kind, status, params) values (pg_temp.id('w1'), pg_temp.id('c1'), 'refresh', 'cancelled', '{}') returning id into j;
  update public.sync_jobs set status = p_status, error_code = p_code, finished_at = now() where id = j;
end $$;
delete from public.sync_jobs where kind = 'refresh' and status = 'queued';
-- a failure that still counts (CJ outages stopped counting in S7a: see p10_resilience)
select pg_temp.finish('failed', 'supplier_rejected') from generate_series(1, 4);
select pg_temp.finish('failed', 'budget_exceeded') from generate_series(1, 3);
select is((select refresh_failures::int from public.connections where id = pg_temp.id('c1')), 4, 'budget stops do not count as failures');
select pg_temp.finish('succeeded', null);
select is((select refresh_failures::int from public.connections where id = pg_temp.id('c1')), 0, 'a success resets the count');
select pg_temp.finish('failed', 'supplier_rejected') from generate_series(1, 5);
select results_eq($$ select refresh_every_hours::int, refresh_paused_reason from public.connections where id = pg_temp.id('c1') $$,
  $$ values (null::int, 'supplier_rejected') $$, 'five failures in a row turn automatic updates off, with the reason');
select is((select count(*)::int from public.integration_events where connection_id = pg_temp.id('c1') and kind = 'refresh_paused'), 1, 'and say so once');

-- ── alerts: enable ──
update public.sync_jobs set status = 'cancelled', finished_at = now() where status = 'queued';
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_webhook_syncs(), 0, 'alerts are off by default: nothing to sync');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select throws_ok($$ select public.connection_set_webhooks(pg_temp.id('c1'), true) $$, '42501', null, 'a member cannot turn alerts on');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$ select public.connection_set_webhooks(pg_temp.id('c2'), true) $$, '55000', 'no_secret', 'cannot turn alerts on before the key was verified');
select pg_temp.as_anon();
select throws_ok($$ select public.connection_set_webhooks(pg_temp.id('c1'), true) $$, '42501', null, 'anon cannot turn alerts on');
select lives_ok($$ select public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"n":"off"}') $$, 'a webhook while alerts are off is accepted silently');
select pg_temp.as_admin();
select is((select count(*)::int from public.webhook_inbox), 0, '...and not stored');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select is(public.connection_set_webhooks(pg_temp.id('c1'), true), 'pending', 'admin turns alerts on');
select is(public.connection_set_webhooks(pg_temp.id('c1'), true), 'pending', 'idempotent');

select is(pg_temp.claim('s1'), 'webhook_sync', 'the sync is claimed');
select pg_temp.as_node('cj_worker_w1');
select results_eq($$ select conn_status, webhook_state, path_token = pg_temp.t('pt1'), to_subscribe, to_unsubscribe from public.webhook_sync_begin(pg_temp.job('s1'), pg_temp.tk('s1')) $$,
  $$ values ('active', 'pending', true, array['P1','P2','P3'], '{}'::text[]) $$, 'begin returns state, path token and the diff');
select pg_temp.as_node('cj_worker_w2');
select throws_ok($$ select * from public.webhook_sync_begin(pg_temp.job('s1'), pg_temp.tk('s1')) $$, 'LEASE', null, 'another node cannot use this job');
select pg_temp.as_node('cj_worker_w1');
select throws_ok($$ select * from public.webhook_sync_begin(pg_temp.job('s1'), gen_random_uuid()) $$, 'LEASE', null, 'wrong lease token refused');
select throws_ok($$ select public.webhook_sync_registered(pg_temp.job('s1'), gen_random_uuid()) $$, 'LEASE', null, 'registered: wrong lease token refused');
select throws_ok($$ select public.webhook_sync_subscribed(pg_temp.job('s1'), gen_random_uuid(), array['P1'], array['P1']) $$, 'LEASE', null, 'subscribed: wrong lease token refused');
select throws_ok($$ select public.webhook_sync_unsubscribed(pg_temp.job('s1'), gen_random_uuid(), array['P1']) $$, 'LEASE', null, 'unsubscribed: wrong lease token refused');
select throws_ok($$ select public.webhook_sync_disabled(pg_temp.job('s1'), gen_random_uuid()) $$, 'LEASE', null, 'disabled: wrong lease token refused');
select is(public.webhook_sync_registered(pg_temp.job('s1'), pg_temp.tk('s1')), 'on', 'pending -> on');
select lives_ok($$ select public.webhook_sync_subscribed(pg_temp.job('s1'), pg_temp.tk('s1'), array['P1','P2','P3'], array['P1','P2']) $$, 'record the subscribe result');
select results_eq($$ select to_subscribe, to_unsubscribe from public.webhook_sync_begin(pg_temp.job('s1'), pg_temp.tk('s1')) $$,
  $$ values ('{}'::text[], '{}'::text[]) $$, 'a refused product is not retried at once');
select pg_temp.as_admin();
update public.catalog_tracked set subscribe_attempted_at = now() - interval '23 hours' where supplier_product_id = 'P3';
select pg_temp.as_node('cj_worker_w1');
select is((select to_subscribe from public.webhook_sync_begin(pg_temp.job('s1'), pg_temp.tk('s1'))), '{}'::text[], 'nor 23 hours later');
select public.complete_job(pg_temp.job('s1'), pg_temp.tk('s1'));
select is(public.enqueue_due_webhook_syncs(), 0, 'nothing left to do (a 23-hour-old refusal is not work)');
select pg_temp.as_admin();
select is((select array_agg(supplier_product_id order by supplier_product_id) from public.catalog_tracked where subscribed), array['P1','P2'], 'only the accepted ones are subscribed');
update public.catalog_tracked set subscribe_attempted_at = now() - interval '25 hours' where supplier_product_id = 'P3';
update public.catalog_tracked set subscribed_at = now() - interval '26 days' where supplier_product_id = 'P1';
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_webhook_syncs(), 1, 'a day-old refusal and an ageing subscription make work');
select pg_temp.as_admin();
select is(pg_temp.claim('s2'), 'webhook_sync', 'claimed');
select pg_temp.as_node('cj_worker_w1');
select is((select to_subscribe from public.webhook_sync_begin(pg_temp.job('s2'), pg_temp.tk('s2'))), array['P1','P3'], 'renewal after 25 days + retry after 24 h');
select public.webhook_sync_subscribed(pg_temp.job('s2'), pg_temp.tk('s2'), array['P1','P3'], array['P1','P3']);
select public.complete_job(pg_temp.job('s2'), pg_temp.tk('s2'));

-- ── the anonymous inbox ──
select pg_temp.as_anon();
select lives_ok($$ select public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"n":1}') $$, 'accepted');
select public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"n":1}');
select public.inbox_insert_webhook(pg_temp.id('c1'), repeat('0', 36), repeat('A', 43) || '=', '{"n":"badtoken"}');
select public.inbox_insert_webhook(pg_temp.id('c2'), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"n":"otherconn"}');
select public.inbox_insert_webhook(gen_random_uuid(), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"n":"noconn"}');
select public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), 'short', '{"n":"badsign"}');
select public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), repeat('A', 43) || '=', repeat('x', 65537));
select lives_ok($$ select public.inbox_insert_webhook(null, null, null, null) $$, 'nulls are ignored, never an error');
select pg_temp.as_admin();
select is((select array_agg(body order by id) from public.webhook_inbox), array['{"n":1}'], 'only the one well-formed, correctly addressed message is stored, once');
select pg_temp.as_anon();
select count(public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"flood":' || g || '}')) from generate_series(1, 200) g;
select pg_temp.as_admin();
select is((select count(*)::int from public.webhook_inbox where connection_id = pg_temp.id('c1')), 120, 'at most 120 messages a minute per connection');
delete from public.webhook_inbox;
insert into public.webhook_inbox (workspace_id, connection_id, sign, body, body_sha256, received_at)
select pg_temp.id('w1'), pg_temp.id('c1'), 's', 'b', 'h' || g, now() - interval '5 minutes' from generate_series(1, 500) g;
select pg_temp.as_anon();
select public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"n":"over"}');
select pg_temp.as_admin();
select is((select count(*)::int from public.webhook_inbox), 500, 'at most 500 unprocessed messages per connection');
delete from public.webhook_inbox;

-- ── the worker side of the inbox ──
select pg_temp.as_anon();
select public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"m":1}');
select public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"m":2}');
select pg_temp.as_admin();
insert into ids select 'unused', gen_random_uuid();
create temp table inbox_ids as select id, body from public.webhook_inbox order by id;
grant select on inbox_ids to public;
select pg_temp.as_node('cj_worker_w2');
select is((select count(*)::int from public.webhook_inbox_pending(100)), 0, 'another node sees nothing');
select is(public.webhook_inbox_resolve((select id from inbox_ids where body = '{"m":1}'), true, array['P1'], '{}'), 0, 'another node cannot resolve');
select pg_temp.as_node('cj_worker_w1');
select is((select array_agg(raw_body order by inbox_id) from public.webhook_inbox_pending(100)), array['{"m":1}','{"m":2}'], 'the owning node reads the raw messages');
select is((select array_agg(distinct provider) from public.webhook_inbox_pending(100)), array['cj'], 'each message names the supplier it came from');
select is(public.webhook_inbox_resolve((select id from inbox_ids where body = '{"m":1}'), true, array['P1','P230','Q1','NOPE'], array['V2a','V4a']), 2,
          'only TRACKED products of this workspace become hints (P1 by id, P2 by variant)');
select is(public.webhook_inbox_resolve((select id from inbox_ids where body = '{"m":1}'), true, array['P3'], '{}'), 0, 'a message is resolved once');
select is(public.webhook_inbox_resolve((select id from inbox_ids where body = '{"m":2}'), false, array['P3'], '{}'), 0, 'a rejected message produces nothing');
select pg_temp.as_admin();
select is((select array_agg(supplier_product_id order by supplier_product_id) from public.webhook_hints), array['P1','P2'], 'hints');
select results_eq($$ select status, body from public.webhook_inbox order by id $$, $$ values ('done', null::text), ('rejected', null::text) $$, 'bodies are cleared once processed');
select is((select visibility from public.integration_events where connection_id = pg_temp.id('c1') and kind = 'webhook_rejected'), 'admin', 'a rejection is visible to admins');

-- ── hints -> refresh ──
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_webhook_refreshes(600), 0, 'waits for the quiet window');
select pg_temp.as_admin();
update public.webhook_hints set first_seen_at = now() - interval '11 minutes' where supplier_product_id = 'P1';
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_webhook_refreshes(600), 1, 'one run once the oldest hint is old enough');
select pg_temp.as_admin();
select results_eq($$ select priority::int, params -> 'pids' from public.sync_jobs where kind = 'webhook_refresh' and status = 'queued' $$,
  $$ values (120, '["P1","P2"]'::jsonb) $$, 'it takes all collected products');
select is((select count(*)::int from public.webhook_hints), 0, 'hints consumed');
-- 30 % cap: limit 30000, cap 9000
update public.sync_jobs set status = 'succeeded', points_used = 8990, finished_at = now() where kind = 'webhook_refresh';
insert into public.webhook_hints (workspace_id, connection_id, supplier_product_id, first_seen_at) select pg_temp.id('w1'), pg_temp.id('c1'), p, now() - interval '1 hour' from unnest(array['P1','P2','P3']) p;
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_webhook_refreshes(600), 1, 'room for one more product');
select pg_temp.as_admin();
select is((select pages_planned::int from public.sync_jobs where kind = 'webhook_refresh' and status = 'queued'), 1, 'trimmed to the 30 % cap');
update public.sync_jobs set status = 'succeeded', points_used = 10, finished_at = now() where kind = 'webhook_refresh' and status = 'queued';
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_webhook_refreshes(600), 0, 'cap reached: webhooks cannot spend more today');
select pg_temp.as_admin();
select is((select count(*)::int from public.webhook_hints), 2, 'the rest wait');
update public.webhook_hints set first_seen_at = now() - interval '25 hours';
select pg_temp.as_node('cj_worker_w1');
select public.enqueue_due_webhook_refreshes(600);
select pg_temp.as_admin();
select is((select count(*)::int from public.webhook_hints), 0, 'stale hints are dropped after a day');

-- ── untrack while subscribed, then disable ──
update public.sync_jobs set status = 'cancelled', finished_at = now() where status = 'queued';
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select is(public.catalog_track_set(pg_temp.id('w1'), 'cj', array['P3'], false), 2, 'untrack a subscribed product');
select is((select active from public.catalog_tracked where supplier_product_id = 'P3'), false, 'kept until unsubscribed');
select pg_temp.as_anon();
select public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"m":"untracked"}');
select pg_temp.as_admin();
create temp table late_msg as select id from public.webhook_inbox where body = '{"m":"untracked"}';
grant select on late_msg to public;
select pg_temp.as_node('cj_worker_w1');
select is(public.webhook_inbox_resolve((select id from late_msg), true, array['P3'], '{}'), 0, 'an alert for a product that is no longer tracked leaves no hint');
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_webhook_syncs(), 1, 'which makes work');
select pg_temp.as_admin();
select is(pg_temp.claim('s3'), 'webhook_sync', 'claimed');
select pg_temp.as_node('cj_worker_w1');
select is((select to_unsubscribe from public.webhook_sync_begin(pg_temp.job('s3'), pg_temp.tk('s3'))), array['P3'], 'unsubscribe it');
select public.webhook_sync_unsubscribed(pg_temp.job('s3'), pg_temp.tk('s3'), array['P3']);
select public.complete_job(pg_temp.job('s3'), pg_temp.tk('s3'));
select pg_temp.as_admin();
select is((select count(*)::int from public.catalog_tracked where supplier_product_id = 'P3'), 0, 'gone after unsubscribing');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select is(public.connection_set_webhooks(pg_temp.id('c1'), false), 'disabling', 'disable asks the worker to undo it at CJ');
select pg_temp.as_anon();
select public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"n":"disabling"}');
select pg_temp.as_admin();
select is((select count(*)::int from public.webhook_inbox where body = '{"n":"disabling"}'), 0, 'no messages are accepted while disabling');
select is(pg_temp.claim('s4'), 'webhook_sync', 'claimed');
select pg_temp.as_node('cj_worker_w1');
select results_eq($$ select webhook_state, to_subscribe, to_unsubscribe from public.webhook_sync_begin(pg_temp.job('s4'), pg_temp.tk('s4')) $$,
  $$ values ('disabling', '{}'::text[], array['P1','P2']) $$, 'everything subscribed is to be unsubscribed');
select is(public.webhook_sync_registered(pg_temp.job('s4'), pg_temp.tk('s4')), 'disabling', 'a late registration never overrides a disable');
select public.webhook_sync_unsubscribed(pg_temp.job('s4'), pg_temp.tk('s4'), array['P1','P2']);
select public.webhook_sync_disabled(pg_temp.job('s4'), pg_temp.tk('s4'));
select public.complete_job(pg_temp.job('s4'), pg_temp.tk('s4'));
select pg_temp.as_admin();
select is(pg_temp.state(pg_temp.id('c1')), 'off', 'off');
select results_eq($$ select count(*)::int, count(*) filter (where subscribed)::int from public.catalog_tracked where workspace_id = pg_temp.id('w1') $$,
  $$ values (2, 0) $$, 'products stay tracked; nothing is marked subscribed');

-- ── disable before anything was registered ──
update public.sync_jobs set created_at = now() - interval '1 minute' where kind = 'webhook_sync';
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select public.connection_set_webhooks(pg_temp.id('c1'), true);
select is(public.connection_set_webhooks(pg_temp.id('c1'), false), 'off', 'pending and never picked up: simply off, nothing sent to CJ');
select pg_temp.as_admin();
select is((select count(*)::int from public.sync_jobs where kind = 'webhook_sync' and status = 'queued'), 0, 'the queued sync is cancelled');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$ select public.connection_set_webhooks(pg_temp.id('c1'), true) $$, '54000', 'too_soon', 'flood guard on enable');

-- ── a registration that fails for good leaves alerts off ──
select pg_temp.as_admin();
update public.sync_jobs set created_at = now() - interval '1 minute' where kind = 'webhook_sync';
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select public.connection_set_webhooks(pg_temp.id('c1'), true);
select is(pg_temp.claim('s5'), 'webhook_sync', 'claimed');
select pg_temp.as_node('cj_worker_w1');
select is(public.fail_job(pg_temp.job('s5'), pg_temp.tk('s5'), 'webhook_url_missing', 'No public address is configured.', false), 'failed', 'terminal failure');
select pg_temp.as_admin();
select is(pg_temp.state(pg_temp.id('c1')), 'off', 'pending -> off');
update public.connections set webhook_state = 'on' where id = pg_temp.id('c1');
update public.catalog_tracked set subscribed = false, subscribe_attempted_at = null where workspace_id = pg_temp.id('w1');
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_webhook_syncs(), 0, 'after a failure the next attempt waits 15 minutes');
select pg_temp.as_admin();
update public.sync_jobs set finished_at = now() - interval '16 minutes' where kind = 'webhook_sync' and status = 'failed';
select pg_temp.as_node('cj_worker_w1');
select is(public.enqueue_due_webhook_syncs(), 1, 'then it is tried again');

-- ── losing the key turns alerts off ──
select pg_temp.as_admin();
update public.catalog_tracked set subscribed = true, subscribed_at = now() where workspace_id = pg_temp.id('w1');
select pg_temp.as_anon();
select public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"n":"before-rotate"}');
select pg_temp.as_node('cj_worker_w1');
select lives_ok($$ select public.connection_store_derived(pg_temp.id('c1'), 'webhook_key', 'open-id-w1') $$, 're-storing the same kind (token issue) is an update');
select pg_temp.as_admin();
select is(pg_temp.state(pg_temp.id('c1')), 'on', '...and does not turn alerts off');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select public.connection_store_secret(pg_temp.id('c1'), 'CJUser1@api@TRACKKEYCCCCCCCCCCCC3333');
select pg_temp.as_admin();
select is(pg_temp.state(pg_temp.id('c1')), 'off', 'replacing the key turns alerts off');
select is((select count(*)::int from public.catalog_tracked where workspace_id = pg_temp.id('w1') and subscribed), 0, 'subscriptions forgotten');
select is((select count(*)::int from public.webhook_inbox where connection_id = pg_temp.id('c1')), 0, 'inbox emptied');
select is((select count(*)::int from public.integration_events where connection_id = pg_temp.id('c1') and kind = 'webhook_disabled' and meta ->> 'reason' = 'key_changed'), 1, 'and it is recorded');

-- ── disconnect clears schedule, alerts, inbox; tracked products stay ──
update public.sync_jobs set status = 'cancelled', finished_at = now() where status = 'queued';
update public.connections set status = 'active', refresh_every_hours = 12 where id = pg_temp.id('c1');
select pg_temp.as_node('cj_worker_w1');
select public.connection_store_derived(pg_temp.id('c1'), 'webhook_key', 'open-id-w1');
select pg_temp.as_admin();
update public.connections set webhook_state = 'on' where id = pg_temp.id('c1');
insert into public.webhook_hints (workspace_id, connection_id, supplier_product_id) values (pg_temp.id('w1'), pg_temp.id('c1'), 'P1');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select public.connection_request_disconnect(pg_temp.id('c1'));
select pg_temp.as_admin();
select results_eq($$ select status, webhook_state, refresh_every_hours::int from public.connections where id = pg_temp.id('c1') $$,
  $$ values ('disconnected', 'off', null::int) $$, 'disconnect turns schedule and alerts off');
select is((select count(*)::int from public.webhook_hints where connection_id = pg_temp.id('c1')), 0, 'hints removed');
select is((select count(*)::int from public.catalog_tracked where workspace_id = pg_temp.id('w1')), 2, 'the tracked list is the user''s data and stays');
select pg_temp.as_anon();
select public.inbox_insert_webhook(pg_temp.id('c1'), pg_temp.t('pt1'), repeat('A', 43) || '=', '{"n":"after"}');
select pg_temp.as_admin();
select is((select count(*)::int from public.webhook_inbox where connection_id = pg_temp.id('c1')), 0, 'a disconnected connection accepts nothing');

-- ── deleting a workspace leaves nothing behind ──
select lives_ok($$ delete from public.workspaces where id = pg_temp.id('w1') $$, 'workspace deletion with alerts data succeeds');
select is((select count(*)::int from public.catalog_tracked where workspace_id = pg_temp.id('w1')), 0, 'tracked rows gone');

select * from finish();
rollback;
