-- S8b: "Write with Claude". Who may ask, what Claude is given, the spending and hourly limits, that one request is never
-- sent or billed twice, and which drafts may be used in exports.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- fixtures below are all CJ rows; the column has no default outside this rolled-back test
alter table public.catalog_products alter column provider set default 'cj';
alter table public.catalog_variants alter column provider set default 'cj';
alter table public.pipeline_items alter column provider set default 'cj';
alter table public.ai_requests alter column provider set default 'cj';


insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-w@example.com','',now(),now(),now()),
 ('b2000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-000000000000','authenticated','authenticated','bob-w@example.com','',now(),now(),now()),
 ('c3000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-000000000000','authenticated','authenticated','carol-w@example.com','',now(),now(),now()),
 ('d4000000-0000-0000-0000-0000000000d4','00000000-0000-0000-0000-000000000000','authenticated','authenticated','dave-w@example.com','',now(),now(),now());

create role cj_worker_w1 nologin in role sync_worker;
grant cj_worker_w1 to current_user with set true;
grant usage on schema extensions to cj_worker_w1;
alter role cj_worker_w1 set search_path = public, extensions;
update public.worker_nodes set status = 'offline';
-- now() is the same for the whole test; give queued jobs a real order (rolled back with everything else)
alter table public.sync_jobs alter column created_at set default clock_timestamp();
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('w-node-1', 'cj_worker_w1', 1);

create or replace function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_node() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); execute 'set local role cj_worker_w1'; end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); end $$;
create or replace function pg_temp.alice() returns void language sql as $$ select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1') $$;
create or replace function pg_temp.bob() returns void language sql as $$ select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2') $$;
create or replace function pg_temp.dave() returns void language sql as $$ select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4') $$;

create temp table ids (k text primary key, v uuid);
create temp table claims (k text primary key, job uuid, token uuid, conn uuid, kind text, params jsonb);
create temp table seen (k text primary key, v jsonb);
grant all on ids, claims, seen to public;
create or replace function pg_temp.id(k text) returns uuid language sql as $$ select v from ids where k = $1 $$;
create or replace function pg_temp.job(k text) returns uuid language sql as $$ select job from claims where k = $1 $$;
create or replace function pg_temp.tok(k text) returns uuid language sql as $$ select token from claims where k = $1 $$;
-- the request as the database holds it
create or replace function pg_temp.req(rid uuid) returns text language sql security definer as $$
  select status || ',' || charged_micro || ',' || coalesce(outcome, '-') from public.ai_requests where id = rid
$$;
create or replace function pg_temp.take(p text) returns void language plpgsql as $$
declare r record;
begin
  perform pg_temp.as_admin();
  update public.sync_jobs set run_after = now() - interval '1 second' where status = 'queued' and kind in ('ai_copy','validate');
  perform pg_temp.as_node();
  select * into r from public.claim_sync_job('w-test', 600);
  if r.job_id is not null then insert into claims values (p, r.job_id, r.claim_token, r.conn_id, r.job_kind, r.job_params); end if;
  perform pg_temp.as_admin();
end $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_node(), pg_temp.as_admin(), pg_temp.alice(), pg_temp.bob(), pg_temp.dave(),
  pg_temp.id(text), pg_temp.job(text), pg_temp.tok(text), pg_temp.req(uuid), pg_temp.take(text) to public;

-- alice owns W1 (bob member, dave viewer); carol owns W2
select pg_temp.alice();
insert into ids select 'w1', public.create_workspace('w-one');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'w2', public.create_workspace('w-two');
select pg_temp.as_admin();
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('w1'), 'b2000000-0000-0000-0000-0000000000b2', 'member'),
  (pg_temp.id('w1'), 'd4000000-0000-0000-0000-0000000000d4', 'viewer');
