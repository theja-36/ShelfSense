-- Phase 3 / S5c: pipeline items (the bridge from the CJ catalog) and the read-only live_picks.
begin;
create extension if not exists pgtap with schema extensions;
select plan(55);

-- fixtures below are all CJ rows; the column has no default outside this rolled-back test
alter table public.catalog_products alter column provider set default 'cj';
alter table public.catalog_variants alter column provider set default 'cj';
alter table public.catalog_inventory alter column provider set default 'cj';


insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-p@example.com','',now(),now(),now()),
 ('b2000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-000000000000','authenticated','authenticated','bob-p@example.com','',now(),now(),now()),
 ('c3000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-000000000000','authenticated','authenticated','carol-p@example.com','',now(),now(),now()),
 ('d4000000-0000-0000-0000-0000000000d4','00000000-0000-0000-0000-000000000000','authenticated','authenticated','dave-p@example.com','',now(),now(),now());

create or replace function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_anon() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); execute 'set local role anon'; end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); end $$;

create temp table ids (k text primary key, v uuid);
grant all on ids to public;
create or replace function pg_temp.id(k text) returns uuid language sql as $$ select v from ids where k = $1 $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_anon(), pg_temp.as_admin(), pg_temp.id(text) to public;

-- alice owns W1, bob is a member, dave a viewer; carol owns W2
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'w1', public.create_workspace('p-one');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'w2', public.create_workspace('p-two');
select pg_temp.as_admin();
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('w1'), 'b2000000-0000-0000-0000-0000000000b2', 'member'),
  (pg_temp.id('w1'), 'd4000000-0000-0000-0000-0000000000d4', 'viewer');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'c1', public.connection_connect(pg_temp.id('w1'), 'cj', 'My CJ', 1::smallint, 'CJUser1@api@PIPELINEKEYAAAAAAAAA1111');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'c2', public.connection_connect(pg_temp.id('w2'), 'cj', 'Other CJ', 1::smallint, 'CJUser2@api@PIPELINEKEYBBBBBBBBB2222');
select pg_temp.as_admin();

-- P1, P2 have details; PLAIN has none; OFF is offline; GONE is unavailable. Q1 belongs to W2.
insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash, hydrated_at, availability, supplier_name, delivery_min, delivery_max, weight_g, image_urls, description_text)
select pg_temp.id('w1'), pg_temp.id('c1'), x.pid, 'Product ' || x.pid, repeat('a', 64), x.h, x.a, 'Acme', 5, 9, 320, array['https://img.example/' || x.pid || '.jpg'], 'Plain text'
  from (values ('P1', now(), 'active'), ('P2', now(), 'active'), ('PLAIN', null::timestamptz, 'active'), ('OFF', now(), 'offline'), ('GONE', now(), 'unavailable')) x(pid, h, a);
insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash, hydrated_at) values (pg_temp.id('w2'), pg_temp.id('c2'), 'Q1', 'Other product', repeat('b', 64), now());
insert into public.catalog_variants (workspace_id, supplier_product_id, supplier_variant_id, sku, variant_key, sell_price, weight_g, length_mm, width_mm, height_mm) values
  (pg_temp.id('w1'), 'P1', 'V2', 'SKU-2', 'White', 4.50, 310, 100, 80, 40),
  (pg_temp.id('w1'), 'P1', 'V1', 'SKU-1', 'Black', 3.25, 300, 100, 80, 40),
  (pg_temp.id('w2'), 'Q1', 'W1', 'SKU-9', 'Red', 9.00, 100, null, null, null);
insert into public.catalog_inventory (workspace_id, supplier_variant_id, country_code, total_inventory) values
  (pg_temp.id('w1'), 'V1', 'US', 12), (pg_temp.id('w1'), 'V1', 'CN', 300), (pg_temp.id('w1'), 'V2', 'US', null);

