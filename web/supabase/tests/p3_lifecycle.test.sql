-- Phase 3 / S3: connection lifecycle — atomic connect, rotate, re-verify, disconnect.
begin;
create extension if not exists pgtap with schema extensions;
select plan(61);

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-l@example.com','',now(),now(),now()),
 ('b2000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-000000000000','authenticated','authenticated','bob-l@example.com','',now(),now(),now()),
 ('c3000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-000000000000','authenticated','authenticated','carol-l@example.com','',now(),now(),now()),
 ('d4000000-0000-0000-0000-0000000000d4','00000000-0000-0000-0000-000000000000','authenticated','authenticated','dave-l@example.com','',now(),now(),now());

create role cj_worker_l1 nologin in role sync_worker;
grant cj_worker_l1 to current_user with set true;
grant usage on schema extensions to cj_worker_l1;
alter role cj_worker_l1 set search_path = public, extensions;
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('l-node-1', 'cj_worker_l1', 10);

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
create temp table tok (k text primary key, job uuid, token uuid);
grant all on ids, tok to public;
create or replace function pg_temp.id(k text) returns uuid language sql as $$ select v from ids where k = $1 $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_node(text), pg_temp.as_admin(), pg_temp.id(text) to public;

-- alice owns W1, bob is a plain member of W1, carol owns W2, dave is a viewer of W1
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'w1', public.create_workspace('l-one');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'w2', public.create_workspace('l-two');
select pg_temp.as_admin();
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('w1'), 'b2000000-0000-0000-0000-0000000000b2', 'member'),
  (pg_temp.id('w1'), 'd4000000-0000-0000-0000-0000000000d4', 'viewer');

-- ── connect (atomic) ──
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'c1', public.connection_connect(pg_temp.id('w1'), 'cj', 'My CJ', 1::smallint, 'CJUser1@api@LIFECYCLEKEYAAAAAAAA1111');
select pg_temp.as_admin();
select is((select status || ',' || key_hint from public.connections where id = pg_temp.id('c1')), 'verifying,••••1111', 'connect: connection is verifying with a last-4 hint');
select is((select count(*)::int from public.connection_secrets where connection_id = pg_temp.id('c1') and kind = 'api_key'), 1, 'connect: the key is stored');
select is((select count(*)::int from public.sync_jobs where connection_id = pg_temp.id('c1') and kind = 'validate' and status = 'queued'), 1, 'connect: exactly one validation is queued');
select is((select count(*)::int from public.integration_events where connection_id = pg_temp.id('c1') and kind in ('connect_requested','secret_stored')), 2, 'connect: audit events recorded');

select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'cj', 'x', 1::smallint, 'CJUser2@api@LIFECYCLEKEYBBBBBBBB2222')$$, '42501', null, 'connect: a plain member is refused');
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'cj', 'x', 1::smallint, 'CJUser2@api@LIFECYCLEKEYBBBBBBBB2222')$$, '42501', null, 'connect: a viewer is refused');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'cj', 'x', 1::smallint, 'CJUser2@api@LIFECYCLEKEYBBBBBBBB2222')$$, '42501', null, 'connect: an admin of ANOTHER workspace is refused');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$select public.connection_connect(pg_temp.id('w1'), 'cj', 'dup', 1::smallint, 'CJUser3@api@LIFECYCLEKEYCCCCCCCC3333')$$, '23505', 'connection_conflict', 'connect: a second live CJ connection is refused with a generic conflict');
select throws_ok($$select public.connection_connect(pg_temp.id('w2'), 'anthropic', 'x', 1::smallint, 'sk-ant-api03-LIFECYCLEKEYDDDDDDDD4444')$$, '42501', null, 'connect: cannot connect into another workspace even with a valid provider');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.connection_connect(pg_temp.id('w2'), 'openai', 'x', 1::smallint, 'sk-ant-api03-LIFECYCLEKEYDDDDDDDD4444')$$, '22023', 'provider not available', 'connect: an unknown provider is refused');
select throws_ok($$select public.connection_connect(pg_temp.id('w2'), 'cj', 'bad', 1::smallint, 'has whitespace in the key 12345678')$$, '22023', 'invalid secret format', 'connect: a malformed key is refused');
select throws_ok($$select public.connection_connect(pg_temp.id('w2'), 'cj', 'short', 1::smallint, 'tooshort')$$, '22023', 'invalid secret format', 'connect: a too-short key is refused');
select pg_temp.as_admin();
select is((select count(*)::int from public.connections where workspace_id = pg_temp.id('w2')), 0, 'connect is atomic: a refused key leaves NO orphan connection behind');

