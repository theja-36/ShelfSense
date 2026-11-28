-- Phase 3 / S4: discovery jobs, summary-only catalog, minimal CJ-points budget.
begin;
create extension if not exists pgtap with schema extensions;
select plan(112);

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-d@example.com','',now(),now(),now()),
 ('b2000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-000000000000','authenticated','authenticated','bob-d@example.com','',now(),now(),now()),
 ('c3000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-000000000000','authenticated','authenticated','carol-d@example.com','',now(),now(),now()),
 ('d4000000-0000-0000-0000-0000000000d4','00000000-0000-0000-0000-000000000000','authenticated','authenticated','dave-d@example.com','',now(),now(),now());

create role cj_worker_d1 nologin in role sync_worker;
create role cj_worker_d2 nologin in role sync_worker;
grant cj_worker_d1 to current_user with set true;
grant cj_worker_d2 to current_user with set true;
grant usage on schema extensions to cj_worker_d1, cj_worker_d2;
alter role cj_worker_d1 set search_path = public, extensions;
alter role cj_worker_d2 set search_path = public, extensions;
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('d-node-1', 'cj_worker_d1', 10), ('d-node-2', 'cj_worker_d2', 10);

create or replace function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_anon() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); execute 'set local role anon'; end $$;
create or replace function pg_temp.as_node(r text) returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); execute 'set local role ' || quote_ident(r); end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $$;

create temp table ids (k text primary key, v uuid);
create temp table tok (k text primary key, job uuid, token uuid);
grant all on ids, tok to public;
create or replace function pg_temp.id(k text) returns uuid language sql as $$ select v from ids where k = $1 $$;
create or replace function pg_temp.job(k text) returns uuid language sql as $$ select job from tok where k = $1 $$;
create or replace function pg_temp.tk(k text) returns uuid language sql as $$ select token from tok where k = $1 $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_anon(), pg_temp.as_node(text), pg_temp.as_admin(), pg_temp.id(text), pg_temp.job(text), pg_temp.tk(text) to public;

-- alice owns W1, bob is a member, dave a viewer; carol owns W2
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'w1', public.create_workspace('d-one');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'w2', public.create_workspace('d-two');
select pg_temp.as_admin();
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('w1'), 'b2000000-0000-0000-0000-0000000000b2', 'member'),
  (pg_temp.id('w1'), 'd4000000-0000-0000-0000-0000000000d4', 'viewer');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'c1', public.connection_connect(pg_temp.id('w1'), 'cj', 'My CJ', 1::smallint, 'CJUser1@api@DISCOVERYKEYAAAAAAAA1111');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'c2', public.connection_connect(pg_temp.id('w2'), 'cj', 'Other CJ', 1::smallint, 'CJUser2@api@DISCOVERYKEYBBBBBBBB2222');