-- ── shape and grants ──
select is((select relrowsecurity from pg_class where oid = 'public.pipeline_items'::regclass), true, 'row-level security is on');
select ok(not has_table_privilege('authenticated', 'public.pipeline_items', 'INSERT,UPDATE,DELETE,TRUNCATE'), 'authenticated cannot write pipeline_items directly');
select ok(not has_table_privilege('anon', 'public.pipeline_items', 'SELECT,INSERT,UPDATE,DELETE'), 'anon has nothing on pipeline_items');
select ok(not has_function_privilege('anon', 'public.pipeline_set(uuid,text,text[],boolean)', 'EXECUTE'), 'anon cannot execute pipeline_set');
select ok(not has_function_privilege('anon', 'public.pipeline_products(uuid)', 'EXECUTE'), 'anon cannot execute pipeline_products');
select is((select prosecdef from pg_proc where oid = 'public.pipeline_products(uuid)'::regprocedure), false, 'the read function runs as the caller (their RLS applies)');
select is((select prosecdef and proconfig @> array['search_path=public, pg_temp'] from pg_proc where oid = 'public.pipeline_set(uuid,text,text[],boolean)'::regprocedure), true, 'the write function is definer with a pinned search_path');

-- ── adding: who ──
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select is(public.pipeline_set(pg_temp.id('w1'), 'cj', array['P1'], true), 1, 'a member adds a product with details');
select is(public.pipeline_set(pg_temp.id('w1'), 'cj', array['P1', 'P1'], true), 1, 'adding it again (even twice in one list) changes nothing');
select is((select added_by from public.pipeline_items where supplier_product_id = 'P1'), 'b2000000-0000-0000-0000-0000000000b2'::uuid, 'who added it is recorded');
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['P2'], true)$$, '42501', null, 'a viewer cannot add');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['P1'], false)$$, '42501', null, 'a viewer cannot remove');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['P2'], true)$$, '42501', null, 'another workspace cannot add into this one');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['P1'], false)$$, '42501', null, 'nor remove from it');
select pg_temp.as_anon();
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['P2'], true)$$, '42501', null, 'anon cannot add');

-- ── adding: what ──
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['PLAIN'], true)$$, '55000', 'details_required', 'a product without loaded details is refused');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['OFF'], true)$$, '55000', 'product_unavailable', 'an offline product is refused');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['GONE'], true)$$, '55000', 'product_unavailable', 'an unavailable product is refused');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['NOPE'], true)$$, '22023', null, 'an unknown product is refused');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['Q1'], true)$$, '22023', null, 'another workspace''s product is refused');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['P2', 'PLAIN'], true)$$, '55000', 'details_required', 'a mixed list is refused as a whole');
select is((select count(*)::int from public.pipeline_items where workspace_id = pg_temp.id('w1')), 1, '… and nothing from it was added');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', null, true)$$, '22023', null, 'a null list is refused');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array[]::text[], true)$$, '22023', null, 'an empty list is refused');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['P2', null], true)$$, '22023', null, 'a null id is refused');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['../x'], false)$$, '22023', null, 'a malformed id is refused');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['P2'], null)$$, '22023', null, 'a null direction is refused');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', (select array_agg('X' || g) from generate_series(1, 201) g), false)$$, '22023', null, 'more than 200 ids in one call is refused');

-- ── reading ──
select is(public.pipeline_set(pg_temp.id('w1'), 'cj', array['P2'], true), 2, 'a second product is added');
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select is((select string_agg(supplier_product_id, ',' order by supplier_product_id) from public.pipeline_products(pg_temp.id('w1'))), 'P1,P2', 'a viewer reads the pipeline');
select is((select supplier_name || ',' || delivery_min || '-' || delivery_max || ',' || weight_g::int || ',' || image_urls[1] from public.pipeline_products(pg_temp.id('w1')) where supplier_product_id = 'P1'),
          'Acme,5-9,320,https://img.example/P1.jpg', 'product facts come from the catalog');
select is((select string_agg(v ->> 'key', ',') from public.pipeline_products(pg_temp.id('w1')) p, jsonb_array_elements(p.variants) v where p.supplier_product_id = 'P1'), 'Black,White', 'variants are folded in, in a stable order');
select is((select variants -> 0 -> 'stock' from public.pipeline_products(pg_temp.id('w1')) where supplier_product_id = 'P1'), '{"CN": 300, "US": 12}'::jsonb, 'stock is per country');
select is((select variants -> 1 -> 'stock' from public.pipeline_products(pg_temp.id('w1')) where supplier_product_id = 'P1'), '{"US": null}'::jsonb, 'unknown stock stays unknown, not zero');
select is((select variants from public.pipeline_products(pg_temp.id('w1')) where supplier_product_id = 'P2'), '[]'::jsonb, 'a product without variants has an empty list');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select is((select count(*)::int from public.pipeline_products(pg_temp.id('w1'))), 0, 'another workspace reads nothing, even naming this one');
select is((select count(*)::int from public.pipeline_items), 0, '… and sees no rows in the table');
select is(public.pipeline_set(pg_temp.id('w2'), 'cj', array['Q1'], true), 1, 'their own pipeline is separate');
select is((select string_agg(supplier_product_id, ',') from public.pipeline_products(pg_temp.id('w2'))), 'Q1', 'and they read only their own');

