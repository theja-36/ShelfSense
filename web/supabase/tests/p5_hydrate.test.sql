-- Phase 3 / S5a: hydrate jobs (product detail + variants + inventory) and catalog selection.
begin;
create extension if not exists pgtap with schema extensions;
select plan(123);

-- fixtures below are all CJ rows; the column has no default outside this rolled-back test
alter table public.catalog_products alter column provider set default 'cj';
alter table public.catalog_inventory alter column provider set default 'cj';


insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-h@example.com','',now(),now(),now()),
 ('b2000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-000000000000','authenticated','authenticated','bob-h@example.com','',now(),now(),now()),
 ('c3000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-000000000000','authenticated','authenticated','carol-h@example.com','',now(),now(),now()),
 ('d4000000-0000-0000-0000-0000000000d4','00000000-0000-0000-0000-000000000000','authenticated','authenticated','dave-h@example.com','',now(),now(),now());

create role cj_worker_h1 nologin in role sync_worker;
create role cj_worker_h2 nologin in role sync_worker;
grant cj_worker_h1 to current_user with set true;
grant cj_worker_h2 to current_user with set true;
grant usage on schema extensions to cj_worker_h1, cj_worker_h2;
alter role cj_worker_h1 set search_path = public, extensions;
alter role cj_worker_h2 set search_path = public, extensions;
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('h-node-1', 'cj_worker_h1', 10), ('h-node-2', 'cj_worker_h2', 10);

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
insert into ids select 'w1', public.create_workspace('h-one');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'w2', public.create_workspace('h-two');
select pg_temp.as_admin();
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('w1'), 'b2000000-0000-0000-0000-0000000000b2', 'member'),
  (pg_temp.id('w1'), 'd4000000-0000-0000-0000-0000000000d4', 'viewer');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'c1', public.connection_connect(pg_temp.id('w1'), 'cj', 'My CJ', 1::smallint, 'CJUser1@api@HYDRATEKEYAAAAAAAAAA1111');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'c2', public.connection_connect(pg_temp.id('w2'), 'cj', 'Other CJ', 1::smallint, 'CJUser2@api@HYDRATEKEYBBBBBBBBBB2222');
select pg_temp.as_admin();
update public.sync_jobs set status = 'cancelled', finished_at = now() where kind = 'validate' and workspace_id in (pg_temp.id('w1'), pg_temp.id('w2'));
update public.connections set status = 'active', points_total = 50000, points_remaining = 49000, points_used_today = 1000, connected_at = now() where id in (pg_temp.id('c1'), pg_temp.id('c2'));
update public.connection_private set worker_node_id = (select id from public.worker_nodes where label = 'h-node-1') where connection_id in (pg_temp.id('c1'), pg_temp.id('c2'));
update public.worker_nodes set assigned_accounts = 2 where label = 'h-node-1';
-- a small catalog (what discovery would have left behind)
insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash)
select pg_temp.id('w1'), pg_temp.id('c1'), p, 'Product ' || p, repeat('a', 64) from unnest(array['P1','P2','P3','P4']) p;
insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash)
select pg_temp.id('w1'), pg_temp.id('c1'), 'CAP' || g, 'Cap product ' || g, repeat('d', 64) from generate_series(1, 26) g;
insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash) values (pg_temp.id('w2'), pg_temp.id('c2'), 'Q1', 'Other workspace product', repeat('b', 64));