-- make both connections "active" and owned by node 1 (what S2's validate job does), and drop their validate jobs
select pg_temp.as_admin();
update public.sync_jobs set status = 'cancelled', finished_at = now() where kind = 'validate' and workspace_id in (pg_temp.id('w1'), pg_temp.id('w2'));
insert into ids select 'v1', id from public.sync_jobs where connection_id = pg_temp.id('c1') and kind = 'validate';
update public.connections set status = 'active', points_total = 50000, points_remaining = 49000, points_used_today = 1000, connected_at = now() where id in (pg_temp.id('c1'), pg_temp.id('c2'));
update public.connection_private set worker_node_id = (select id from public.worker_nodes where label = 'd-node-1') where connection_id in (pg_temp.id('c1'), pg_temp.id('c2'));
update public.worker_nodes set assigned_accounts = 2 where label = 'd-node-1';

-- ── enqueue: roles ──
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'j1', public.enqueue_discovery(pg_temp.id('c1'), '{"keyWord":"  phone case  ","maxPages":3,"bogus":"drop me"}'::jsonb);
select pg_temp.as_admin();
select is((select kind || ',' || status || ',' || trigger from public.sync_jobs where id = pg_temp.id('j1')), 'discovery,queued,user', 'enqueue: an admin starts a queued user discovery job');
select is((select params from public.sync_jobs where id = pg_temp.id('j1')), '{"keyWord":"phone case","orderBy":0,"maxPages":3,"pageSize":100}'::jsonb, 'enqueue: params are normalised (trimmed, defaults filled, unknown keys dropped)');
select is((select title || ',' || pages_planned from public.sync_jobs where id = pg_temp.id('j1')), 'Search: phone case,3', 'enqueue: title and planned pages are set');
select is((select count(*)::int from public.integration_events where connection_id = pg_temp.id('c1') and kind = 'sync_requested'), 1, 'enqueue: audit event written');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select is(public.enqueue_discovery(pg_temp.id('c1'), '{"keyWord":"another"}'::jsonb), pg_temp.id('j1'), 'enqueue: a member while a run is queued gets the SAME run back (a double click is one run)');
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{}'::jsonb)$$, '42501', null, 'enqueue: a viewer is refused');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{}'::jsonb)$$, '42501', null, 'enqueue: an admin of ANOTHER workspace is refused');
select throws_ok($$select public.enqueue_discovery('00000000-0000-4000-8000-000000000000'::uuid, '{}'::jsonb)$$, '42501', null, 'enqueue: an unknown connection gets the same refusal as a forbidden one');
select pg_temp.as_anon();
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{}'::jsonb)$$, '42501', null, 'enqueue: anon cannot execute it');

-- ── enqueue: cost-defining params are clamped / refused in SQL ──
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{"maxPages":6}'::jsonb)$$, '22023', 'invalid params', 'params: maxPages above 5 is refused (cost cap)');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{"maxPages":0}'::jsonb)$$, '22023', 'invalid params', 'params: maxPages 0 is refused');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{"maxPages":1.5}'::jsonb)$$, '22023', 'invalid params', 'params: fractional maxPages is refused');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{"pageSize":33}'::jsonb)$$, '22023', 'invalid params', 'params: pageSize must be 20, 50 or 100');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), jsonb_build_object('keyWord', repeat('x', 81)))$$, '22023', 'invalid params', 'params: keyWord longer than 80 is refused');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{"countryCode":"USA"}'::jsonb)$$, '22023', 'invalid params', 'params: malformed country code is refused');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{"minPrice":10,"maxPrice":5}'::jsonb)$$, '22023', 'invalid params', 'params: minPrice above maxPrice is refused');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{"categoryId":"a b; drop"}'::jsonb)$$, '22023', 'invalid params', 'params: malformed categoryId is refused');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '[]'::jsonb)$$, '22023', 'invalid params', 'params: a non-object is refused');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{"orderBy":9}'::jsonb)$$, '22023', 'invalid params', 'params: orderBy outside 0..4 is refused');

-- ── cancel ──
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$select public.cancel_sync_job(pg_temp.id('j1'))$$, '42501', null, 'cancel: a viewer is refused');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.cancel_sync_job(pg_temp.id('j1'))$$, '42501', null, 'cancel: another workspace is refused');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select throws_ok($$select public.cancel_sync_job(pg_temp.id('v1'))$$, '42501', null, 'cancel: only discovery runs can be cancelled this way (not validate jobs)');
select is(public.cancel_sync_job(pg_temp.id('j1')), 'cancelled', 'cancel: a member cancels a queued run');
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.id('j1')), 'cancelled', 'cancel: the queued run is cancelled');

