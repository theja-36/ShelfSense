-- S8a: connecting an Anthropic key. Who may connect it, which engine call may read it, that it takes no CJ account slot,
-- that removing it leaves CJ alone, and that nobody but the engine can label copy as Claude's.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- fixtures below are all CJ rows; the column has no default outside this rolled-back test
alter table public.catalog_products alter column provider set default 'cj';
alter table public.catalog_tracked alter column provider set default 'cj';
alter table public.saved_searches alter column provider set default 'cj';


insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-ai@example.com','',now(),now(),now()),
 ('b2000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-000000000000','authenticated','authenticated','bob-ai@example.com','',now(),now(),now()),
 ('c3000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-000000000000','authenticated','authenticated','carol-ai@example.com','',now(),now(),now()),
 ('d4000000-0000-0000-0000-0000000000d4','00000000-0000-0000-0000-000000000000','authenticated','authenticated','dave-ai@example.com','',now(),now(),now());

create role cj_worker_ai1 nologin in role sync_worker;
create role cj_worker_ai2 nologin in role sync_worker;
grant cj_worker_ai1, cj_worker_ai2 to current_user with set true;
grant usage on schema extensions to cj_worker_ai1, cj_worker_ai2;
alter role cj_worker_ai1 set search_path = public, extensions;
update public.worker_nodes set status = 'offline';
-- one CJ account slot, so that "no slot needed" is visible
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('ai-node-1', 'cj_worker_ai1', 1), ('ai-node-2', 'cj_worker_ai2', 5);
update public.worker_nodes set status = 'offline' where label = 'ai-node-2';

create or replace function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_node(r text default 'cj_worker_ai1') returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); execute 'set local role ' || quote_ident(r); end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); end $$;
create or replace function pg_temp.alice() returns void language sql as $$ select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1') $$;

create temp table ids (k text primary key, v uuid);
create temp table claims (k text primary key, job uuid, token uuid, conn uuid, kind text, params jsonb);
grant all on ids, claims to public;
create or replace function pg_temp.id(k text) returns uuid language sql as $$ select v from ids where k = $1 $$;
create or replace function pg_temp.slots() returns int language sql security definer as $$ select assigned_accounts from public.worker_nodes where label = 'ai-node-1' $$;
create or replace function pg_temp.take(p text, p_node text default 'cj_worker_ai1') returns void language plpgsql as $$
declare r record;
begin
  perform pg_temp.as_node(p_node);
  select * into r from public.claim_sync_job('ai-test', 600);
  if r.job_id is not null then insert into claims values (p, r.job_id, r.claim_token, r.conn_id, r.job_kind, r.job_params); end if;
  perform pg_temp.as_admin();
end $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_node(text), pg_temp.as_admin(), pg_temp.alice(), pg_temp.id(text), pg_temp.slots() to public;

-- alice owns W1 (bob member, dave viewer); carol owns W2
select pg_temp.alice();
insert into ids select 'w1', public.create_workspace('ai-one');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'w2', public.create_workspace('ai-two');
select pg_temp.as_admin();
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('w1'), 'b2000000-0000-0000-0000-0000000000b2', 'member'),
  (pg_temp.id('w1'), 'd4000000-0000-0000-0000-0000000000d4', 'viewer');

-- ── who may connect ──
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'anthropic', 'x', 1::smallint, 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAA1111')$$, '42501', null, 'a plain member cannot connect a key');
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'anthropic', 'x', 1::smallint, 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAA1111')$$, '42501', null, 'a viewer cannot connect a key');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'anthropic', 'x', 1::smallint, 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAA1111')$$, '42501', null, 'an admin of another workspace cannot connect a key');

-- ── only the right kind of key, into the right form ──
select pg_temp.alice();
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'anthropic', 'x', null, 'CJUser1@api@NOTANANTHROPICKEY000000')$$, '22023', 'wrong_key_type', 'a CJ key is refused as an Anthropic key');
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'anthropic', 'x', null, 'sk-ant-admin01-AAAAAAAAAAAAAAAAAAAA')$$, '22023', 'wrong_key_type', 'an admin key is refused');
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'anthropic', 'x', null, 'sk-ant-oat01-AAAAAAAAAAAAAAAAAAAAAA')$$, '22023', 'wrong_key_type', 'a sign-in token is refused');
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'cj', 'x', 1::smallint, 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAA1111')$$, '22023', 'wrong_key_type', 'an Anthropic key is refused as a CJ key');
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'cj', 'x', 1::smallint, 'SK-ANT-API03-AAAAAAAAAAAAAAAAAAAA1111')$$, '22023', 'wrong_key_type', 'an Anthropic key in capitals is refused as a CJ key too');
select pg_temp.as_admin();
select is((select count(*)::int from public.connections where workspace_id = pg_temp.id('w1')), 0, 'a refused key leaves no connection behind');
select is((select count(*)::int from vault.secrets where description = 'arcatic anthropic api key'), 0, 'and no key in the vault');