-- someone who belongs to both workspaces still gets only the one they ask for
select pg_temp.as_admin();
insert into public.workspace_members (workspace_id, user_id, role) values (pg_temp.id('w2'), 'b2000000-0000-0000-0000-0000000000b2', 'viewer');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select is((select string_agg(supplier_product_id, ',' order by supplier_product_id) from public.pipeline_products(pg_temp.id('w1'))), 'P1,P2', 'a member of two workspaces asks for the first and gets only it');
select is((select string_agg(supplier_product_id, ',' order by supplier_product_id) from public.pipeline_products(pg_temp.id('w2'))), 'Q1', '… and for the second gets only that');
select throws_ok($$select public.pipeline_set(pg_temp.id('w2'), 'cj', array['Q1'], false)$$, '42501', null, '… where being a viewer still means no changes');

-- ── it is a pointer: later catalog changes show through ──
select pg_temp.as_admin();
update public.catalog_products set availability = 'offline', title = 'Renamed by a refresh' where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1';
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select is((select title || ',' || availability from public.pipeline_products(pg_temp.id('w1')) where supplier_product_id = 'P1'), 'Renamed by a refresh,offline', 'a refreshed or withdrawn product shows its new state');
select is(public.pipeline_set(pg_temp.id('w1'), 'cj', array['P1'], true), 2, 're-adding a product that later went offline is not an error');

-- ── removing ──
insert into public.workspace_products (workspace_id, product_id, approved) values (pg_temp.id('w1'), 'cj-P1', true);
select is(public.pipeline_set(pg_temp.id('w1'), 'cj', array['P1'], false), 1, 'remove takes the product out');
select is(public.pipeline_set(pg_temp.id('w1'), 'cj', array['P1', 'NOPE'], false), 1, 'removing what is not there is harmless');
select is((select approved from public.workspace_products where product_id = 'cj-P1'), true, 'the approval is kept for next time');
select pg_temp.as_admin();
delete from public.catalog_products where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P2';
select is((select count(*)::int from public.pipeline_items where workspace_id = pg_temp.id('w1')), 0, 'a product leaving the catalog leaves the pipeline');

-- ── cap ──
insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash, hydrated_at)
select pg_temp.id('w1'), pg_temp.id('c1'), 'BULK' || g, 'Bulk ' || g, repeat('c', 64), now() from generate_series(1, 202) g;
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select is(public.pipeline_set(pg_temp.id('w1'), 'cj', (select array_agg('BULK' || g) from generate_series(1, 199) g), true), 199, 'cap: 199 fit');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['BULK200', 'BULK201'], true)$$, '54000', 'pipeline_full', 'cap: a list that would cross 200 adds nothing');
select is(public.pipeline_set(pg_temp.id('w1'), 'cj', array['BULK200'], true), 200, 'cap: the 200th fits');
select throws_ok($$select public.pipeline_set(pg_temp.id('w1'), 'cj', array['BULK201'], true)$$, '54000', 'pipeline_full', 'cap: the 201st is refused');
select is(public.pipeline_set(pg_temp.id('w1'), 'cj', array['BULK1'], true), 200, 'cap: re-adding when full is still fine');

-- ── live_picks is read-only now ──
select ok(not has_table_privilege('authenticated', 'public.live_picks', 'INSERT,UPDATE,DELETE,TRUNCATE'), 'live_picks: no client write privilege');
select throws_ok($$insert into public.live_picks (workspace_id, product_id, data) values (pg_temp.id('w1'), 'cj-forged', '{"provenance":"cj-live"}')$$, '42501', null, 'live_picks: a member can no longer push product data');

select * from finish();
rollback;