-- ── connection must be active; budget must have room ──
update public.connections set status = 'error' where id = pg_temp.id('c1');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{}'::jsonb)$$, '55000', 'connection_not_active', 'enqueue: refused while the connection is not active');
select pg_temp.as_admin();
update public.connections set status = 'active' where id = pg_temp.id('c1');
insert into public.budget_usage (workspace_id, pool, period_key, used, reserved, limit_snapshot) values (pg_temp.id('w1'), 'cj', public._budget_period_key(), 29980, 0, 30000);
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{}'::jsonb)$$, '53400', 'budget_exceeded', 'enqueue: refused when less than one page of budget is left');
select pg_temp.as_admin();
delete from public.budget_usage where workspace_id = pg_temp.id('w1');

-- ── worker flow: claim -> begin -> reserve -> settle -> commit ──
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'j2', public.enqueue_discovery(pg_temp.id('c1'), '{"keyWord":"watch","maxPages":2}'::jsonb);
select pg_temp.as_node('cj_worker_d1');
insert into tok select 'run', job_id, claim_token from public.claim_sync_job('d-worker', 60);
select is((select job from tok where k = 'run'), pg_temp.id('j2'), 'claim: node 1 claims the discovery job of its connection');
select pg_temp.as_node('cj_worker_d2');
select is((select count(*)::int from public.claim_sync_job('other-node', 60)), 0, 'claim: another node cannot claim a connection assigned elsewhere');
select throws_ok(format($$select * from public.discovery_begin(%L, %L)$$, pg_temp.job('run'), pg_temp.tk('run')), 'LEASE', null, 'fence: another node cannot use this job''s lease (begin)');
select throws_ok(format($$select * from public.reserve_budget(%L, %L, 50)$$, pg_temp.job('run'), pg_temp.tk('run')), 'LEASE', null, 'fence: another node cannot reserve budget with this lease');
select pg_temp.as_node('cj_worker_d1');
select throws_ok(format($$select * from public.discovery_begin(%L, gen_random_uuid())$$, pg_temp.job('run')), 'LEASE', null, 'fence: a wrong token cannot begin');
select is((select conn_status || ',' || done_pages::text || ',' || points_used from public.discovery_begin(pg_temp.job('run'), pg_temp.tk('run'))), 'active,{},0', 'begin: reports an active connection and no finished pages');