-- ── connect: W1 gets CJ first (taking the only slot), then Anthropic ──
select pg_temp.alice();
insert into ids select 'cj', public.connection_connect(pg_temp.id('w1'), 'cj', 'CJ', 1::smallint, 'CJUser1@api@SLOTHOLDERAAAAAAAAAAAA1111');
select pg_temp.as_admin();
update public.sync_jobs set run_after = now() - interval '2 hours' where connection_id = pg_temp.id('cj');
select pg_temp.take('cj');
select is((select conn from claims where k = 'cj'), pg_temp.id('cj'), 'the CJ check is claimed first');
select is((select params from claims where k = 'cj'), '{"_provider": "cj"}'::jsonb, 'a job says which provider it is for');
select is(pg_temp.slots(), 1, 'the CJ connection takes the only slot');

select pg_temp.alice();
insert into ids select 'ai', public.connection_connect(pg_temp.id('w1'), 'anthropic', 'Claude', null, 'sk-ant-api03-FIRSTKEYAAAAAAAAAAAA7777');
select pg_temp.as_admin();
select is((select status || ',' || key_hint || ',' || provider from public.connections where id = pg_temp.id('ai')), 'verifying,••••7777,anthropic', 'connected: being checked, last four characters shown');
select is((select count(*)::int from public.sync_jobs where connection_id = pg_temp.id('ai') and kind = 'validate' and status = 'queued'), 1, 'exactly one check is queued');
select pg_temp.alice();
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'anthropic', 'second', null, 'sk-ant-api03-SECONDKEYAAAAAAAAAA8888')$$, '23505', 'connection_conflict', 'one Anthropic connection per workspace');
select pg_temp.as_admin();

-- ── claim: no slot, no assignment ──
select pg_temp.take('ai-offline', 'cj_worker_ai2');
select is((select count(*)::int from claims where k = 'ai-offline'), 0, 'an offline engine does not pick it up');
update public.worker_nodes set status = 'draining' where label = 'ai-node-2';
select pg_temp.take('ai-draining', 'cj_worker_ai2');
select is((select count(*)::int from claims where k = 'ai-draining'), 0, 'nor does one that is being drained');
update public.worker_nodes set status = 'offline' where label = 'ai-node-2';

select pg_temp.take('ai');
select is((select conn from claims where k = 'ai'), pg_temp.id('ai'), 'a full engine still checks an Anthropic key');
select is((select params ->> '_provider' from claims where k = 'ai'), 'anthropic', 'the engine is told this is not a CJ job');
select is((select params from public.sync_jobs where id = (select job from claims where k = 'ai')), '{}'::jsonb, 'the marker is not stored');
select is(pg_temp.slots(), 1, 'no slot was taken');
select is((select worker_node_id from public.connection_private where connection_id = pg_temp.id('ai')), null, 'the connection is not tied to an engine');

-- ── who can read the key ──
select pg_temp.as_node();
select is(public.ai_read_key((select job from claims where k = 'ai'), (select token from claims where k = 'ai')), 'sk-ant-api03-FIRSTKEYAAAAAAAAAAAA7777', 'the engine running the check reads the key');
select throws_ok($$select public.ai_read_key((select job from claims where k = 'ai'), gen_random_uuid())$$, 'LEASE', 'lease_lost', 'a wrong lease token reads nothing');
select throws_ok($$select public.ai_read_key((select job from claims where k = 'cj'), (select token from claims where k = 'cj'))$$, '42501', 'wrong_provider', 'a CJ job cannot be used to read through the Anthropic reader');
select throws_ok($$select public.connection_read_secret(pg_temp.id('ai'), 'api_key')$$, '42501', 'not_assigned', 'the CJ reader refuses an Anthropic connection');
select throws_ok($$select public.connection_assign_node(pg_temp.id('ai'), (select node_id from public.worker_heartbeat('t')))$$, '42501', 'wrong_provider', 'an Anthropic connection cannot be tied to an engine');
select pg_temp.as_node('cj_worker_ai2');
select throws_ok($$select public.ai_read_key((select job from claims where k = 'ai'), (select token from claims where k = 'ai'))$$, 'LEASE', 'lease_lost', 'another engine cannot use the first engine''s lease');
select pg_temp.as_admin();
-- even if someone tied it to the engine by hand, the CJ reader still refuses
update public.connection_private set worker_node_id = (select id from public.worker_nodes where label = 'ai-node-1') where connection_id = pg_temp.id('ai');
select pg_temp.as_node();
select throws_ok($$select public.connection_read_secret(pg_temp.id('ai'), 'api_key')$$, '42501', 'not_assigned', 'the CJ reader checks the provider, not just the assignment');
select pg_temp.as_admin();
update public.connection_private set worker_node_id = null where connection_id = pg_temp.id('ai');
select ok(not has_function_privilege('authenticated', 'public.ai_read_key(uuid,uuid)', 'EXECUTE')
      and not has_function_privilege('anon', 'public.ai_read_key(uuid,uuid)', 'EXECUTE')
      and not has_function_privilege('service_role', 'public.ai_read_key(uuid,uuid)', 'EXECUTE'), 'no web role can run the key reader');