select pg_temp.alice();
insert into ids select 'cj', public.connection_connect(pg_temp.id('w1'), 'cj', 'CJ', 1::smallint, 'CJUser1@api@WRITINGKEYAAAAAAAAA1111');
select pg_temp.as_admin();
update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = pg_temp.id('cj');
insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash, hydrated_at, availability, supplier_name, weight_g, category_path, description_text)
select pg_temp.id('w1'), pg_temp.id('cj'), x.pid, x.title, repeat('a', 64), x.h, x.a, 'SECRETSUPPLIER', 320, 'Home > Lamps', 'SUPPLIERDESCRIPTION free shipping'
  from (values ('P1', '  Folding   Desk Lamp ', now(), 'active'), ('P2', 'Cable Clip', now(), 'active'), ('P3', 'Soap Dish', now(), 'active'),
               ('OFF', 'Gone Thing', now(), 'offline'), ('NOPIPE', 'Not Added', now(), 'active')) x(pid, title, h, a);
insert into public.catalog_variants (workspace_id, supplier_product_id, supplier_variant_id, sku, variant_key, sell_price, weight_g, length_mm, width_mm, height_mm) values
  (pg_temp.id('w1'), 'P1', 'V2', 'SECRETSKU-2', 'White', 4.50, 310, 125, 80, 40),
  (pg_temp.id('w1'), 'P1', 'V1', 'SECRETSKU-1', 'Black', 3.25, 300, 125, 80, 40);
insert into public.pipeline_items (workspace_id, supplier_product_id) select pg_temp.id('w1'), p from unnest(array['P1','P2','P3','OFF']) p;

-- ── shape and grants ──
select is((select bool_and(relrowsecurity) from pg_class where oid in ('public.ai_requests'::regclass, 'public.ai_drafts'::regclass, 'public.ai_settings'::regclass)), true, 'row-level security is on');
select ok(not has_table_privilege('authenticated', 'public.ai_drafts', 'INSERT,UPDATE,DELETE,TRUNCATE')
      and not has_table_privilege('authenticated', 'public.ai_requests', 'INSERT,UPDATE,DELETE,TRUNCATE')
      and not has_table_privilege('authenticated', 'public.ai_settings', 'SELECT,INSERT,UPDATE,DELETE'), 'nobody writes drafts, requests or limits directly');
select ok(not has_table_privilege('anon', 'public.ai_drafts', 'SELECT') and not has_table_privilege('anon', 'public.ai_requests', 'SELECT'), 'anon sees nothing');
select is((select count(*)::int from unnest(array['public.ai_copy_begin(uuid,uuid)','public.ai_copy_unsent(uuid,uuid)','public.ai_copy_not_billed(uuid,uuid,text)','public.ai_copy_finish(uuid,uuid,text,integer,integer,text,jsonb,jsonb)']) f, unnest(array['anon','authenticated','service_role']) r
            where has_function_privilege(r, f, 'EXECUTE')), 0, 'no web role can run the engine''s writing functions');
select ok(not has_function_privilege('sync_worker', 'public.ai_copy_request(uuid,text,text)', 'EXECUTE')
      and not has_function_privilege('sync_worker', 'public.ai_set_monthly_limit(uuid,integer)', 'EXECUTE')
      and not has_function_privilege('sync_worker', 'public.ai_draft_use(uuid,text,text,uuid,boolean)', 'EXECUTE'), 'the engine cannot ask, raise limits or approve');
select ok(not has_function_privilege('anon', 'public.ai_copy_request(uuid,text,text)', 'EXECUTE') and not has_function_privilege('anon', 'public.ai_usage(uuid)', 'EXECUTE'), 'anon cannot ask');

-- ── no key yet ──
select pg_temp.bob();
select throws_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P1')$$, '55000', 'ai_not_connected', 'without a Claude key there is nothing to ask');
select is(public.ai_usage(pg_temp.id('w1')) ->> 'connection', null, 'usage says there is no connection');
select is((public.ai_usage(pg_temp.id('w1')) ->> 'limitCents')::int, 1000, 'the default limit is $10');

select pg_temp.alice();
insert into ids select 'ai', public.connection_connect(pg_temp.id('w1'), 'anthropic', 'Claude', null, 'sk-ant-api03-WRITINGKEYAAAAAAAAAA7777');
select pg_temp.bob();
select throws_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P1')$$, '55000', 'ai_not_connected', 'nor while the key is still being checked');
select pg_temp.take('val');
select pg_temp.as_node();
select public.connection_mark_active(pg_temp.job('val'), pg_temp.tok('val'), null, null);
select public.complete_job(pg_temp.job('val'), pg_temp.tok('val'));

