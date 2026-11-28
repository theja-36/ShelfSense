-- Milestone 1: a made-up second supplier ("Testco") beside CJ, in the same workspace and with the SAME product ids.
-- Nothing may mix the two, and another workspace may see or change none of it. Testco exists only inside this
-- rolled-back test: it is never in a migration, so the product never shows it.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.providers (key, kind, name, secret_pattern, change_alerts, page_cost, product_cost, daily_points, reserve_floor)
values ('testco', 'supplier', 'Testco', '^tc-', false, 5, 2, 1000, 100);

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-s@example.com','',now(),now(),now()),
 ('c3000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-000000000000','authenticated','authenticated','carol-s@example.com','',now(),now(),now());

create role cj_worker_s1 nologin in role sync_worker;
grant cj_worker_s1 to current_user with set true;
grant usage on schema extensions to cj_worker_s1;
alter role cj_worker_s1 set search_path = public, extensions;
update public.worker_nodes set status = 'offline';
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('s-node-1', 'cj_worker_s1', 10);

create or replace function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.alice() returns void language sql as $$ select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1') $$;
create or replace function pg_temp.carol() returns void language sql as $$ select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3') $$;
create or replace function pg_temp.as_node() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); execute 'set local role cj_worker_s1'; end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $$;

create temp table ids (k text primary key, v uuid);
create temp table tok (k text primary key, job uuid, token uuid);
grant all on ids, tok to public;
create or replace function pg_temp.id(k text) returns uuid language sql as $$ select v from ids where k = $1 $$;
create or replace function pg_temp.job(k text) returns uuid language sql as $$ select job from tok where k = $1 $$;
create or replace function pg_temp.tk(k text) returns uuid language sql as $$ select token from tok where k = $1 $$;
-- claim everything waiting; each job is remembered as <prefix>:<provider>
create or replace function pg_temp.claim_all(p_prefix text) returns int language plpgsql as $$
declare r record; n int := 0;
begin
  perform pg_temp.as_node();
  loop
    select * into r from public.claim_sync_job('s-test', 60);
    exit when r.job_id is null;
    insert into tok values (p_prefix || ':' || (r.job_params ->> '_provider'), r.job_id, r.claim_token);
    n := n + 1;
  end loop;
  perform pg_temp.as_admin();
  return n;
end $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.alice(), pg_temp.carol(), pg_temp.as_node(), pg_temp.as_admin(), pg_temp.id(text), pg_temp.job(text), pg_temp.tk(text), pg_temp.claim_all(text) to public;

select pg_temp.alice();
insert into ids select 'w1', public.create_workspace('s-one');
select pg_temp.carol();
insert into ids select 'w2', public.create_workspace('s-two');

-- ── the registry ──
select pg_temp.alice();
select ok((select count(*) from public.providers where key in ('cj','anthropic','testco')) = 3, 'signed-in users can read which services exist');
select throws_ok($$ insert into public.providers (key, kind, name) values ('evil', 'ai', 'Evil') $$, '42501', null, 'but cannot add one');
select throws_ok($$ update public.providers set daily_points = 100000000 where key = 'cj' $$, '42501', null, 'or change one');
select pg_temp.as_admin();
select ok(not has_table_privilege('anon', 'public.providers', 'SELECT'), 'anon cannot read the registry');
select ok(not has_table_privilege('sync_worker', 'public.providers', 'SELECT,INSERT,UPDATE,DELETE'), 'the engine has no table grant on it');
select ok(not has_function_privilege('authenticated', f, 'EXECUTE') and not has_function_privilege('anon', f, 'EXECUTE'), 'helper is not callable by clients: ' || f)
  from unnest(array['public._provider_name(text)','public._is_supplier(text)','public._connection_provider(uuid)','public._page_cost(text)','public._product_cost(text)']) f;
select throws_ok($$ insert into public.providers (key, kind, name, page_cost, product_cost, daily_points, reserve_floor) values ('bad-key', 'supplier', 'x', 1, 1, 1, 0) $$,
                 '23514', null, 'a supplier key cannot contain "-" (app ids are <key>-<product>)');
select throws_ok($$ insert into public.providers (key, kind, name) values ('nocost', 'supplier', 'x') $$, '23514', null, 'a supplier must declare its costs');