select ok(has_function_privilege('sync_worker', 'public.ai_read_key(uuid,uuid)', 'EXECUTE'), 'the engine role can');
select is((select count(*)::int from public.integration_events where connection_id = pg_temp.id('ai') and kind = 'secret_read' and visibility = 'admin'), 1, 'the one successful read is on record, for admins');

-- a job of another kind on the same connection cannot read the key
update public.sync_jobs set kind = 'hydrate' where id = (select job from claims where k = 'ai');
select pg_temp.as_node();
select throws_ok($$select public.ai_read_key((select job from claims where k = 'ai'), (select token from claims where k = 'ai'))$$, '42501', 'wrong_provider', 'only a key check may read the key');
select pg_temp.as_admin();
update public.sync_jobs set kind = 'validate' where id = (select job from claims where k = 'ai');

-- ── the check succeeds; replacing the key ──
select pg_temp.as_node();
select lives_ok($$select public.connection_mark_active((select job from claims where k = 'ai'), (select token from claims where k = 'ai'), null, null)$$, 'the engine marks it connected');
select ok(public.complete_job((select job from claims where k = 'ai'), (select token from claims where k = 'ai')), 'and finishes the check');
select pg_temp.as_admin();
select is((select status from public.connections where id = pg_temp.id('ai')), 'active', 'connected');
select pg_temp.alice();
select throws_ok($$select public.connection_store_secret(pg_temp.id('ai'), 'CJUser1@api@NOTANANTHROPICKEY000000')$$, '22023', 'wrong_key_type', 'replacing it with a CJ key is refused');
select throws_ok($$select public.connection_store_secret(pg_temp.id('cj'), 'sk-ant-api03-AAAAAAAAAAAAAAAAAAAA1111')$$, '22023', 'wrong_key_type', 'and the CJ key cannot be replaced by an Anthropic one');
select pg_temp.as_admin();
select is((select decrypted_secret from vault.decrypted_secrets d join public.connection_secrets s on s.vault_secret_id = d.id where s.connection_id = pg_temp.id('ai')), 'sk-ant-api03-FIRSTKEYAAAAAAAAAAAA7777', 'the old key is still in place after a refusal');
select pg_temp.alice();
select lives_ok($$select public.connection_store_secret(pg_temp.id('ai'), 'sk-ant-api03-NEWKEYAAAAAAAAAAAAAA9999')$$, 'an admin replaces the key');
select pg_temp.as_admin();
select is((select count(*)::int from vault.decrypted_secrets where decrypted_secret = 'sk-ant-api03-FIRSTKEYAAAAAAAAAAAA7777'), 0, 'the old key is deleted');
select is((select status || ',' || key_hint from public.connections where id = pg_temp.id('ai')), 'verifying,••••9999', 'and the new one is being checked');

-- ── disconnecting Anthropic leaves CJ alone ──
insert into public.catalog_products (workspace_id, connection_id, supplier_product_id, title, raw_hash)
  select pg_temp.id('w1'), pg_temp.id('cj'), p, 'Thing ' || p, encode(sha256(convert_to(p, 'UTF8')), 'hex') from unnest(array['AI-P1','AI-P2']) p;
insert into public.catalog_tracked (workspace_id, supplier_product_id, active, subscribed, subscribed_at) values
  (pg_temp.id('w1'), 'AI-P1', true, true, now()), (pg_temp.id('w1'), 'AI-P2', false, true, now());