-- reserve / settle / release / expire keep used + reserved exact and the ledger in step
insert into tok select 'r1', (select reservation_id from public.reserve_budget(pg_temp.job('run'), pg_temp.tk('run'), 50, 'page:1')), null;
select pg_temp.as_admin();
select is((select used || ',' || reserved || ',' || limit_snapshot from public.budget_usage where workspace_id = pg_temp.id('w1')), '0,50,30000', 'reserve: 50 held; the limit is 60 % of the 50,000 points CJ reported');
select pg_temp.as_node('cj_worker_d1');
select is(public.settle_budget(pg_temp.job('run'), pg_temp.tk('run'), (select job from tok where k = 'r1'), 50), true, 'settle: a held reservation settles');
select is(public.settle_budget(pg_temp.job('run'), pg_temp.tk('run'), (select job from tok where k = 'r1'), 50), false, 'settle: settling twice is a no-op');
select pg_temp.as_admin();
select is((select used || ',' || reserved from public.budget_usage where workspace_id = pg_temp.id('w1')), '50,0', 'settle: used 50, nothing reserved');
select pg_temp.as_node('cj_worker_d1');
insert into tok select 'r2', (select reservation_id from public.reserve_budget(pg_temp.job('run'), pg_temp.tk('run'), 50, 'page:2')), null;
select is(public.release_reservation(pg_temp.job('run'), pg_temp.tk('run'), (select job from tok where k = 'r2')), true, 'release: a rejected call gives its hold back');
select pg_temp.as_admin();
select is((select used || ',' || reserved from public.budget_usage where workspace_id = pg_temp.id('w1')), '50,0', 'release: used unchanged, reserved back to 0');
select pg_temp.as_node('cj_worker_d1');
insert into tok select 'r3', (select reservation_id from public.reserve_budget(pg_temp.job('run'), pg_temp.tk('run'), 50, 'page:2')), null;
select is(public.settle_budget(pg_temp.job('run'), pg_temp.tk('run'), (select job from tok where k = 'r3'), 9999), true, 'settle: an "actual" above the hold is accepted but capped');
select pg_temp.as_admin();
select is((select used from public.budget_usage where workspace_id = pg_temp.id('w1')), 100, 'settle: spend is capped at the reserved amount (overage logged, not charged)');
select is((select count(*)::int from public.budget_ledger where kind = 'settle' and meta ? 'overage'), 1, 'settle: the overage is recorded in the ledger');
-- expiry: a vanished holder is counted as having spent it
select pg_temp.as_node('cj_worker_d1');
insert into tok select 'r4', (select reservation_id from public.reserve_budget(pg_temp.job('run'), pg_temp.tk('run'), 50, 'page:3')), null;
select pg_temp.as_admin();
update public.budget_reservations set expires_at = now() - interval '1 minute' where id = (select job from tok where k = 'r4');
select pg_temp.as_node('cj_worker_d1');
select is(public.expire_budget_reservations(), 1, 'expire: the stale hold is found');
select pg_temp.as_admin();
select is((select used || ',' || reserved from public.budget_usage where workspace_id = pg_temp.id('w1')), '150,0', 'expire: an expired hold counts as SPENT (conservative after a crash)');
select is((select sum(delta)::int from public.budget_ledger where workspace_id = pg_temp.id('w1')), (select used + reserved from public.budget_usage where workspace_id = pg_temp.id('w1')), 'ledger invariant: the ledger always sums to used + reserved');
-- the limit itself
update public.connections set points_total = 1000, max_daily_points_pct = 20 where id = pg_temp.id('c1');       -- limit 200, 150 used
select pg_temp.as_node('cj_worker_d1');
insert into tok select 'r5', (select reservation_id from public.reserve_budget(pg_temp.job('run'), pg_temp.tk('run'), 50, 'page:4')), null;
select is((select count(*)::int from public.reserve_budget(pg_temp.job('run'), pg_temp.tk('run'), 50, 'page:5') where reservation_id is null), 1, 'limit: the reservation that would exceed the limit is DENIED');
select pg_temp.as_admin();
select is((select used || ',' || reserved || ',' || limit_snapshot from public.budget_usage where workspace_id = pg_temp.id('w1')), '150,50,200', 'limit: a denial changes nothing');
select is((select count(*)::int from public.integration_events where connection_id = pg_temp.id('c1') and kind = 'budget_blocked'), 1, 'limit: a budget_blocked event is recorded');
select pg_temp.as_node('cj_worker_d1');
select public.release_reservation(pg_temp.job('run'), pg_temp.tk('run'), (select job from tok where k = 'r5'));
select throws_ok(format($$select * from public.reserve_budget(%L, %L, 0)$$, pg_temp.job('run'), pg_temp.tk('run')), '22023', null, 'reserve: amount 0 is refused');
select throws_ok(format($$select * from public.reserve_budget(%L, %L, 5000)$$, pg_temp.job('run'), pg_temp.tk('run')), '22023', null, 'reserve: an absurd amount is refused');
select pg_temp.as_admin();
update public.connections set points_total = 50000, max_daily_points_pct = 60 where id = pg_temp.id('c1');

-- ── commit a page (atomic: rows + item + progress) ──
select pg_temp.as_node('cj_worker_d1');
select is((select inserted || ',' || updated || ',' || unchanged || ',' || rejected from public.discovery_commit_page(pg_temp.job('run'), pg_temp.tk('run'), 1, 2, 50, $j$[
  {"pid":"P1","sku":"SKU1","title":"Phone case blue","image":"https://img.example.com/a.jpg","sellPriceMin":1.5,"sellPriceMax":2.5,"nowPrice":"2.10","deliveryCycle":"3-5","isVideo":true,"status":"3","supplier":"Acme"},
  {"pid":"P2","title":"Watch\tstrap\nblack","image":"http://insecure.example.com/b.jpg","deliveryCycle":"7"},
  {"pid":"P3","title":"Third product"},
  {"pid":"P4","title":""},
  {"pid":"bad pid!","title":"x"},
  {"pid":"P5","title":"Bad price","nowPrice":"abc"}
 ]$j$::jsonb)), '3,0,0,3', 'commit: 3 rows inserted; 3 invalid rows are rejected without sinking the page');