-- ── who may ask, and for what ──
select pg_temp.dave();
select throws_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P1')$$, '42501', null, 'a viewer cannot spend');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P1')$$, '42501', null, 'nor can another workspace');
select throws_ok($$select public.ai_usage(pg_temp.id('w1'))$$, '42501', null, 'nor see the spend');
select pg_temp.bob();
select throws_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'NOPIPE')$$, '55000', 'product_unavailable', 'only pipeline products');
select throws_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'OFF')$$, '55000', 'product_unavailable', 'and only sellable ones');

insert into ids select 'r1', public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P1');
select is(public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P1'), pg_temp.id('r1'), 'asking again while it waits returns the same request');
insert into ids select 'r2', public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P2');
select pg_temp.as_admin();
select is((select count(*)::int from public.sync_jobs where connection_id = pg_temp.id('ai') and kind = 'ai_copy' and status = 'queued'), 2, 'two products can wait, once each');
select is((select max_attempts::int || ',' || (params ->> 'product_id') from public.sync_jobs j join public.ai_requests r on r.job_id = j.id where r.id = pg_temp.id('r1')), '1,P1', 'one attempt, for that product');
select pg_temp.bob();
select is((public.ai_usage(pg_temp.id('w1')) ->> 'heldMicro')::int, 300000, 'both are held against the month');
select is((public.ai_usage(pg_temp.id('w1')) ->> 'usedMicro')::int, 0, 'nothing is spent yet');

-- ── the engine: claim, facts, send once ──
select pg_temp.as_admin();
update public.worker_nodes set status = 'draining' where label = 'w-node-1';
select pg_temp.take('draining');
select is((select count(*)::int from claims where k = 'draining'), 0, 'a draining engine does not take on a writing job');
update public.worker_nodes set status = 'online', assigned_accounts = 1 where label = 'w-node-1';
select pg_temp.take('j1');
select is((select kind || ',' || (params ->> 'product_id') || ',' || (params ->> '_provider') from claims where k = 'j1'), 'ai_copy,P1,anthropic', 'an engine with no free CJ slot still takes it');
select is((select assigned_accounts from public.worker_nodes where label = 'w-node-1'), 1, 'and takes no slot');
update public.worker_nodes set assigned_accounts = 0 where label = 'w-node-1';

select pg_temp.as_node();
select is(public.ai_read_key(pg_temp.job('j1'), pg_temp.tok('j1')), 'sk-ant-api03-WRITINGKEYAAAAAAAAAA7777', 'a writing job reads the key');
select throws_ok($$select public.ai_copy_begin(pg_temp.job('j1'), gen_random_uuid())$$, 'LEASE', 'lease_lost', 'only the holder of the lease');
insert into seen select 'b1', public.ai_copy_begin(pg_temp.job('j1'), pg_temp.tok('j1'));
select is((select v ->> 'state' from seen where k = 'b1'), 'go', 'cleared to send');
select is((select v -> 'facts' from seen where k = 'b1'),
          '{"title":"Folding Desk Lamp","category":"Home > Lamps","options":["Black","White"],"weightGrams":320,"sizeCm":[12.5,8,4]}'::jsonb,
          'Claude is given title, category, options, weight and size');
select ok((select v::text from seen where k = 'b1') !~ 'SECRET|SUPPLIER', 'and no SKU, supplier or supplier text');
select is((public.ai_copy_begin(pg_temp.job('j1'), pg_temp.tok('j1'))) ->> 'state', 'already_sent', 'a second go-ahead is never given');

-- Anthropic said "slow down": nothing billed, try later
select ok(public.ai_copy_unsent(pg_temp.job('j1'), pg_temp.tok('j1')), 'a refused send is taken back');
select is(public.fail_job(pg_temp.job('j1'), pg_temp.tok('j1'), 'rate_limit', 'slow down', true, 1, false), 'queued', 'a wait puts it back despite having one attempt');
select is(pg_temp.req(pg_temp.id('r1')), 'reserved,0,-', 'still held, still free');
select pg_temp.take('j1b');
select is((select job from claims where k = 'j1b'), pg_temp.job('j1'), 'the same job comes back');
select pg_temp.as_node();
select is((public.ai_copy_begin(pg_temp.job('j1b'), pg_temp.tok('j1b'))) ->> 'state', 'go', 'and may send');
select ok(public.ai_copy_finish(pg_temp.job('j1b'), pg_temp.tok('j1b'), 'ok', 900, 700, 'claude-sonnet-5-5', '{"title":"Draft one"}'::jsonb, '[]'::jsonb), 'the answer is recorded');
select ok(not public.ai_copy_finish(pg_temp.job('j1b'), pg_temp.tok('j1b'), 'ok', 900, 700, 'claude-sonnet-5-5', '{"title":"Again"}'::jsonb, '[]'::jsonb), 'only once');
select ok(public.complete_job(pg_temp.job('j1b'), pg_temp.tok('j1b')), 'job done');
select is(pg_temp.req(pg_temp.id('r1')), 'done,8800,ok', 'charged at $2 and $10 per million tokens');
select pg_temp.as_admin();
select is((select content ->> 'title' || ',' || in_exports::text from public.ai_drafts where supplier_product_id = 'P1'), 'Draft one,false', 'a draft, not used in exports');
select is((select count(*)::int from public.integration_events where kind = 'copy_written' and workspace_id = pg_temp.id('w1')), 1, 'on the activity record');

-- ── using a draft ──
select pg_temp.bob();
select is((select in_exports::text || ',' || stale::text from public.ai_copy_drafts(pg_temp.id('w1')) where supplier_product_id = 'P1'), 'false,false', 'listed, current');
select throws_ok($$select public.ai_draft_use(pg_temp.id('w1'), 'cj', 'P1', gen_random_uuid(), true)$$, '55000', 'draft_changed', 'only the text the person saw can be approved');
select pg_temp.dave();
select throws_ok($$select public.ai_draft_use(pg_temp.id('w1'), 'cj', 'P1', pg_temp.id('r1'), true)$$, '42501', null, 'a viewer cannot approve');
select is((select count(*)::int from public.ai_drafts), 1, 'but can read');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select is((select count(*)::int from public.ai_drafts) + (select count(*)::int from public.ai_requests) + (select count(*)::int from public.ai_copy_drafts(pg_temp.id('w1'))), 0, 'another workspace sees none of it');
select throws_ok($$select public.ai_draft_use(pg_temp.id('w1'), 'cj', 'P1', pg_temp.id('r1'), true)$$, '42501', null, 'and cannot approve');
select pg_temp.bob();
select lives_ok($$select public.ai_draft_use(pg_temp.id('w1'), 'cj', 'P1', pg_temp.id('r1'), true)$$, 'a member uses it');
select is((select in_exports from public.ai_drafts where supplier_product_id = 'P1'), true, 'now in exports');
select pg_temp.as_admin();
update public.catalog_products set weight_g = 999 where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1';
select pg_temp.bob();
select is((select stale from public.ai_copy_drafts(pg_temp.id('w1')) where supplier_product_id = 'P1'), true, 'a changed weight makes the draft out of date');
select lives_ok($$select public.ai_draft_use(pg_temp.id('w1'), 'cj', 'P1', pg_temp.id('r1'), false)$$, 'it can be taken out of exports');
select throws_ok($$select public.ai_draft_use(pg_temp.id('w1'), 'cj', 'P1', pg_temp.id('r1'), true)$$, '55000', 'draft_stale', 'and not put back while out of date');
select pg_temp.as_admin();
update public.catalog_products set weight_g = 320, supplier_name = 'Someone else' where workspace_id = pg_temp.id('w1') and supplier_product_id = 'P1';
select pg_temp.bob();
select is((select stale from public.ai_copy_drafts(pg_temp.id('w1')) where supplier_product_id = 'P1'), false, 'changes Claude never saw do not');
select public.ai_draft_use(pg_temp.id('w1'), 'cj', 'P1', pg_temp.id('r1'), true);

-- a new draft starts unapproved; a flagged one can never be approved
insert into ids select 'r3', public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P1');
select pg_temp.as_admin();
select is((select in_exports from public.ai_drafts where supplier_product_id = 'P1'), true, 'asking again leaves the approved copy in place until the new one arrives');
select pg_temp.take('j2');
select is((select params ->> 'product_id' from claims where k = 'j2'), 'P2', 'oldest first');
-- ── P2: sent, then the engine gives up without knowing ──
select pg_temp.as_node();
select public.ai_copy_begin(pg_temp.job('j2'), pg_temp.tok('j2'));
select is(public.fail_job(pg_temp.job('j2'), pg_temp.tok('j2'), 'no_answer', 'cut off', false, null, true), 'failed', 'cut off after sending');
select is(pg_temp.req(pg_temp.id('r2')), 'unknown,150000,no_answer', 'counted at the most it could have cost');

select pg_temp.take('j3');
select pg_temp.as_node();
select public.ai_copy_begin(pg_temp.job('j3'), pg_temp.tok('j3'));
select ok(public.ai_copy_finish(pg_temp.job('j3'), pg_temp.tok('j3'), 'ok', 800, 600, 'claude-sonnet-5-5', '{"title":"Draft two"}'::jsonb, '[{"code":"shipping","field":"title"}]'::jsonb), 'a draft with a warning');
select public.complete_job(pg_temp.job('j3'), pg_temp.tok('j3'));
select pg_temp.bob();
select is((select in_exports::text || ',' || (content ->> 'title') from public.ai_drafts where supplier_product_id = 'P1'), 'false,Draft two', 'it replaces the old draft, unapproved');
select throws_ok($$select public.ai_draft_use(pg_temp.id('w1'), 'cj', 'P1', pg_temp.id('r1'), true)$$, '55000', 'draft_changed', 'the old approval cannot be replayed');
select throws_ok($$select public.ai_draft_use(pg_temp.id('w1'), 'cj', 'P1', pg_temp.id('r3'), true)$$, '55000', 'draft_flagged', 'a flagged draft cannot be exported');
select pg_temp.as_admin();
select throws_ok($$update public.ai_drafts set in_exports = true where supplier_product_id = 'P1'$$, '23514', null, 'not even by the database owner');

-- ── answered without a usable draft ──
select pg_temp.bob();
insert into ids select 'r4', public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P3');
select pg_temp.take('j4');
select pg_temp.as_node();
select public.ai_copy_begin(pg_temp.job('j4'), pg_temp.tok('j4'));
select public.ai_copy_finish(pg_temp.job('j4'), pg_temp.tok('j4'), 'refused', 500, 3, 'claude-sonnet-5-5', null, null);
select public.fail_job(pg_temp.job('j4'), pg_temp.tok('j4'), 'refused', 'declined', false, null, true);
select is(pg_temp.req(pg_temp.id('r4')), 'failed,1030,refused', 'what it did cost is recorded');
select pg_temp.as_admin();
select is((select count(*)::int from public.ai_drafts where supplier_product_id = 'P3'), 0, 'no draft');

-- ── never sent twice: engine shuts down mid-call, the job comes back ──
select pg_temp.bob();
insert into ids select 'r5', public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P3');
select pg_temp.take('j5');
select pg_temp.as_node();
select public.ai_copy_begin(pg_temp.job('j5'), pg_temp.tok('j5'));
select public.release_job(pg_temp.job('j5'), pg_temp.tok('j5'), 0);
select is(pg_temp.req(pg_temp.id('r5')), 'sent,0,-', 'released while waiting for the answer');
select pg_temp.take('j5b');
select pg_temp.as_node();
select is((public.ai_copy_begin(pg_temp.job('j5b'), pg_temp.tok('j5b'))) ->> 'state', 'already_sent', 'the next engine is told not to send');
select public.fail_job(pg_temp.job('j5b'), pg_temp.tok('j5b'), 'interrupted', 'x', false, null, true);
select is(pg_temp.req(pg_temp.id('r5')), 'unknown,150000,interrupted', 'counted in full');

-- ── the engine dies: the reaper must not run it again ──
select pg_temp.bob();
insert into ids select 'r6', public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P3');
select pg_temp.take('j6');
select pg_temp.as_node();
select public.ai_copy_begin(pg_temp.job('j6'), pg_temp.tok('j6'));
select pg_temp.as_admin();
update public.sync_jobs set lease_expires_at = now() - interval '1 second' where id = pg_temp.job('j6');
select pg_temp.as_node();
select public.reap_expired_leases();
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = pg_temp.job('j6')), 'failed', 'the job is failed, not requeued');
select is(pg_temp.req(pg_temp.id('r6')), 'unknown,150000,lease_expired', 'and counted in full');