-- ── grants ──
select ok(has_function_privilege('authenticated', 'public.connection_connect(uuid,text,text,smallint,text)', 'EXECUTE')
      and has_function_privilege('authenticated', 'public.connection_request_disconnect(uuid)', 'EXECUTE')
      and has_function_privilege('authenticated', 'public.connection_request_validation(uuid)', 'EXECUTE'), 'authenticated can call the three lifecycle functions');
select ok(not has_function_privilege('anon', 'public.connection_connect(uuid,text,text,smallint,text)', 'EXECUTE')
      and not has_function_privilege('anon', 'public.connection_request_disconnect(uuid)', 'EXECUTE')
      and not has_function_privilege('anon', 'public.connection_request_validation(uuid)', 'EXECUTE'), 'anon cannot call any of them');
select ok(not has_function_privilege('authenticated', 'public._connection_wipe(uuid,uuid,text)', 'EXECUTE')
      and not has_function_privilege('cj_worker_l1', 'public._connection_wipe(uuid,uuid,text)', 'EXECUTE'), 'the internal wipe helper is not callable by clients or workers');
select ok(not has_function_privilege('cj_worker_l1', 'public.connection_connect(uuid,text,text,smallint,text)', 'EXECUTE')
      and not has_function_privilege('cj_worker_l1', 'public.connection_request_disconnect(uuid)', 'EXECUTE'), 'workers cannot connect or disconnect on a user''s behalf');

-- ── re-verify ("check again") ──
select pg_temp.as_admin();
-- put c1 into a finished-with-error state: job done long ago, connection in error
update public.sync_jobs set status = 'failed', finished_at = now() - interval '1 hour', created_at = now() - interval '1 hour', error_code = 'supplier_unavailable' where connection_id = pg_temp.id('c1');
update public.connections set status = 'error', status_message = 'old problem' where id = pg_temp.id('c1');
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select throws_ok($$select public.connection_request_validation(pg_temp.id('c1'))$$, '42501', null, 'recheck: a plain member is refused');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select lives_ok($$select public.connection_request_validation(pg_temp.id('c1'))$$, 'recheck: an admin can ask for a re-verification');
select pg_temp.as_admin();
select is((select status || ',' || coalesce(status_message, 'null') from public.connections where id = pg_temp.id('c1')), 'verifying,null', 'recheck: status is verifying and the old message is cleared');
select is((select count(*)::int from public.sync_jobs where connection_id = pg_temp.id('c1') and kind = 'validate' and status = 'queued' and trigger = 'user'), 1, 'recheck: one validation queued');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select lives_ok($$select public.connection_request_validation(pg_temp.id('c1'))$$, 'recheck: asking again while one is queued is a harmless no-op');
select pg_temp.as_admin();
select is((select count(*)::int from public.sync_jobs where connection_id = pg_temp.id('c1') and status = 'queued'), 1, 'recheck: still exactly one queued job');
-- flood guard: finish the job just now, then ask again within 10 s
update public.sync_jobs set status = 'failed', finished_at = now() where connection_id = pg_temp.id('c1') and status = 'queued';
update public.connections set status = 'error' where id = pg_temp.id('c1');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$select public.connection_request_validation(pg_temp.id('c1'))$$, '54000', 'too_soon', 'recheck: more than one check per 10 s is refused');
select pg_temp.as_admin();
-- a connection without a stored key cannot be re-verified
insert into ids select 'ghost', gen_random_uuid();
insert into public.connections (id, workspace_id, provider, label, status) values (pg_temp.id('ghost'), pg_temp.id('w2'), 'cj', 'nokey', 'error');
insert into public.connection_private (connection_id, workspace_id) values (pg_temp.id('ghost'), pg_temp.id('w2'));
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.connection_request_validation(pg_temp.id('ghost'))$$, '55000', 'no_secret', 'recheck: no stored key -> no_secret');
select pg_temp.as_admin();
delete from public.connections where id = pg_temp.id('ghost');