-- ── connecting: each supplier has its own key rule and its own connection ──
select pg_temp.alice();
select throws_ok($$ select public.connection_connect(pg_temp.id('w1'), 'testco', 'T', 1::smallint, 'CJUser1@api@NOTATESTCOKEY0000000000') $$, '22023', 'wrong_key_type', 'another supplier''s key is refused');
insert into ids select 'cj', public.connection_connect(pg_temp.id('w1'), 'cj', 'CJ', 1::smallint, 'CJUser1@api@NEUTRALKEYAAAAAAAAA1111');
insert into ids select 'tc', public.connection_connect(pg_temp.id('w1'), 'testco', 'Testco', 1::smallint, 'tc-NEUTRALKEYBBBBBBBBBBBB2222');
select pg_temp.as_admin();
update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id in (pg_temp.id('cj'), pg_temp.id('tc'));
update public.connections set status = 'active', last_validated_at = now() where id in (pg_temp.id('cj'), pg_temp.id('tc'));
update public.connection_private set worker_node_id = (select id from public.worker_nodes where label = 's-node-1') where connection_id in (pg_temp.id('cj'), pg_temp.id('tc'));
update public.worker_nodes set assigned_accounts = 2 where label = 's-node-1';

-- ── catalog: the same product id from two suppliers is two products ──
select pg_temp.alice();
select lives_ok($$ select public.enqueue_discovery(pg_temp.id('cj'), '{}') $$, 'search CJ');
select lives_ok($$ select public.enqueue_discovery(pg_temp.id('tc'), '{}') $$, 'search Testco');
select pg_temp.as_admin();
select is((select title from public.sync_jobs where connection_id = pg_temp.id('tc') and kind = 'discovery'), 'Browse Testco listings', 'the job names the supplier it asks');
select is(pg_temp.claim_all('s'), 2, 'both jobs are claimed');
select pg_temp.as_node();
select lives_ok($$ select public.discovery_commit_page(pg_temp.job('s:cj'), pg_temp.tk('s:cj'), 1, 1, 0, '[{"pid":"P1","title":"CJ lamp"},{"pid":"ONLYCJ","title":"CJ only"}]') $$, 'CJ page saved');
select is((select inserted from public.discovery_commit_page(pg_temp.job('s:testco'), pg_temp.tk('s:testco'), 1, 1, 0, '[{"pid":"P1","title":"Testco lamp"}]')), 1,
          'Testco''s P1 is a new product, not an update of CJ''s');