-- ── enqueue: roles and validation ──
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'h1', public.enqueue_hydrate(pg_temp.id('c1'), array['P3','P1','P2','P1']);
select pg_temp.as_admin();
select is((select kind || ',' || status || ',' || trigger from public.sync_jobs where id = pg_temp.id('h1')), 'hydrate,queued,user', 'enqueue: an admin starts a queued user hydrate job');
select is((select params from public.sync_jobs where id = pg_temp.id('h1')), '{"pids":["P1","P2","P3"]}'::jsonb, 'enqueue: product ids are de-duplicated and sorted');
select is((select title || ',' || pages_planned from public.sync_jobs where id = pg_temp.id('h1')), 'Details for 3 products,3', 'enqueue: title and planned count are set');
select is((select count(*)::int from public.integration_events where connection_id = pg_temp.id('c1') and kind = 'sync_requested' and meta ->> 'kind' = 'hydrate'), 1, 'enqueue: audit event written');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), array['P4'])$$, '55000', 'sync_busy', 'enqueue: a second hydrate run while one is queued is refused (lists are never silently merged)');
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), array['P1'])$$, '42501', null, 'enqueue: a viewer is refused');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), array['P1'])$$, '42501', null, 'enqueue: another workspace''s owner is refused');
select pg_temp.as_anon();
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), array['P1'])$$, '42501', null, 'enqueue: anon cannot call it');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select is(public.cancel_sync_job(pg_temp.id('h1')), 'cancelled', 'cancel: a queued hydrate run is cancelled at once');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), null)$$, '22023', null, 'enqueue: null list refused');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), array[]::text[])$$, '22023', null, 'enqueue: empty list refused');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), array['P1', null])$$, '22023', null, 'enqueue: a null id in the list is refused');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), array['../etc/passwd'])$$, '22023', null, 'enqueue: a malformed id is refused');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), array['NOPE'])$$, '22023', null, 'enqueue: an id that is not in this catalog is refused');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), array['Q1'])$$, '22023', null, 'enqueue: another workspace''s product id is refused');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), (select array_agg('CAP' || g) from generate_series(1, 26) g))$$, '22023', null, 'cost cap: 26 products in one run are refused (all of them exist)');
select lives_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), (select array_agg('CAP' || g) from generate_series(1, 25) g))$$, 'cost cap: exactly 25 products are accepted');
select is(public.cancel_sync_job((select id from public.sync_jobs where connection_id = pg_temp.id('c1') and kind = 'hydrate' and status = 'queued')), 'cancelled', 'cost cap: (cleanup) the 25-product run is cancelled');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), (select array_agg('X' || g) from generate_series(1, 101) g))$$, '22023', null, 'cost cap: an absurd list is refused');
select pg_temp.as_admin();
update public.connections set status = 'error' where id = pg_temp.id('c1');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), array['P1'])$$, '55000', 'connection_not_active', 'enqueue: refused while the connection is not active');
select pg_temp.as_admin();
update public.connections set status = 'active' where id = pg_temp.id('c1');
insert into public.budget_usage (workspace_id, pool, period_key, used, reserved, limit_snapshot) values (pg_temp.id('w1'), 'cj', public._budget_period_key(), 29995, 0, 30000);
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$select public.enqueue_hydrate(pg_temp.id('c1'), array['P1'])$$, '53400', 'budget_exceeded', 'enqueue: refused when less than 10 points are left today');
select pg_temp.as_admin();
delete from public.budget_usage where workspace_id = pg_temp.id('w1');

-- member can cancel; viewer / other workspace cannot; validate jobs are not cancellable here
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'h1b', public.enqueue_hydrate(pg_temp.id('c1'), array['P1']);
select is((select title from public.sync_jobs where id = pg_temp.id('h1b')), 'Details: Product P1', 'enqueue: a single product is titled after it');
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$select public.cancel_sync_job(pg_temp.id('h1b'))$$, '42501', null, 'cancel: a viewer is refused');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.cancel_sync_job(pg_temp.id('h1b'))$$, '42501', null, 'cancel: another workspace is refused');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select is(public.cancel_sync_job(pg_temp.id('h1b')), 'cancelled', 'cancel: a member may cancel a hydrate run');
select throws_ok(format($$select public.cancel_sync_job(%L)$$, (select id from public.sync_jobs where connection_id = pg_temp.id('c1') and kind = 'validate' limit 1)), '42501', null, 'cancel: validate jobs cannot be cancelled through this function');
select is(public.cancel_sync_job(pg_temp.id('h1b')), 'cancelled', 'cancel: cancelling a finished run just reports its state');