insert into public.saved_searches (workspace_id, name, params, every_hours, next_run_at) values (pg_temp.id('w1'), 'Lamps', '{"maxPages":1}', 24, now() + interval '1 day');
select pg_temp.take('ai-2');
select is((select conn from claims where k = 'ai-2'), pg_temp.id('ai'), 'the new key''s check is running');
select pg_temp.alice();
select lives_ok($$select public.connection_request_disconnect(pg_temp.id('ai'))$$, 'an admin disconnects');
select pg_temp.as_admin();
select is((select status || ',' || coalesce(key_hint, '-') from public.connections where id = pg_temp.id('ai')), 'disconnected,-', 'disconnected, no hint left');
select is((select count(*)::int from vault.decrypted_secrets where decrypted_secret like 'sk-ant-api03-%AAAAAAAAAAAA%9999'), 0, 'the key is deleted from the vault');
select pg_temp.as_node();
select throws_ok($$select public.ai_read_key((select job from claims where k = 'ai-2'), (select token from claims where k = 'ai-2'))$$, 'LEASE', 'job_cancelled', 'the check that was running can no longer read anything');
select pg_temp.as_admin();
select is((select count(*)::int from public.catalog_tracked where workspace_id = pg_temp.id('w1')), 2, 'CJ tracking rows are untouched');
select is((select bool_and(subscribed) from public.catalog_tracked where workspace_id = pg_temp.id('w1')), true, 'CJ alert subscriptions are untouched');
select is((select every_hours::int from public.saved_searches where workspace_id = pg_temp.id('w1')), 24, 'search schedules are untouched');
select is(pg_temp.slots(), 1, 'the CJ slot is still held');

-- removing CJ still cleans up, as before
select pg_temp.alice();
select lives_ok($$select public.connection_request_disconnect(pg_temp.id('cj'))$$, 'disconnecting CJ');
select pg_temp.as_admin();
select is((select count(*)::int || ',' || bool_or(subscribed)::text from public.catalog_tracked where workspace_id = pg_temp.id('w1')), '1,false', 'removing CJ still resets its subscriptions');
select is((select every_hours::int from public.saved_searches where workspace_id = pg_temp.id('w1')), null, 'and its search schedules');
select is(pg_temp.slots(), 0, 'and frees the slot');

-- ── deleting a workspace with an Anthropic connection ──
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'ai-w2', public.connection_connect(pg_temp.id('w2'), 'anthropic', 'Claude', null, 'sk-ant-api03-WORKSPACETWOAAAAAAAA2222');
select pg_temp.as_admin();
select pg_temp.take('w2');
update public.worker_nodes set assigned_accounts = 1 where label = 'ai-node-1';
delete from public.workspaces where id = pg_temp.id('w2');
select is(pg_temp.slots(), 1, 'deleting it frees no slot it never took');
select is((select count(*)::int from vault.decrypted_secrets where decrypted_secret = 'sk-ant-api03-WORKSPACETWOAAAAAAAA2222'), 0, 'and its key is deleted');
update public.worker_nodes set assigned_accounts = 0 where label = 'ai-node-1';

-- ── only the engine may say Claude wrote something ──
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select lives_ok($$insert into public.enrichments (workspace_id, product_id, data, source) values (pg_temp.id('w1'), 'p1', '{"source":"template","x":1}', 'template')$$, 'a member saves template copy');
select lives_ok($$insert into public.enrichments (workspace_id, product_id, data, source) values (pg_temp.id('w1'), 'p1', '{"source":"template","x":2}', 'template') on conflict (workspace_id, product_id) do update set data = excluded.data, source = excluded.source$$, 'and saves it again the way the app does');
select throws_ok($$insert into public.enrichments (workspace_id, product_id, data, source) values (pg_temp.id('w1'), 'p2', '{"source":"claude"}', 'claude')$$, '42501', null, 'a member cannot save a row marked Claude');
select throws_ok($$insert into public.enrichments (workspace_id, product_id, data, source) values (pg_temp.id('w1'), 'p3', '{"source":"claude"}', 'template')$$, '42501', null, 'nor hide the mark inside the saved copy');
select throws_ok($$insert into public.enrichments (workspace_id, product_id, data, source, model) values (pg_temp.id('w1'), 'p4', '{}', 'template', 'claude-opus-5-5')$$, '42501', null, 'nor name a model');
select throws_ok($$insert into public.enrichments (workspace_id, product_id, data, source) values (pg_temp.id('w1'), 'p5', '{"model":"claude-opus-5-5"}', 'template')$$, '42501', null, 'nor name a model inside the copy');
select throws_ok($$update public.enrichments set source = 'claude' where workspace_id = pg_temp.id('w1') and product_id = 'p1'$$, '42501', null, 'nor relabel a saved row');
select throws_ok($$update public.enrichments set data = '{"source":"claude"}' where workspace_id = pg_temp.id('w1') and product_id = 'p1'$$, '42501', null, 'nor relabel its contents');
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$insert into public.enrichments (workspace_id, product_id, data, source) values (pg_temp.id('w1'), 'p6', '{}', 'template')$$, '42501', null, 'a viewer still saves nothing');
select pg_temp.as_admin();

select * from finish();
rollback;