select pg_temp.as_admin();
select is((select count(*)::int from public.catalog_products where workspace_id = pg_temp.id('w1')), 3, 'commit: exactly the valid rows exist');
select is((select title from public.catalog_products where supplier_product_id = 'P2' and workspace_id = pg_temp.id('w1')), 'Watch strap black', 'commit: control characters in CJ text are replaced');
select is((select main_image is null from public.catalog_products where supplier_product_id = 'P2' and workspace_id = pg_temp.id('w1')), true, 'commit: a non-https image URL is dropped');
select is((select delivery_min || '-' || delivery_max from public.catalog_products where supplier_product_id = 'P1' and workspace_id = pg_temp.id('w1')), '3-5', 'commit: delivery cycle "3-5" is parsed');
select is((select delivery_min || '-' || delivery_max from public.catalog_products where supplier_product_id = 'P2' and workspace_id = pg_temp.id('w1')), '7-7', 'commit: delivery cycle "7" is parsed');
select is((select status || ',' || points_used || ',' || seen_count || ',' || new_count from public.sync_job_items where job_id = pg_temp.job('run') and item_key = 'page:1'), 'succeeded,50,3,3', 'commit: the page item is succeeded with counts');
select is((select points_used || ',' || pages_planned from public.sync_jobs where id = pg_temp.job('run')), '50,2', 'commit: job progress updated');
select pg_temp.as_node('cj_worker_d1');
select is((select inserted || ',' || updated || ',' || unchanged || ',' || rejected from public.discovery_commit_page(pg_temp.job('run'), pg_temp.tk('run'), 1, 2, 0, '[{"pid":"P1","sku":"SKU1","title":"Phone case blue","image":"https://img.example.com/a.jpg","sellPriceMin":1.5,"sellPriceMax":2.5,"nowPrice":"2.10","deliveryCycle":"3-5","isVideo":true,"status":"3","supplier":"Acme"},{"pid":"P3","title":"Third product"}]'::jsonb)), '0,0,2,0', 'idempotent: re-committing the same rows changes nothing (all unchanged)');
select is((select inserted || ',' || updated || ',' || unchanged from public.discovery_commit_page(pg_temp.job('run'), pg_temp.tk('run'), 1, 2, 0, '[{"pid":"P3","title":"Third product renamed"},{"pid":"P1","sku":"SKU1","title":"Phone case blue","image":"https://img.example.com/a.jpg","sellPriceMin":1.5,"sellPriceMax":2.5,"nowPrice":"2.10","deliveryCycle":"3-5","isVideo":true,"status":"3","supplier":"Acme"}]'::jsonb)), '0,1,1', 'idempotent: only a really changed row is rewritten');
select pg_temp.as_admin();
select is((select count(*)::int from public.sync_job_items where job_id = pg_temp.job('run')), 1, 'idempotent: still ONE item for page 1 (no duplicate rows)');
select is((select title from public.catalog_products where supplier_product_id = 'P3' and workspace_id = pg_temp.id('w1')), 'Third product renamed', 'idempotent: the changed row has the new value');
select pg_temp.as_node('cj_worker_d1');
select throws_ok(format($$select * from public.discovery_commit_page(%L, %L, 1, 2, 0, %L::jsonb)$$, pg_temp.job('run'), pg_temp.tk('run'), (select jsonb_agg(jsonb_build_object('pid', 'Q' || g, 'title', 't'))::text from generate_series(1, 101) g)), '22023', null, 'commit: more than 100 rows per batch is refused');
select throws_ok(format($$select * from public.discovery_commit_page(%L, %L, 1, 2, 0, '{"pid":"x"}'::jsonb)$$, pg_temp.job('run'), pg_temp.tk('run')), '22023', null, 'commit: rows must be an array');
select throws_ok(format($$select * from public.discovery_commit_page(%L, %L, 0, 2, 0, '[]'::jsonb)$$, pg_temp.job('run'), pg_temp.tk('run')), '22023', null, 'commit: page numbers are bounded');
select is((select count(*)::int from public.discovery_commit_page(pg_temp.job('run'), pg_temp.tk('run'), 2, 2, 50, jsonb_build_array(jsonb_build_object('pid', 'P1', 'title', 'Same pid, same workspace')))), 1, 'commit: page 2 may repeat a pid of page 1 (it is an upsert, never a duplicate)');
select pg_temp.as_admin();
select is((select count(*)::int from public.catalog_products where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1'), 1, 'catalog: one row per (workspace, product id)');

-- failed pages: attempts counted, dead after 3
select pg_temp.as_node('cj_worker_d1');
select is(public.discovery_fail_page(pg_temp.job('run'), pg_temp.tk('run'), 3, 'bad_shape', 'CJ returned an unexpected response.', 50), 'failed', 'fail_page: first failure leaves the page failed');
select is(public.discovery_fail_page(pg_temp.job('run'), pg_temp.tk('run'), 3, 'bad_shape', 'CJ returned an unexpected response.', 50), 'failed', 'fail_page: second failure');
select is(public.discovery_fail_page(pg_temp.job('run'), pg_temp.tk('run'), 3, 'bad_shape', 'CJ returned an unexpected response.', 50), 'dead', 'fail_page: third failure dead-letters the page');
select pg_temp.as_admin();
select is((select count(*)::int from public.integration_events where connection_id = pg_temp.id('c1') and kind = 'item_dead'), 1, 'fail_page: an item_dead event is recorded');
select pg_temp.as_node('cj_worker_d1');
select is((select done_pages::text from public.discovery_begin(pg_temp.job('run'), pg_temp.tk('run'))), '{1,2,3}', 'resume: begin reports succeeded AND dead pages as done');
select is(public.complete_job(pg_temp.job('run'), pg_temp.tk('run')), true, 'complete: the lease holder completes the run');
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.job('run')), 'partially_failed', 'complete: a run with a dead page ends partially_failed, not succeeded');