-- ── worker flow ──
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'h2', public.enqueue_hydrate(pg_temp.id('c1'), array['P1','P2','P3']);
select pg_temp.as_node('cj_worker_h1');
insert into tok select 'run', job_id, claim_token from public.claim_sync_job('h-worker', 60);
select is((select job from tok where k = 'run'), pg_temp.id('h2'), 'claim: node 1 claims the hydrate job of its connection');
select pg_temp.as_node('cj_worker_h2');
select throws_ok(format($$select * from public.hydrate_begin(%L, %L)$$, pg_temp.job('run'), pg_temp.tk('run')), 'LEASE', null, 'fence: another node cannot use this job''s lease (begin)');
select throws_ok(format($$select * from public.hydrate_commit_product(%L, %L, 'P1', 10, '{}'::jsonb)$$, pg_temp.job('run'), pg_temp.tk('run')), 'LEASE', null, 'fence: another node cannot commit');
select pg_temp.as_node('cj_worker_h1');
select throws_ok(format($$select * from public.hydrate_begin(%L, gen_random_uuid())$$, pg_temp.job('run')), 'LEASE', null, 'fence: a wrong token cannot begin');
select is((select conn_status || ',' || done_pids::text || ',' || points_used from public.hydrate_begin(pg_temp.job('run'), pg_temp.tk('run'))), 'active,{},0', 'begin: active connection, nothing done yet');
select throws_ok(format($$select * from public.discovery_begin(%L, %L)$$, pg_temp.job('run'), pg_temp.tk('run')), '22023', null, 'kind: a hydrate job cannot use the discovery functions');
-- budget works for hydrate: 10 points per product
insert into tok select 'r1', (select reservation_id from public.reserve_budget(pg_temp.job('run'), pg_temp.tk('run'), 10, 'pid:P1')), null;
select is(public.settle_budget(pg_temp.job('run'), pg_temp.tk('run'), (select job from tok where k = 'r1'), 10), true, 'budget: a 10-point hold settles');
select pg_temp.as_admin();
select is((select used || ',' || reserved from public.budget_usage where workspace_id = pg_temp.id('w1')), '10,0', 'budget: 10 used, nothing reserved');

-- commit P1: product detail + variants + inventory, sanitised
select pg_temp.as_node('cj_worker_h1');
select is((select outcome || ',' || variants || ',' || inventories || ',' || rejected || ',' || truncated from public.hydrate_commit_product(pg_temp.job('run'), pg_temp.tk('run'), 'P1', 10, $j$
 {"description":"<p>Great <b>case</b> &amp; strap<script>alert(1)</script></p>\n<br/>","weightG":120.5,"packageWeightG":150,
  "images":["https://img.example.com/1.jpg","http://insecure.example.com/2.jpg","https://img.example.com/3.jpg"],
  "variants":[
   {"vid":"V1","sku":"S-1","key":"Blue-S\tmini","sellPrice":2.5,"weightG":100,"lengthMm":10,"widthMm":20,"heightMm":30,
    "inventories":[{"country":"us","total":100,"supplier":60,"factory":40},{"country":"USA","total":5},{"country":"CN","total":-3}]},
   {"vid":"V2","sku":"S-2","key":"Red","sellPrice":"bad","inventories":[]},
   {"vid":"bad vid","sku":"x"},
   {"vid":"V3","sellPrice":3}
  ]}$j$::jsonb)), 'hydrated,3,2,1,0', 'commit: 3 variants and 2 inventory rows saved; 1 bad variant and 1 bad country skipped without sinking the product');