-- ── removed from the pipeline before sending: free ──
select pg_temp.bob();
insert into ids select 'r7', public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P3');
select public.pipeline_set(pg_temp.id('w1'), 'cj', array['P3'], false);
select pg_temp.take('j7');
select pg_temp.as_node();
select is((public.ai_copy_begin(pg_temp.job('j7'), pg_temp.tok('j7'))) ->> 'state', 'gone', 'nothing is sent');
select public.complete_job(pg_temp.job('j7'), pg_temp.tok('j7'));
select is(pg_temp.req(pg_temp.id('r7')), 'failed,0,not_sent', 'and nothing charged');

-- ── a rejected key stops the others waiting ──
select pg_temp.bob();
insert into ids select 'r8', public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P1');
insert into ids select 'r9', public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P2');
select pg_temp.take('j8');
select pg_temp.as_node();
select public.ai_copy_begin(pg_temp.job('j8'), pg_temp.tok('j8'));
select ok(public.ai_copy_not_billed(pg_temp.job('j8'), pg_temp.tok('j8'), 'invalid_credentials'), 'rejected: nothing billed');
select is(pg_temp.req(pg_temp.id('r8')), 'failed,0,invalid_credentials', 'recorded');
select is(pg_temp.req(pg_temp.id('r9')), 'cancelled,0,not_sent', 'the waiting one is withdrawn, free');
select public.fail_job(pg_temp.job('j8'), pg_temp.tok('j8'), 'invalid_credentials', 'x', false, null, true);