-- retry failed pages
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$select public.request_retry_failed(pg_temp.id('j2'))$$, '42501', null, 'retry: a viewer is refused');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
insert into ids select 'j3', public.request_retry_failed(pg_temp.id('j2'));
select pg_temp.as_admin();
select is((select params -> 'pages' from public.sync_jobs where id = pg_temp.id('j3')), '[3]'::jsonb, 'retry: a new run targets exactly the failed page');
select is((select status from public.sync_job_items where job_id = pg_temp.id('j2') and item_key = 'page:3'), 'retried', 'retry: the old item leaves the failed list');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select throws_ok($$select public.request_retry_failed(pg_temp.id('j2'))$$, '55000', 'sync_busy', 'retry: refused while another run is queued');
select pg_temp.as_admin();
update public.sync_jobs set status = 'cancelled', finished_at = now() where id = pg_temp.id('j3');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select throws_ok($$select public.request_retry_failed(pg_temp.id('j2'))$$, '55000', 'nothing_to_retry', 'retry: nothing to retry once the failed pages were re-queued');

-- ── after cancel: late writes refused, but real spend is still recorded ──
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'j4', public.enqueue_discovery(pg_temp.id('c1'), '{"keyWord":"cancel me"}'::jsonb);
select pg_temp.as_node('cj_worker_d1');
insert into tok select 'run4', job_id, claim_token from public.claim_sync_job('d-worker', 60);
insert into tok select 'r6', (select reservation_id from public.reserve_budget(pg_temp.job('run4'), pg_temp.tk('run4'), 50, 'page:1')), null;
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select is(public.cancel_sync_job(pg_temp.id('j4')), 'cancelling', 'cancel: a running run is flagged');
select pg_temp.as_node('cj_worker_d1');
select throws_ok(format($$select * from public.discovery_commit_page(%L, %L, 1, 2, 50, '[{"pid":"LATE","title":"late"}]'::jsonb)$$, pg_temp.job('run4'), pg_temp.tk('run4')), 'LEASE', null, 'cancel: a cancelled run can no longer write catalog rows');
select throws_ok(format($$select * from public.reserve_budget(%L, %L, 50)$$, pg_temp.job('run4'), pg_temp.tk('run4')), 'LEASE', null, 'cancel: ...nor reserve more budget');
select is(public.settle_budget(pg_temp.job('run4'), pg_temp.tk('run4'), (select job from tok where k = 'r6'), 50), true, 'cancel: ...but points already spent are still settled');
select is(public.complete_job(pg_temp.job('run4'), pg_temp.tk('run4')), true, 'cancel: the run closes');
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.job('run4')), 'cancelled', 'cancel: ends cancelled');
select is((select count(*)::int from public.catalog_products where supplier_product_id = 'LATE'), 0, 'cancel: no late row exists');