-- ── rotate ──
-- c1 becomes a fully verified connection with derived credentials
select pg_temp.as_admin();
update public.sync_jobs set status = 'succeeded' where connection_id = pg_temp.id('c1') and status = 'failed';
select pg_temp.as_node('cj_worker_l1');
-- a node must own the connection to store derived secrets: assign + store as the node
select pg_temp.as_admin();
update public.connection_private set worker_node_id = (select id from public.worker_nodes where label = 'l-node-1'), account_fingerprint = repeat('a', 64) where connection_id = pg_temp.id('c1');
update public.worker_nodes set assigned_accounts = 1 where label = 'l-node-1';
select pg_temp.as_node('cj_worker_l1');
select public.connection_store_derived(pg_temp.id('c1'), 'tokens', '{"accessToken":"OLDACCESSTOKEN1234567890","refreshToken":"OLDREFRESH1234567890"}');
select public.connection_store_derived(pg_temp.id('c1'), 'webhook_key', 'open-id-1');
select pg_temp.as_admin();
update public.connections set status = 'active', access_expires_at = now() + interval '10 days', refresh_expires_at = now() + interval '100 days' where id = pg_temp.id('c1');
update public.sync_jobs set created_at = now() - interval '1 hour' where connection_id = pg_temp.id('c1');
select is((select count(*)::int from public.connection_secrets where connection_id = pg_temp.id('c1')), 3, 'rotate setup: api key + tokens + webhook key stored');
insert into ids select 'old_api_vault', vault_secret_id from public.connection_secrets where connection_id = pg_temp.id('c1') and kind = 'api_key';
insert into ids select 'old_tok_vault', vault_secret_id from public.connection_secrets where connection_id = pg_temp.id('c1') and kind = 'tokens';

select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select throws_ok($$select public.connection_store_secret(pg_temp.id('c1'), 'CJUser1@api@ROTATEDKEYEEEEEEEE5555')$$, '42501', null, 'rotate: a plain member is refused');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select lives_ok($$select public.connection_store_secret(pg_temp.id('c1'), 'CJUser1@api@ROTATEDKEYEEEEEEEE5555')$$, 'rotate: an admin can replace the key');
select pg_temp.as_admin();
select is((select array_agg(kind order by kind) from public.connection_secrets where connection_id = pg_temp.id('c1')), array['api_key'], 'rotate: tokens and webhook key derived from the OLD key are destroyed');
select is((select count(*)::int from vault.secrets where id in (pg_temp.id('old_api_vault'), pg_temp.id('old_tok_vault'))), 0, 'rotate: the old key and old tokens are gone from Vault');
select is((select version from public.connection_secrets where connection_id = pg_temp.id('c1') and kind = 'api_key'), 2, 'rotate: key version incremented');
select is((select status || ',' || key_hint || ',' || (access_expires_at is null)::text || ',' || (refresh_expires_at is null)::text from public.connections where id = pg_temp.id('c1')), 'verifying,••••5555,true,true', 'rotate: verifying, new hint, stale token expiries cleared');
select is((select count(*)::int from public.sync_jobs where connection_id = pg_temp.id('c1') and status = 'queued' and kind = 'validate'), 1, 'rotate: a fresh validation is queued');
select ok(exists (select 1 from public.integration_events where connection_id = pg_temp.id('c1') and kind = 'secret_rotated'), 'rotate: audit event recorded');

-- ── disconnect ──
-- put a RUNNING job on c1 (claimed by the node) so the late-write fence can be tested
select pg_temp.as_node('cj_worker_l1');
insert into tok select 'run', job_id, claim_token from public.claim_sync_job('l-worker', 60);
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = (select job from tok where k = 'run')), 'running', 'disconnect setup: a validation is running');
-- an extra queued job that must be superseded
insert into public.sync_jobs (workspace_id, connection_id, kind, priority) values (pg_temp.id('w1'), pg_temp.id('c1'), 'token_refresh', 50);

select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select throws_ok($$select public.connection_request_disconnect(pg_temp.id('c1'))$$, '42501', null, 'disconnect: a plain member is refused');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.connection_request_disconnect(pg_temp.id('c1'))$$, '42501', null, 'disconnect: an admin of ANOTHER workspace is refused');
select throws_ok($$select public.connection_request_disconnect(gen_random_uuid())$$, '42501', null, 'disconnect: a non-existent connection gives the same answer');
select pg_temp.as_admin();
select is((select status from public.connections where id = pg_temp.id('c1')), 'verifying', 'refused disconnects changed nothing');