-- ── superseded while Claude was writing: the cost stays, the draft does not ──
select pg_temp.bob();
insert into ids select 'r10', public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P2');
select pg_temp.take('j10');
select pg_temp.as_node();
select public.ai_copy_begin(pg_temp.job('j10'), pg_temp.tok('j10'));
select pg_temp.alice();
select public.connection_store_secret(pg_temp.id('ai'), 'sk-ant-api03-REPLACEMENTAAAAAAAAAA8888');
select pg_temp.as_node();
select ok(public.ai_copy_finish(pg_temp.job('j10'), pg_temp.tok('j10'), 'ok', 100, 100, 'claude-sonnet-5-5', '{"title":"Late"}'::jsonb, '[]'::jsonb), 'the cost is still recorded');
select is(pg_temp.req(pg_temp.id('r10')), 'failed,1200,ok', 'at its real size');
select pg_temp.as_admin();
select is((select count(*)::int from public.ai_drafts where supplier_product_id = 'P2'), 0, 'but no draft is kept from the replaced key');
select pg_temp.as_node();
select public.fail_job(pg_temp.job('j10'), pg_temp.tok('j10'), 'cancelled', 'x', false, null, true);
select pg_temp.as_admin();
update public.connections set status = 'active' where id = pg_temp.id('ai');
update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = pg_temp.id('ai') and status = 'queued';