select pg_temp.as_admin();
select is((select description_text from public.catalog_products where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1'), 'Great case & strap alert(1)', 'sanitise: HTML is reduced to plain text');
select is((select detail_level || ',' || weight_g || ',' || package_weight_g || ',' || cardinality(image_urls) from public.catalog_products where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1'), 'full,120.50,150.00,2', 'commit: detail columns set; the non-https image is dropped');
select is((select hydrated_at is not null and detail_hash ~ '^[0-9a-f]{64}$' and hydrated_job = pg_temp.id('h2') from public.catalog_products where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1'), true, 'commit: hydration time, content hash and job are recorded');
select is((select variant_key from public.catalog_variants where workspace_id = pg_temp.id('w1') and supplier_variant_id = 'V1'), 'Blue-S mini', 'sanitise: control characters in variant text are replaced');
select is((select sell_price is null from public.catalog_variants where workspace_id = pg_temp.id('w1') and supplier_variant_id = 'V2'), true, 'sanitise: a non-numeric price becomes null, the variant is still kept');
select is((select count(*)::int from public.catalog_variants where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1'), 3, 'commit: exactly the valid variants exist');
select is((select country_code || ':' || total_inventory || ':' || supplier_inventory || ':' || factory_inventory from public.catalog_inventory where workspace_id = pg_temp.id('w1') and supplier_variant_id = 'V1' and country_code = 'US'), 'US:100:60:40', 'commit: country code is upper-cased and counts stored');
select is((select total_inventory is null from public.catalog_inventory where workspace_id = pg_temp.id('w1') and supplier_variant_id = 'V1' and country_code = 'CN'), true, 'sanitise: a negative stock figure becomes null');
select is((select status || ',' || points_used || ',' || seen_count || ',' || new_count || ',' || changed_count from public.sync_job_items where job_id = pg_temp.id('h2') and item_key = 'pid:P1'), 'succeeded,10,3,1,0', 'commit: the product item is succeeded with counts');
select is((select points_used from public.sync_jobs where id = pg_temp.id('h2')), 10, 'commit: job points updated');
-- idempotent: same content -> nothing rewritten
select pg_temp.as_node('cj_worker_h1');
select is((select outcome || ',' || variants || ',' || inventories from public.hydrate_commit_product(pg_temp.job('run'), pg_temp.tk('run'), 'P1', 0, $j$
 {"description":"<p>Great <b>case</b> &amp; strap<script>alert(1)</script></p>\n<br/>","weightG":120.5,"packageWeightG":150,
  "images":["https://img.example.com/1.jpg","http://insecure.example.com/2.jpg","https://img.example.com/3.jpg"],
  "variants":[
   {"vid":"V1","sku":"S-1","key":"Blue-S\tmini","sellPrice":2.5,"weightG":100,"lengthMm":10,"widthMm":20,"heightMm":30,
    "inventories":[{"country":"us","total":100,"supplier":60,"factory":40},{"country":"USA","total":5},{"country":"CN","total":-3}]},
   {"vid":"V2","sku":"S-2","key":"Red","sellPrice":"bad","inventories":[]},
   {"vid":"bad vid","sku":"x"},
   {"vid":"V3","sellPrice":3}
  ]}$j$::jsonb)), 'unchanged,3,0', 'idempotent: identical detail is reported unchanged');
select pg_temp.as_admin();
select is((select count(*)::int from public.sync_job_items where job_id = pg_temp.id('h2') and item_key = 'pid:P1'), 1, 'idempotent: still ONE item for the product (no duplicate rows)');
select is((select count(*)::int from public.catalog_variants where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1'), 3, 'idempotent: no duplicate variants');
-- changed content: V2 is gone from CJ, V1 changed, all variants understood -> V2 is removed
select pg_temp.as_node('cj_worker_h1');
select is((select outcome || ',' || variants || ',' || inventories || ',' || rejected from public.hydrate_commit_product(pg_temp.job('run'), pg_temp.tk('run'), 'P1', 0,
  '{"variants":[{"vid":"V1","sellPrice":9.99,"inventories":[{"country":"US","total":7}]},{"vid":"V3","sellPrice":3}]}'::jsonb)), 'hydrated,2,1,0', 'changed: new content is written');
select pg_temp.as_admin();
select is((select count(*)::int from public.catalog_variants where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1'), 2, 'changed: a variant CJ no longer lists is removed');
select is((select sell_price from public.catalog_variants where workspace_id = pg_temp.id('w1') and supplier_variant_id = 'V1'), 9.99, 'changed: the variant has the new price');
select is((select count(*)::int from public.catalog_inventory where workspace_id = pg_temp.id('w1') and supplier_variant_id = 'V1'), 1, 'changed: old inventory rows of the variant are replaced');
select is((select description_text is null and weight_g is null from public.catalog_products where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1'), true, 'changed: product detail follows the newest content');
select is((select count(*)::int from public.catalog_inventory where workspace_id = pg_temp.id('w1') and supplier_variant_id = 'V2'), 0, 'changed: the removed variant''s inventory is gone too');
select is((select status || ',' || new_count || ',' || changed_count from public.sync_job_items where job_id = pg_temp.id('h2') and item_key = 'pid:P1'), 'succeeded,0,1', 'changed: the item records a change, not a new product');
-- a rejected variant must not cause stale-variant deletion
select pg_temp.as_node('cj_worker_h1');
select is((select outcome || ',' || variants || ',' || rejected from public.hydrate_commit_product(pg_temp.job('run'), pg_temp.tk('run'), 'P1', 0,
  '{"variants":[{"vid":"V1","sellPrice":1},{"vid":"bad vid"}]}'::jsonb)), 'hydrated,1,1', 'partial: a bad variant is counted');
select pg_temp.as_admin();
select is((select count(*)::int from public.catalog_variants where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1'), 2, 'partial: variants are NOT deleted when something could not be understood');
-- only what this run named
select pg_temp.as_node('cj_worker_h1');
select throws_ok(format($$select * from public.hydrate_commit_product(%L, %L, 'P4', 10, '{}'::jsonb)$$, pg_temp.job('run'), pg_temp.tk('run')), '22023', 'invalid product', 'scope: a product this run did not name cannot be committed');
select throws_ok(format($$select * from public.hydrate_fail_item(%L, %L, 'P4', 'x', 'y', 0)$$, pg_temp.job('run'), pg_temp.tk('run')), '22023', 'invalid product', 'scope: nor failed');
select throws_ok(format($$select * from public.hydrate_commit_product(%L, %L, 'P1', 0, '[]'::jsonb)$$, pg_temp.job('run'), pg_temp.tk('run')), '22023', 'invalid detail', 'validation: detail must be an object');
select throws_ok(format($$select * from public.hydrate_commit_product(%L, %L, 'P 1', 0, '{}'::jsonb)$$, pg_temp.job('run'), pg_temp.tk('run')), '22023', 'invalid product', 'validation: a malformed product id is refused');
select throws_ok(format($$select * from public.hydrate_commit_product(%L, %L, 'P1', 0, (select jsonb_build_object('description', repeat('x', 600000))))$$, pg_temp.job('run'), pg_temp.tk('run')), '22023', 'invalid detail', 'validation: an oversized detail is refused');
-- 201 variants: the first 200 are kept, the rest counted as truncated, nothing is deleted
select is((select outcome || ',' || variants || ',' || truncated from public.hydrate_commit_product(pg_temp.job('run'), pg_temp.tk('run'), 'P1', 0,
  (select jsonb_build_object('variants', jsonb_agg(jsonb_build_object('vid', 'T' || g, 'sellPrice', 1)))from generate_series(1, 201) g))), 'hydrated,200,1', 'cap: at most 200 variants are kept; the rest are counted as truncated');
-- failures: 3 attempts, then dead
select is(public.hydrate_fail_item(pg_temp.job('run'), pg_temp.tk('run'), 'P2', 'bad_shape', 'CJ answered CJUser1@api@HYDRATEKEYAAAAAAAAAA1111 oddly', 10), 'failed', 'fail: first attempt -> failed');
select is(public.hydrate_fail_item(pg_temp.job('run'), pg_temp.tk('run'), 'P2', 'bad_shape', 'again', 10), 'failed', 'fail: second attempt -> failed');
select is(public.hydrate_fail_item(pg_temp.job('run'), pg_temp.tk('run'), 'P2', 'bad_shape', 'again', 10), 'dead', 'fail: third attempt -> dead');
select pg_temp.as_admin();
select is((select attempts || ',' || points_used || ',' || status from public.sync_job_items where job_id = pg_temp.id('h2') and item_key = 'pid:P2'), '3,30,dead', 'fail: attempts and charged points are recorded');
select is((select position('HYDRATEKEY' in last_error) = 0 from public.sync_job_items where job_id = pg_temp.id('h2') and item_key = 'pid:P2'), true, 'fail: a key-shaped string in the message is redacted');
select is((select count(*)::int from public.integration_events where connection_id = pg_temp.id('c1') and kind = 'item_dead' and meta ->> 'code' = 'bad_shape'), 1, 'fail: a dead product raises one item_dead event');
-- a product that left the catalog meanwhile
delete from public.catalog_products where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P3';
select pg_temp.as_node('cj_worker_h1');
select is((select outcome from public.hydrate_commit_product(pg_temp.job('run'), pg_temp.tk('run'), 'P3', 10, '{}'::jsonb)), 'missing', 'missing: committing a product that left the catalog reports it');
select pg_temp.as_admin();
select is((select status || ',' || last_error_code from public.sync_job_items where job_id = pg_temp.id('h2') and item_key = 'pid:P3'), 'dead,not_in_catalog', 'missing: the item is dead with a fixed reason');
select is((select count(*)::int from public.sync_job_items where job_id = pg_temp.id('h2')), 3, 'items: exactly one per product');
select pg_temp.as_node('cj_worker_h1');
select is((select done_pids::text from public.hydrate_begin(pg_temp.job('run'), pg_temp.tk('run'))), '{P1,P2,P3}', 'resume: begin reports every settled product (succeeded or dead)');
select is(public.complete_job(pg_temp.job('run'), pg_temp.tk('run')), true, 'complete: the run closes');
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.id('h2')), 'partially_failed', 'complete: a hydrate run with dead products ends partially_failed');
select is((select count(*)::int from public.integration_events where connection_id = pg_temp.id('c1') and kind = 'job_partial' and message like '%failed products%'), 1, 'complete: the event says products, not pages');

-- ── retry ──
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$select public.request_retry_failed(pg_temp.id('h2'))$$, '42501', null, 'retry: a viewer is refused');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
insert into ids select 'h3', public.request_retry_failed(pg_temp.id('h2'));
select pg_temp.as_admin();
select is((select kind || ',' || params::text || ',' || title from public.sync_jobs where id = pg_temp.id('h3')), 'hydrate,{"pids": ["P2", "P3"]},Retry: Details for 3 products', 'retry: a NEW hydrate run for exactly the failed/dead products');
select is((select count(*)::int from public.sync_job_items where job_id = pg_temp.id('h2') and status = 'retried'), 2, 'retry: the old failed items leave the failed list');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$select public.request_retry_failed(pg_temp.id('h2'))$$, '55000', 'sync_busy', 'retry: refused while a hydrate run is queued');
select pg_temp.as_node('cj_worker_h1');
insert into tok select 'run3', job_id, claim_token from public.claim_sync_job('h-worker', 60);
select is((select job from tok where k = 'run3'), pg_temp.id('h3'), 'retry: the retry run is claimable');
select is(public.hydrate_fail_item(pg_temp.job('run3'), pg_temp.tk('run3'), 'P2', 'not_found', 'gone', 10, true), 'dead', 'terminal: a not_found product is dead at once (no retries)');
select pg_temp.as_admin();
select is((select availability from public.catalog_products where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P2'), 'unavailable', 'terminal: the catalog product is marked unavailable');
select pg_temp.as_node('cj_worker_h1');
select public.complete_job(pg_temp.job('run3'), pg_temp.tk('run3'));
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.id('h3')), 'partially_failed', 'complete: the retry run is judged by its OWN items (its dead product), not by the original run''s');

-- cancel while running: late writes are refused, settling is still allowed
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'h4', public.enqueue_hydrate(pg_temp.id('c1'), array['P1']);
select pg_temp.as_node('cj_worker_h1');
insert into tok select 'run4', job_id, claim_token from public.claim_sync_job('h-worker', 60);
insert into tok select 'r4', (select reservation_id from public.reserve_budget(pg_temp.job('run4'), pg_temp.tk('run4'), 10, 'pid:P1')), null;
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select is(public.cancel_sync_job(pg_temp.id('h4')), 'cancelling', 'cancel: a running hydrate run is flagged');
select pg_temp.as_node('cj_worker_h1');
select throws_ok(format($$select * from public.hydrate_commit_product(%L, %L, 'P1', 10, '{}'::jsonb)$$, pg_temp.job('run4'), pg_temp.tk('run4')), 'LEASE', 'job_cancelled', 'cancel: a late commit is refused');
select is(public.settle_budget(pg_temp.job('run4'), pg_temp.tk('run4'), (select job from tok where k = 'r4'), 10), true, 'cancel: points already spent can still be settled');
select public.complete_job(pg_temp.job('run4'), pg_temp.tk('run4'));
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.id('h4')), 'cancelled', 'cancel: the run ends cancelled');
select is((select sum(delta)::int from public.budget_ledger where workspace_id = pg_temp.id('w1')), (select used + reserved from public.budget_usage where workspace_id = pg_temp.id('w1')), 'ledger invariant: still sums to used + reserved');

-- ── selection ──
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select is(public.catalog_selection_set(pg_temp.id('w1'), 'cj', 'P1', true), true, 'select: a member selects a product');
select is(public.catalog_selection_set(pg_temp.id('w1'), 'cj', 'P1', true), true, 'select: selecting twice is harmless');
select is((select count(*)::int from public.catalog_selections where workspace_id = pg_temp.id('w1')), 1, 'select: one row');
select throws_ok($$select public.catalog_selection_set(pg_temp.id('w1'), 'cj', 'NOPE', true)$$, '22023', null, 'select: an unknown product is refused');
select throws_ok($$select public.catalog_selection_set(pg_temp.id('w1'), 'cj', 'Q1', true)$$, '22023', null, 'select: another workspace''s product is refused');
select throws_ok($$select public.catalog_selection_set(pg_temp.id('w1'), 'cj', 'bad id!', true)$$, '22023', null, 'select: a malformed id is refused');
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$select public.catalog_selection_set(pg_temp.id('w1'), 'cj', 'P4', true)$$, '42501', null, 'select: a viewer cannot select');
select is((select count(*)::int from public.catalog_selections), 1, 'select: a viewer CAN read the shortlist');
select throws_ok($$select public.catalog_selection_clear(pg_temp.id('w1'))$$, '42501', null, 'select: a viewer cannot clear it');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.catalog_selection_set(pg_temp.id('w1'), 'cj', 'P4', true)$$, '42501', null, 'select: another workspace cannot select into this one');
select is((select count(*)::int from public.catalog_selections), 0, 'select: another workspace cannot read this shortlist (RLS)');
select pg_temp.as_anon();
select throws_ok($$select public.catalog_selection_set(pg_temp.id('w1'), 'cj', 'P4', true)$$, '42501', null, 'select: anon cannot select');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select is(public.catalog_selection_set(pg_temp.id('w1'), 'cj', 'P1', false), false, 'select: a member unselects');
select is((select count(*)::int from public.catalog_selections where workspace_id = pg_temp.id('w1')), 0, 'select: the row is gone');
-- the cap
select pg_temp.as_admin();
insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash)
select pg_temp.id('w1'), pg_temp.id('c1'), 'BULK' || g, 'Bulk ' || g, repeat('c', 64) from generate_series(1, 201) g;
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select lives_ok($$select public.catalog_selection_set(pg_temp.id('w1'), 'cj', 'BULK' || g, true) from generate_series(1, 200) g$$, 'cap: 200 selections are allowed');
select throws_ok($$select public.catalog_selection_set(pg_temp.id('w1'), 'cj', 'BULK201', true)$$, '54000', 'selection_full', 'cap: the 201st is refused');
select is(public.catalog_selection_set(pg_temp.id('w1'), 'cj', 'BULK1', true), true, 'cap: re-selecting an already selected product is still fine');
select is(public.catalog_selection_clear(pg_temp.id('w1')), 200, 'clear: a member clears the shortlist');

-- ── RLS, grants ──
select pg_temp.as_admin();
insert into public.catalog_inventory (workspace_id, supplier_variant_id, country_code, total_inventory) values (pg_temp.id('w1'), 'V1', 'DE', 5);
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select is((select count(*)::int from public.catalog_variants), 202, 'RLS: a viewer reads the workspace''s variants');
select is((select count(*)::int from public.catalog_inventory), 1, 'RLS: a viewer reads the workspace''s inventory');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select is((select count(*)::int from public.catalog_variants) + (select count(*)::int from public.catalog_inventory), 0, 'RLS: another workspace sees none of it');
select throws_ok($$insert into public.catalog_variants (workspace_id, supplier_product_id, supplier_variant_id) values (pg_temp.id('w2'), 'Q1', 'ZZ')$$, '42501', null, 'RLS: browsers cannot write variants directly');
select throws_ok($$insert into public.catalog_selections (workspace_id, supplier_product_id) values (pg_temp.id('w2'), 'Q1')$$, '42501', null, 'RLS: browsers cannot write selections directly');
select throws_ok($$delete from public.catalog_inventory$$, '42501', null, 'RLS: browsers cannot delete inventory');
select pg_temp.as_anon();
select throws_ok($$select count(*) from public.catalog_variants$$, '42501', null, 'RLS: anon cannot read variants');
select pg_temp.as_admin();
select ok(not has_table_privilege('sync_worker', 'public.catalog_variants', 'SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege('sync_worker', 'public.catalog_inventory', 'SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege('sync_worker', 'public.catalog_selections', 'SELECT,INSERT,UPDATE,DELETE'), 'grants: workers have NO table privileges on any S5a table (functions only)');
select ok(not has_function_privilege('authenticated', 'public.hydrate_begin(uuid,uuid)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.hydrate_commit_product(uuid,uuid,text,int,jsonb)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.hydrate_fail_item(uuid,uuid,text,text,text,int,boolean)', 'EXECUTE')
      and has_function_privilege('sync_worker', 'public.hydrate_begin(uuid,uuid)', 'EXECUTE')
      and has_function_privilege('sync_worker', 'public.hydrate_commit_product(uuid,uuid,text,int,jsonb)', 'EXECUTE')
      and has_function_privilege('sync_worker', 'public.hydrate_fail_item(uuid,uuid,text,text,text,int,boolean)', 'EXECUTE'), 'grants: only workers may call the worker-side hydrate functions');
select ok(has_function_privilege('authenticated', 'public.enqueue_hydrate(uuid,text[])', 'EXECUTE')
      and has_function_privilege('authenticated', 'public.catalog_selection_set(uuid,text,text,boolean)', 'EXECUTE')
      and has_function_privilege('authenticated', 'public.catalog_selection_clear(uuid)', 'EXECUTE')
      and not has_function_privilege('anon', 'public.enqueue_hydrate(uuid,text[])', 'EXECUTE')
      and not has_function_privilege('anon', 'public.catalog_selection_set(uuid,text,text,boolean)', 'EXECUTE')
      and not has_function_privilege('sync_worker', 'public.enqueue_hydrate(uuid,text[])', 'EXECUTE')
      and not has_function_privilege('sync_worker', 'public.catalog_selection_set(uuid,text,text,boolean)', 'EXECUTE'), 'grants: only signed-in users enqueue/select; anon and workers may not');
select ok(not has_function_privilege('authenticated', 'public._strip_html(text,int)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public._clean_text(text,int)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public._num_or_null(jsonb,numeric)', 'EXECUTE'), 'grants: the text helpers are internal');
select is(public._strip_html('a<b>x</b>&nbsp;&quot;q&quot;&#39;s&#39; &lt;i&gt;' || E'\t' || 'z', 100), 'a x "q"''s'' &lt;i&gt; z', 'helper: tags dropped, four entities decoded, &lt;/&gt; stay encoded, whitespace collapsed');
select is(public._strip_html(repeat('x', 50), 10), repeat('x', 10), 'helper: output is length-capped');

-- ── cascade ──
select lives_ok($$delete from public.workspaces where id = pg_temp.id('w1')$$, 'cascade: deleting the workspace removes its catalog, variants, inventory, selections and items');
select is((select count(*)::int from public.catalog_products where workspace_id = pg_temp.id('w1')) + (select count(*)::int from public.catalog_variants where workspace_id = pg_temp.id('w1'))
        + (select count(*)::int from public.catalog_inventory where workspace_id = pg_temp.id('w1')) + (select count(*)::int from public.catalog_selections where workspace_id = pg_temp.id('w1')), 0, 'cascade: nothing of the workspace is left behind');

select * from finish();
rollback;