-- ── disconnect while discovering ──
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'j5', public.enqueue_discovery(pg_temp.id('c1'), '{}'::jsonb);
select pg_temp.as_node('cj_worker_d1');
insert into tok select 'run5', job_id, claim_token from public.claim_sync_job('d-worker', 60);
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select public.connection_request_disconnect(pg_temp.id('c1'));
select pg_temp.as_node('cj_worker_d1');
select throws_ok(format($$select * from public.discovery_commit_page(%L, %L, 1, 2, 0, '[{"pid":"AFTER","title":"after disconnect"}]'::jsonb)$$, pg_temp.job('run5'), pg_temp.tk('run5')), 'LEASE', null, 'disconnect: a running discovery cannot commit rows afterwards');
select throws_ok(format($$select * from public.reserve_budget(%L, %L, 50)$$, pg_temp.job('run5'), pg_temp.tk('run5')), 'LEASE', null, 'disconnect: ...nor reserve budget');
select pg_temp.as_admin();
select is((select count(*)::int from public.catalog_products where workspace_id = pg_temp.id('w1')), 3, 'disconnect: products already saved are NOT removed');
select is((select count(*)::int from public.catalog_products where supplier_product_id = 'AFTER'), 0, 'disconnect: no row from the late worker');

-- ── visibility (RLS) and grants ──
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select is((select count(*)::int from public.catalog_products), 3, 'RLS: a viewer can read their workspace catalog');
select is((select count(*)::int from public.sync_job_items), 3, 'RLS: a viewer can read the page items');
select cmp_ok((select count(*)::int from public.budget_usage), '>=', 1, 'RLS: a viewer can read budget usage');
select cmp_ok((select count(*)::int from public.budget_ledger), '>=', 1, 'RLS: a viewer can read the budget ledger');
select throws_ok($$select 1 from public.budget_reservations$$, '42501', null, 'RLS: reservations are not readable by clients at all');
select throws_ok($$insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash) values (pg_temp.id('w1'), pg_temp.id('c1'), 'X', 'x', repeat('a', 64))$$, '42501', null, 'grants: clients cannot write the catalog');
select throws_ok($$update public.budget_usage set limit_snapshot = 1000000$$, '42501', null, 'grants: clients cannot raise their own budget');
select throws_ok($$delete from public.budget_ledger$$, '42501', null, 'grants: clients cannot touch the ledger');
select throws_ok($$insert into public.sync_job_items (job_id, workspace_id, connection_id, item_key) values (pg_temp.job('run'), pg_temp.id('w1'), pg_temp.id('c1'), 'page:9')$$, '42501', null, 'grants: clients cannot write items');
select is((select count(*)::int from public.sync_jobs where kind = 'discovery'), 5, 'RLS: a viewer sees the runs of their workspace');
select is((select count(*)::int from public.budget_status(pg_temp.id('w1'), 'cj')), 1, 'budget_status: a viewer can read today''s budget');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select is((select count(*)::int from public.catalog_products), 0, 'RLS: another workspace sees none of it');
select is((select count(*)::int from public.budget_usage), 0, 'RLS: ...nor the budget');
select throws_ok($$select * from public.budget_status(pg_temp.id('w1'), 'cj')$$, '42501', null, 'budget_status: another workspace is refused');
select pg_temp.as_anon();
select throws_ok($$select 1 from public.catalog_products$$, '42501', null, 'grants: anon cannot read the catalog');
select pg_temp.as_admin();
select ok(not has_table_privilege('sync_worker', 'public.catalog_products', 'SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege('sync_worker', 'public.budget_usage', 'SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege('sync_worker', 'public.budget_ledger', 'SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege('sync_worker', 'public.budget_reservations', 'SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege('sync_worker', 'public.sync_job_items', 'SELECT,INSERT,UPDATE,DELETE'), 'grants: workers have NO table privileges on any S4 table (functions only)');
select ok(not has_function_privilege('authenticated', 'public.reserve_budget(uuid,uuid,int,text)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.settle_budget(uuid,uuid,uuid,int)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.release_reservation(uuid,uuid,uuid)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.expire_budget_reservations()', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.discovery_commit_page(uuid,uuid,int,int,int,jsonb)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.discovery_fail_page(uuid,uuid,int,text,text,int)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.discovery_begin(uuid,uuid)', 'EXECUTE'), 'grants: browsers cannot call any worker-side budget/discovery function');
select ok(has_function_privilege('authenticated', 'public.enqueue_discovery(uuid,jsonb,text)', 'EXECUTE')
      and has_function_privilege('authenticated', 'public.cancel_sync_job(uuid)', 'EXECUTE')
      and has_function_privilege('authenticated', 'public.request_retry_failed(uuid)', 'EXECUTE')
      and not has_function_privilege('anon', 'public.enqueue_discovery(uuid,jsonb,text)', 'EXECUTE')
      and not has_function_privilege('sync_worker', 'public.enqueue_discovery(uuid,jsonb,text)', 'EXECUTE')
      and not has_function_privilege('sync_worker', 'public.cancel_sync_job(uuid)', 'EXECUTE'), 'grants: only signed-in users may enqueue/cancel/retry; anon and workers may not');
select ok(not has_function_privilege('authenticated', 'public._discovery_params(jsonb)', 'EXECUTE') and not has_function_privilege('authenticated', 'public._budget_remaining(uuid,text,int,smallint)', 'EXECUTE'), 'grants: internal helpers are not callable by clients');

-- ── ledger is append-only; workspace deletion still cascades ──
select throws_ok($$update public.budget_ledger set delta = 0$$, '42501', 'budget_ledger is append-only', 'ledger: UPDATE is refused even for the table owner');
select throws_ok($$delete from public.budget_ledger$$, '42501', 'budget_ledger is append-only', 'ledger: DELETE is refused even for the table owner');
select lives_ok($$delete from public.workspaces where id = pg_temp.id('w1')$$, 'cascade: deleting the workspace still removes its catalog, items, usage and ledger');
select is((select count(*)::int from public.catalog_products where workspace_id = pg_temp.id('w1')) + (select count(*)::int from public.budget_ledger where workspace_id = pg_temp.id('w1'))
        + (select count(*)::int from public.budget_usage where workspace_id = pg_temp.id('w1')), 0, 'cascade: nothing of the workspace is left behind');

select * from finish();
rollback;