-- ── monthly limit ──
select pg_temp.bob();
select throws_ok($$select public.ai_set_monthly_limit(pg_temp.id('w1'), 5000)$$, '42501', null, 'a member cannot change the limit');
select pg_temp.alice();
select throws_ok($$select public.ai_set_monthly_limit(pg_temp.id('w1'), 10001)$$, '22023', null, 'at most $100');
select throws_ok($$select public.ai_set_monthly_limit(pg_temp.id('w1'), -1)$$, '22023', null, 'never negative');
select lives_ok($$select public.ai_set_monthly_limit(pg_temp.id('w1'), 0)$$, 'an admin sets it to zero');
select pg_temp.bob();
select throws_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P2')$$, '54000', 'ai_month_limit', 'zero stops writing');
select pg_temp.as_admin();
delete from public.ai_requests where workspace_id = pg_temp.id('w1');
select pg_temp.alice();
select public.ai_set_monthly_limit(pg_temp.id('w1'), 30);   -- $0.30: two requests may be held at $0.15 each
select pg_temp.bob();
insert into ids select 'l1', public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P1');
select lives_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P2')$$, 'two fit exactly');
select pg_temp.as_admin();
insert into public.pipeline_items (workspace_id, supplier_product_id) values (pg_temp.id('w1'), 'P3');
select pg_temp.bob();
select throws_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P3')$$, '54000', 'ai_month_limit', 'what is held counts: a third does not');
select pg_temp.as_admin();
update public.ai_requests set created_at = public._ai_month_start() - interval '1 second' where workspace_id = pg_temp.id('w1');
select pg_temp.bob();
select is((public.ai_usage(pg_temp.id('w1')) ->> 'heldMicro')::int, 0, 'last month does not count');
select lives_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P3')$$, 'so it can be asked');