select public.complete_job(pg_temp.job('s:cj'), pg_temp.tk('s:cj'));
select public.complete_job(pg_temp.job('s:testco'), pg_temp.tk('s:testco'));
select pg_temp.as_admin();
select is((select string_agg(provider || ':' || title, ',' order by provider) from public.catalog_products where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1'),
          'cj:CJ lamp,testco:Testco lamp', 'two rows, each from its own supplier');
select throws_ok($$ insert into public.catalog_products (workspace_id, connection_id, provider, supplier_product_id, title, raw_hash)
                    values (pg_temp.id('w1'), pg_temp.id('cj'), 'testco', 'Z', 'z', repeat('a', 64)) $$, '23503', null, 'a product cannot claim a supplier other than its connection''s');
select throws_ok($$ insert into public.catalog_selections (workspace_id, supplier_product_id) values (pg_temp.id('w1'), 'P1') $$, '23502', null, 'nothing assumes a supplier');

-- ── details and stock: not given means unknown, never zero ──
select pg_temp.alice();
select lives_ok($$ select public.enqueue_hydrate(pg_temp.id('cj'), array['P1']) $$, 'CJ details');
select lives_ok($$ select public.enqueue_hydrate(pg_temp.id('tc'), array['P1']) $$, 'Testco details');
select throws_ok($$ select public.enqueue_hydrate(pg_temp.id('tc'), array['ONLYCJ']) $$, '22023', null, 'Testco cannot be asked for a CJ product');
select is(pg_temp.claim_all('h'), 2, 'both claimed');
select pg_temp.as_node();
select public.hydrate_commit_product(pg_temp.job('h:cj'), pg_temp.tk('h:cj'), 'P1', 0, '{"variants":[{"vid":"V1","sellPrice":2,"inventories":[{"country":"US","total":3,"supplier":3}]}]}');
select public.hydrate_commit_product(pg_temp.job('h:testco'), pg_temp.tk('h:testco'), 'P1', 0, '{"variants":[{"vid":"V1","sellPrice":9}]}');
select public.complete_job(pg_temp.job('h:cj'), pg_temp.tk('h:cj'));
select public.complete_job(pg_temp.job('h:testco'), pg_temp.tk('h:testco'));
select pg_temp.as_admin();
select is((select string_agg(provider || ':' || sell_price || ':' || stock_source || ':' || (stock_checked_at is not null), ',' order by provider)
             from public.catalog_variants where workspace_id = pg_temp.id('w1') and supplier_variant_id = 'V1'),
          'cj:2.00:product_details:true,testco:9.00:not_provided:true', 'the same variant id coexists; stock says where it came from');
select is((select count(*)::int from public.catalog_inventory where workspace_id = pg_temp.id('w1') and provider = 'testco'), 0, 'no stock row is invented');

-- ── selection, tracking, pipeline ──
select pg_temp.alice();
select ok(public.catalog_selection_set(pg_temp.id('w1'), 'testco', 'P1', true), 'select Testco''s P1');
select is((select string_agg(provider, ',') from public.catalog_selections), 'testco', 'only that one is selected');
select throws_ok($$ select public.catalog_selection_set(pg_temp.id('w1'), 'testco', 'ONLYCJ', true) $$, '22023', null, 'a CJ id is not a Testco product');
select throws_ok($$ select public.pipeline_set(pg_temp.id('w1'), 'testco', array['ONLYCJ'], true) $$, '22023', null, 'nor in the pipeline');
select is(public.pipeline_set(pg_temp.id('w1'), 'cj', array['P1'], true), 1, 'CJ P1 into the pipeline');
select is(public.pipeline_set(pg_temp.id('w1'), 'testco', array['P1'], true), 2, 'Testco P1 beside it');
select is((select string_agg(provider || ':' || title || ':' || (variants -> 0 ->> 'stockSource') || ':' || (variants -> 0 -> 'stock')::text, ' | ' order by provider)
             from public.pipeline_products(pg_temp.id('w1'))),
          'cj:CJ lamp:product_details:{"US": 3} | testco:Testco lamp:not_provided:{}', 'each pipeline product keeps its own variants and stock');
select is(public.pipeline_set(pg_temp.id('w1'), 'testco', array['P1'], false), 1, 'removing Testco''s leaves CJ''s');
select is(public.catalog_track_set(pg_temp.id('w1'), 'cj', array['P1'], true), 1, 'track CJ P1');
select is(public.catalog_track_set(pg_temp.id('w1'), 'testco', array['P1'], true), 2, 'track Testco P1');
select throws_ok($$ select public.connection_set_webhooks(pg_temp.id('tc'), true) $$, '22023', null, 'a supplier without change alerts cannot turn them on');

-- ── points: one budget per supplier ──
select is((select "limit" from public.budget_status(pg_temp.id('w1'), 'testco')), 600, 'Testco: 60 % of its own 1,000');
select is((select "limit" from public.budget_status(pg_temp.id('w1'), 'cj')), 30000, 'CJ: 60 % of 50,000');
select lives_ok($$ select public.budget_set_cap(pg_temp.id('w1'), 'testco', 10) $$, 'cap Testco only');
select is((select a."limit" || ',' || b."limit" from public.budget_status(pg_temp.id('w1'), 'testco') a, public.budget_status(pg_temp.id('w1'), 'cj') b), '100,30000', 'CJ''s limit is untouched');
select throws_ok($$ select public.budget_set_cap(pg_temp.id('w1'), 'anthropic', 20) $$, '22023', 'invalid cap', 'only suppliers have points');
select throws_ok($$ select public.budget_set_cap(pg_temp.id('w1'), 'nobody', 20) $$, '22023', 'invalid cap', 'and only known ones');
select is((select count(*)::int from public.integration_events where message = 'Own Testco points cap set to 10 %'), 1, 'messages name the supplier');

-- ── failed items stay apart ──
select lives_ok($$ select public.enqueue_hydrate(pg_temp.id('cj'), array['P1']) $$, 'CJ again');
select lives_ok($$ select public.enqueue_hydrate(pg_temp.id('tc'), array['P1']) $$, 'Testco again');
select is(pg_temp.claim_all('f'), 2, 'both claimed');
select pg_temp.as_node();
select public.hydrate_fail_item(pg_temp.job('f:cj'), pg_temp.tk('f:cj'), 'P1', 'error', 'x', 0, true);
select public.hydrate_fail_item(pg_temp.job('f:testco'), pg_temp.tk('f:testco'), 'P1', 'error', 'x', 0, true);
select public.complete_job(pg_temp.job('f:cj'), pg_temp.tk('f:cj'));
select public.complete_job(pg_temp.job('f:testco'), pg_temp.tk('f:testco'));
select pg_temp.alice();
select is((select string_agg(group_key || '=' || label, ',' order by group_key) from public.failed_items(pg_temp.id('w1'))),
          'products:cj=CJ lamp,products:testco=Testco lamp', 'one entry per supplier, with that supplier''s title');
select throws_ok($$ select public.request_retry_items(pg_temp.id('w1'), (select array_agg(item_id) from public.failed_items(pg_temp.id('w1')))) $$,
                 '22023', 'mixed_selection', 'one retry never spans two suppliers');
select is(public.dismiss_failed_items(pg_temp.id('w1'), (select array_agg(item_id) from public.failed_items(pg_temp.id('w1')) where group_key = 'products:testco')), 1, 'dismiss Testco''s');
select is((select string_agg(group_key, ',') from public.failed_items(pg_temp.id('w1'))), 'products:cj', 'CJ''s entry stays');

-- ── another workspace ──
select pg_temp.carol();
select is((select count(*)::int from public.catalog_products) + (select count(*)::int from public.catalog_variants) + (select count(*)::int from public.catalog_inventory)
          + (select count(*)::int from public.catalog_selections) + (select count(*)::int from public.catalog_tracked) + (select count(*)::int from public.pipeline_items)
          + (select count(*)::int from public.ai_drafts) + (select count(*)::int from public.saved_searches) + (select count(*)::int from public.connections), 0,
          'RLS: another workspace sees no catalog, selection, pipeline, draft, search or connection row');
select is((select count(*)::int from public.pipeline_products(pg_temp.id('w1'))) + (select count(*)::int from public.ai_copy_drafts(pg_temp.id('w1'))), 0, 'nor through the read functions');
select throws_ok(q, '42501', null, 'another workspace is refused: ' || split_part(q, '(', 1))
  from unnest(array[
    $q$select public.catalog_selection_set(pg_temp.id('w1'), 'testco', 'P1', false)$q$,
    $q$select public.catalog_track_set(pg_temp.id('w1'), 'testco', array['P1'], false)$q$,
    $q$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['P1'], false)$q$,
    $q$select public.budget_status(pg_temp.id('w1'), 'testco')$q$,
    $q$select public.budget_set_cap(pg_temp.id('w1'), 'testco', 20)$q$,
    $q$select public.saved_search_create(pg_temp.id('w1'), 'testco', 'Spy', '{}')$q$,
    $q$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P1')$q$,
    $q$select public.ai_draft_use(pg_temp.id('w1'), 'cj', 'P1', gen_random_uuid(), true)$q$,
    $q$select public.enqueue_hydrate(pg_temp.id('tc'), array['P1'])$q$]) q;