select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select lives_ok($$select public.connection_request_disconnect(pg_temp.id('c1'))$$, 'disconnect: an admin can disconnect');
select pg_temp.as_admin();
select is((select status || ',' || coalesce(key_hint, 'null') || ',' || coalesce(status_message, 'null') from public.connections where id = pg_temp.id('c1')), 'disconnected,null,null', 'disconnect: disconnected, hint and message cleared');
select is((select count(*)::int from public.connection_secrets where connection_id = pg_temp.id('c1')), 0, 'disconnect: every stored credential is deleted immediately');
select is((select count(*)::int from vault.secrets where name like 'conn:' || pg_temp.id('c1') || ':%'), 0, 'disconnect: nothing left in Vault');
select is((select worker_node_id is null and account_fingerprint is null from public.connection_private where connection_id = pg_temp.id('c1')), true, 'disconnect: node slot and CJ-account fingerprint released');
select is((select assigned_accounts from public.worker_nodes where label = 'l-node-1'), 0, 'disconnect: the node''s capacity counter is decremented');
select is((select count(*)::int from public.sync_jobs where connection_id = pg_temp.id('c1') and status = 'queued'), 0, 'disconnect: no job stays queued');
select is((select cancel_requested from public.sync_jobs where id = (select job from tok where k = 'run')), true, 'disconnect: the running job is told to stop');
select ok(exists (select 1 from public.integration_events where connection_id = pg_temp.id('c1') and kind = 'disconnect_requested')
      and exists (select 1 from public.integration_events where connection_id = pg_temp.id('c1') and kind = 'disconnected'), 'disconnect: audit events recorded');

-- the worker that was mid-job can no longer write anything (no secret can be resurrected)
select pg_temp.as_node('cj_worker_l1');
select throws_ok(format($$select public.job_store_derived(%L, %L, 'tokens', 'LATE-TOKEN-0123456789')$$, (select job from tok where k = 'run'), (select token from tok where k = 'run')), 'LEASE', null, 'late write: a cancelled job cannot store tokens');
select throws_ok(format($$select public.connection_mark_active(%L, %L, null, null)$$, (select job from tok where k = 'run'), (select token from tok where k = 'run')), 'LEASE', null, 'late write: a cancelled job cannot mark the connection active');
select is(public.complete_job((select job from tok where k = 'run'), (select token from tok where k = 'run')), true, 'late write: the worker may still close its own job...');
select pg_temp.as_admin();
select is((select status from public.sync_jobs where id = (select job from tok where k = 'run')), 'cancelled', '...and it ends cancelled, not succeeded');
select is((select count(*)::int from public.connection_secrets where connection_id = pg_temp.id('c1')), 0, 'still no credentials after the late worker calls');
select is((select status from public.connections where id = pg_temp.id('c1')), 'disconnected', 'still disconnected after the late worker calls');

-- idempotent, and a disconnected connection is not editable
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select lives_ok($$select public.connection_request_disconnect(pg_temp.id('c1'))$$, 'disconnect: asking twice is harmless');
select throws_ok($$select public.connection_store_secret(pg_temp.id('c1'), 'CJUser1@api@ANOTHERKEYFFFFFFFF6666')$$, '55000', null, 'a disconnected connection cannot receive a key');
select throws_ok($$select public.connection_request_validation(pg_temp.id('c1'))$$, '55000', null, 'a disconnected connection cannot be re-verified');

-- reconnect: the slot is free, the account is free to be used again
select lives_ok($$select public.connection_connect(pg_temp.id('w1'), 'cj', 'My CJ again', 1::smallint, 'CJUser1@api@RECONNECTGGGGGGGG7777')$$, 'reconnect: a new connection can be created after disconnecting');
select pg_temp.as_admin();
select is((select count(*)::int from public.connections where workspace_id = pg_temp.id('w1') and provider = 'cj'), 2, 'reconnect: the old row stays as history; a new live row exists');
update public.connection_private set account_fingerprint = repeat('a', 64) where connection_id = (select id from public.connections where workspace_id = pg_temp.id('w1') and status = 'verifying');
select pass('reconnect: the previous CJ-account fingerprint can be attached again');

-- the history row exposes nothing sensitive to members
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select is((select key_hint is null and status_message is null from public.connections where id = pg_temp.id('c1')), true, 'history row shows no key hint or message to members');

select * from finish();
rollback;