-- ── 20 an hour ──
select pg_temp.as_admin();
update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = pg_temp.id('ai') and status = 'queued';
delete from public.ai_requests where workspace_id = pg_temp.id('w1');
select pg_temp.alice();
select public.ai_set_monthly_limit(pg_temp.id('w1'), 10000);
select pg_temp.as_admin();
insert into public.ai_requests (workspace_id, connection_id, supplier_product_id, status, reserved_micro)
  select pg_temp.id('w1'), pg_temp.id('ai'), 'H' || g, case when g <= 18 then 'done' when g = 19 then 'unknown' else 'cancelled' end, 150000 from generate_series(1, 25) g;
select pg_temp.bob();
select is((public.ai_usage(pg_temp.id('w1')) ->> 'hourUsed')::int, 19, 'withdrawn ones that were never sent do not count');
select lives_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P1')$$, 'the twentieth');
select throws_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P2')$$, '54000', 'ai_hour_cap', 'the twenty-first is refused');
select pg_temp.as_admin();
update public.ai_requests set created_at = now() - interval '61 minutes' where workspace_id = pg_temp.id('w1') and supplier_product_id like 'H%';
select pg_temp.bob();
select lives_ok($$select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P2')$$, 'an hour later there is room');

-- ── removing the connection ──
select pg_temp.alice();
select public.connection_request_disconnect(pg_temp.id('ai'));
select pg_temp.as_admin();
select is((select count(*)::int from public.ai_requests where workspace_id = pg_temp.id('w1') and status in ('reserved','sent')), 0, 'disconnecting leaves nothing held');
select ok((select count(*) from public.ai_drafts where workspace_id = pg_temp.id('w1')) = 1, 'drafts already written stay');

-- ── deleting the workspace with a writing job waiting ──
select pg_temp.alice();
insert into ids select 'ai2', public.connection_connect(pg_temp.id('w1'), 'anthropic', 'Claude', null, 'sk-ant-api03-THIRDKEYAAAAAAAAAAAAA9999');
select pg_temp.as_admin();
update public.connections set status = 'active' where id = pg_temp.id('ai2');
select pg_temp.bob();
select public.ai_copy_request(pg_temp.id('w1'), 'cj', 'P2');
select pg_temp.as_admin();
select lives_ok($$delete from public.workspaces where id = pg_temp.id('w1')$$, 'the workspace can be deleted');
select is((select count(*)::int from public.ai_requests) + (select count(*)::int from public.ai_drafts) + (select count(*)::int from public.ai_settings), 0, 'and everything about writing goes with it');

select * from finish();
rollback;