-- ── removing one supplier leaves the other alone ──
select pg_temp.alice();
insert into ids select 'ss-cj', public.saved_search_create(pg_temp.id('w1'), 'cj', 'CJ daily', '{}', 24::smallint);
insert into ids select 'ss-tc', public.saved_search_create(pg_temp.id('w1'), 'testco', 'Testco daily', '{}', 24::smallint);
select throws_ok($$ select public.saved_search_create(pg_temp.id('w1'), 'anthropic', 'No', '{}') $$, '22023', null, 'a search needs a supplier');
select pg_temp.as_admin();
update public.catalog_tracked set subscribed = true, subscribed_at = now() where workspace_id = pg_temp.id('w1');
select pg_temp.alice();
select lives_ok($$ select public.connection_request_disconnect(pg_temp.id('tc')) $$, 'disconnect Testco');
select pg_temp.as_admin();
select is((select string_agg(provider || ':' || (every_hours is not null), ',' order by provider) from public.saved_searches where workspace_id = pg_temp.id('w1')),
          'cj:true,testco:false', 'only Testco''s schedule is switched off');
select is((select string_agg(provider || ':' || subscribed, ',' order by provider) from public.catalog_tracked where workspace_id = pg_temp.id('w1')),
          'cj:true,testco:false', 'only Testco''s change alerts are reset');

select * from finish();
rollback;
