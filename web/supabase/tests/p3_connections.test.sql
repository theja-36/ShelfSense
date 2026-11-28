-- Phase 3 / S1: connection tenancy, secret custody, event integrity, audit_write, redaction.
begin;
create extension if not exists pgtap with schema extensions;
select plan(64);

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-p3@example.com','',now(),now(),now()),
 ('b2000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000000','authenticated','authenticated','bob-p3@example.com','',now(),now(),now()),
 ('c3000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000000','authenticated','authenticated','carol-p3@example.com','',now(),now(),now()),
 ('d4000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000000','authenticated','authenticated','dave-p3@example.com','',now(),now(),now());

create role cj_worker_t1 nologin in role sync_worker;
create role cj_worker_t2 nologin in role sync_worker;
-- PG16+: a role's creator cannot SET ROLE to it unless explicitly granted
grant cj_worker_t1 to current_user with set true;
grant cj_worker_t2 to current_user with set true;
-- pgTAP lives in the `extensions` schema; give the impersonated node roles the same visibility Supabase gives `authenticated`
grant usage on schema extensions to cj_worker_t1, cj_worker_t2;
alter role cj_worker_t1 set search_path = public, extensions;
alter role cj_worker_t2 set search_path = public, extensions;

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

grant execute on function pg_temp.as_user(uuid), pg_temp.as_node(text), pg_temp.as_admin() to public;
create temp table ids (k text primary key, v uuid);
grant all on ids to public;

-- workspaces: A (alice owner, carol viewer, dave member), B (bob owner)
select pg_temp.as_user('a1000000-0000-0000-0000-000000000001');
insert into ids select 'A', public.create_workspace('Alice P3');
select pg_temp.as_user('b2000000-0000-0000-0000-000000000002');
insert into ids select 'B', public.create_workspace('Bob P3');
select pg_temp.as_admin();
insert into public.workspace_members (workspace_id, user_id, role) select v, 'c3000000-0000-0000-0000-000000000003', 'viewer' from ids where k='A';
insert into public.workspace_members (workspace_id, user_id, role) select v, 'd4000000-0000-0000-0000-000000000004', 'member' from ids where k='A';

-- ── connection_create authorisation (1–6)
select pg_temp.as_user('c3000000-0000-0000-0000-000000000003');
select throws_ok($$ select public.connection_create((select v from ids where k='A'), 'cj', 'x', 1::smallint) $$, '42501', null, 'viewer cannot create a connection');
select pg_temp.as_user('d4000000-0000-0000-0000-000000000004');
select throws_ok($$ select public.connection_create((select v from ids where k='A'), 'cj', 'x', 1::smallint) $$, '42501', null, 'member cannot create a connection');
select pg_temp.as_user('b2000000-0000-0000-0000-000000000002');
select throws_ok($$ select public.connection_create((select v from ids where k='A'), 'cj', 'x', 1::smallint) $$, '42501', null, 'other workspace admin cannot create in A');
select pg_temp.as_user('a1000000-0000-0000-0000-000000000001');
select throws_ok($$ select public.connection_create((select v from ids where k='A'), 'shopify', 'x', 1::smallint) $$, '22023', null, 'invalid provider rejected');
select throws_ok($$ select public.connection_create((select v from ids where k='A'), 'cj', '   ', 1::smallint) $$, '22023', null, 'blank label rejected');
insert into ids select 'c', public.connection_create((select v from ids where k='A'), 'cj', 'Main CJ', 2::smallint);
select ok((select v from ids where k='c') is not null, 'owner/admin creates a connection');
select throws_ok($$ select public.connection_create((select v from ids where k='A'), 'cj', 'Second', 1::smallint) $$, '23505', 'connection_conflict', 'second live connection for the same provider is a generic conflict');
select is((select qps_limit::int from public.connections where id = (select v from ids where k='c')), 2, 'cj level 2 -> qps 2');

-- ── connection_store_secret (write-only) (9–17)
select pg_temp.as_user('c3000000-0000-0000-0000-000000000003');
select throws_ok($$ select public.connection_store_secret((select v from ids where k='c'), 'CJUser9@api@CANARY0123456789abcdef') $$, '42501', null, 'viewer cannot store a secret');
select pg_temp.as_user('b2000000-0000-0000-0000-000000000002');
select throws_ok($$ select public.connection_store_secret((select v from ids where k='c'), 'CJUser9@api@CANARY0123456789abcdef') $$, '42501', null, 'other workspace cannot store a secret');
select pg_temp.as_user('a1000000-0000-0000-0000-000000000001');
select throws_ok($$ select public.connection_store_secret((select v from ids where k='c'), 'short') $$, '22023', null, 'too-short secret rejected');
select throws_ok($$ select public.connection_store_secret((select v from ids where k='c'), 'has space inside the secret value 123') $$, '22023', null, 'whitespace in secret rejected');
select lives_ok($$ select public.connection_store_secret((select v from ids where k='c'), 'CJUser9@api@CANARY0123456789abcdef') $$, 'admin stores the API key');
select is((select key_hint from public.connections where id=(select v from ids where k='c')), '••••cdef', 'only the last 4 characters are kept as a hint');
select is((select status from public.connections where id=(select v from ids where k='c')), 'verifying', 'status moves to verifying');

-- ── client cannot read or write sensitive things (18–25)
select throws_ok($$ select * from public.connection_secrets $$, '42501', null, 'authenticated cannot select connection_secrets');
select throws_ok($$ select * from public.connection_private $$, '42501', null, 'authenticated cannot select connection_private');
select throws_ok($$ select public.connection_read_secret((select v from ids where k='c'), 'api_key') $$, '42501', null, 'authenticated cannot decrypt');
select throws_ok($$ insert into public.connections (workspace_id, provider, label) select v,'cj','x' from ids where k='A' $$, '42501', null, 'authenticated cannot insert connections directly');
select throws_ok($$ update public.connections set status = 'active' $$, '42501', null, 'authenticated cannot update connections directly');
select throws_ok($$ select * from public.worker_nodes where db_role is not null $$, '42501', null, 'worker db_role column is not selectable');
select throws_ok($$ select public.connection_purge((select v from ids where k='c')) $$, '42501', null, 'authenticated cannot purge');
select pg_temp.as_user('c3000000-0000-0000-0000-000000000003');
select is((select count(*)::int from public.connections), 1, 'viewer can read the workspace connection row');
select pg_temp.as_user('b2000000-0000-0000-0000-000000000002');
select is((select count(*)::int from public.connections), 0, 'another workspace sees no connections');

-- ── worker node binding (27–34)
select pg_temp.as_admin();
insert into public.worker_nodes (label, db_role) values ('node-t1', 'cj_worker_t1'), ('node-t2', 'cj_worker_t2');
insert into ids select 'n1', id from public.worker_nodes where label = 'node-t1';
insert into ids select 'n2', id from public.worker_nodes where label = 'node-t2';
select pg_temp.as_node('cj_worker_t2');
select throws_ok($$ select public.connection_assign_node((select v from ids where k='c'), (select v from ids where k='n1')) $$, '42501', null, 'a node cannot assign work to another node');
select pg_temp.as_node('cj_worker_t1');
select lives_ok($$ select public.connection_assign_node((select v from ids where k='c'), (select v from ids where k='n1')) $$, 'node 1 claims the connection');
select pg_temp.as_node('cj_worker_t2');
select throws_ok($$ select public.connection_assign_node((select v from ids where k='c'), (select v from ids where k='n2')) $$, '55000', null, 'an assigned connection cannot be re-assigned');
select throws_ok($$ select public.connection_read_secret((select v from ids where k='c'), 'api_key') $$, '42501', 'not_assigned', 'unassigned node cannot decrypt');
select pg_temp.as_node('cj_worker_t1');
select is(public.connection_read_secret((select v from ids where k='c'), 'api_key'), 'CJUser9@api@CANARY0123456789abcdef', 'assigned node decrypts the API key');
select lives_ok($$ select public.connection_store_derived((select v from ids where k='c'), 'tokens', '{"accessToken":"TOKCANARY-aaaaaaaaaaaaaaaaaaaa"}') $$, 'node stores derived tokens');
select is(public.connection_read_secret((select v from ids where k='c'), 'tokens'), '{"accessToken":"TOKCANARY-aaaaaaaaaaaaaaaaaaaa"}', 'node reads derived tokens back');
select pg_temp.as_admin();
select is((select assigned_accounts::int from public.worker_nodes where label='node-t1'), 1, 'node capacity counter incremented once');

-- ── nothing readable anywhere in normal tables / vault ciphertext (35–36)
create or replace function pg_temp.count_canary(needle text) returns int language plpgsql as $$
declare t record; n int := 0; c int;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('select count(*) from public.%I x where x::text like %L', t.tablename, '%' || needle || '%') into c;
    n := n + c;
  end loop;
  return n;
end $$;
select is(pg_temp.count_canary('CANARY0123456789'), 0, 'API key canary appears in NO public table');
select is(pg_temp.count_canary('TOKCANARY'), 0, 'token canary appears in NO public table');
select is((select count(*)::int from vault.secrets where secret like '%CANARY0123456789%' or secret like '%TOKCANARY%'), 0, 'vault.secrets holds ciphertext only');

-- ── events: sanitised, immutable, visibility (38–45)
select pg_temp.as_node('cj_worker_t1');
select lives_ok($$ select public.emit_integration_event((select v from ids where k='c'), 'sync_started', 'info', 'workspace',
   'failed for CJUser1@api@zzzzzzzzzzzzzzzzzzzz from 203.0.113.9', '{"code":"1600001","evil":"x","nested":{"a":1}}'::jsonb, 'req-1') $$, 'node emits an event');
select pg_temp.as_admin();
select ok((select message from public.integration_events where kind='sync_started') not like '%@api@%' and (select message from public.integration_events where kind='sync_started') not like '%203.0.113.9%', 'event message is redacted (key + IP)');
select ok((select meta ? 'code' from public.integration_events where kind='sync_started') and not (select meta ? 'evil' from public.integration_events where kind='sync_started') and not (select meta ? 'nested' from public.integration_events where kind='sync_started'), 'event meta keeps only allow-listed scalar keys');
select throws_ok($$ update public.integration_events set message = 'tamper' $$, '42501', null, 'events cannot be updated');
select throws_ok($$ delete from public.integration_events $$, '42501', null, 'events cannot be deleted');
select pg_temp.as_user('c3000000-0000-0000-0000-000000000003');
select is((select count(*)::int from public.integration_events where kind='sync_started'), 1, 'viewer sees workspace-visible events');
select is((select count(*)::int from public.integration_events where kind in ('secret_stored','secret_read','connect_requested')), 0, 'viewer does NOT see admin-only events');
select pg_temp.as_user('a1000000-0000-0000-0000-000000000001');
select ok((select count(*) from public.integration_events where kind in ('secret_stored','secret_read','connect_requested')) >= 3, 'admin sees admin-only events');
select pg_temp.as_user('b2000000-0000-0000-0000-000000000002');
select is((select count(*)::int from public.integration_events), 0, 'another workspace sees no events');

-- ── audit_write (47–52)
select pg_temp.as_user('c3000000-0000-0000-0000-000000000003');
select throws_ok($$ select public.audit_write((select v from ids where k='A'), 'test.action') $$, '42501', null, 'viewer cannot write audit entries');
select pg_temp.as_user('d4000000-0000-0000-0000-000000000004');
select throws_ok($$ insert into public.audit_log (workspace_id, actor, action) select v, 'a1000000-0000-0000-0000-000000000001', 'forged' from ids where k='A' $$, '42501', null, 'members can no longer insert audit rows directly');
select throws_ok($$ select public.audit_write((select v from ids where k='A'), 'Bad Action!') $$, '22023', null, 'invalid action name rejected');
select lives_ok($$ select public.audit_write((select v from ids where k='A'), 'test.action', 'p001', '{"count":1,"evil":"x","name":"CJUser1@api@zzzzzzzzzzzzzzzzzzzz"}') $$, 'member writes an audit entry');
select pg_temp.as_user('a1000000-0000-0000-0000-000000000001');
select is((select actor from public.audit_log where action='test.action'), 'd4000000-0000-0000-0000-000000000004'::uuid, 'actor is always the caller (cannot be spoofed)');
select ok(not (select meta ? 'evil' from public.audit_log where action='test.action') and (select meta->>'name' from public.audit_log where action='test.action') not like '%@api@%', 'audit meta is allow-listed and redacted');

-- ── purge + cascade (53–58)
select pg_temp.as_node('cj_worker_t1');
select lives_ok($$ select public.connection_purge((select v from ids where k='c')) $$, 'node purges the connection');
select pg_temp.as_admin();
select is((select status from public.connections where id=(select v from ids where k='c')), 'disconnected', 'status is disconnected');
select is((select count(*)::int from public.connection_secrets where connection_id=(select v from ids where k='c')), 0, 'secret pointers deleted');
select is((select count(*)::int from vault.secrets where name like 'conn:' || (select v from ids where k='c') || '%'), 0, 'vault ciphertext deleted by the trigger');
select is((select assigned_accounts::int from public.worker_nodes where label='node-t1'), 0, 'node slot released');
select pg_temp.as_user('a1000000-0000-0000-0000-000000000001');
insert into ids select 'c2', public.connection_create((select v from ids where k='A'), 'cj', 'Reconnected', 1::smallint);
select lives_ok($$ select public.connection_store_secret((select v from ids where k='c2'), 'CJUser9@api@CASCADE0123456789abcdef') $$, 'a new connection can be created after disconnect');
select pg_temp.as_admin();
delete from public.workspaces where id = (select v from ids where k='A');
select is((select count(*)::int from vault.secrets where name like 'conn:' || (select v from ids where k='c2') || '%'), 0, 'deleting a workspace deletes its vault ciphertext');
select is((select count(*)::int from public.integration_events where workspace_id = (select v from ids where k='A')), 0, 'workspace deletion cascades through the append-only event log');

-- ── redaction vectors
select is(public.redact_text('one ip limit 3 users, Your Ip is 203.0.113.7'), 'one ip limit 3 users, Your Ip is [ip]', 'redact: CJ IP-limit message');
select ok(public.redact_text('bad key CJUser1@api@abcdefghijklmnop here') not like '%abcdefgh%', 'redact: CJ key');
select ok(public.redact_text('Authorization: Bearer abc.def.ghi') not like '%abc.def%', 'redact: bearer');
select is(public.redact_text('at 12:30:45 today'), 'at 12:30:45 today', 'redact: leaves clock times alone');
select ok(public.redact_text('{"refreshToken":"s3cretvalue123"}') not like '%s3cretvalue123%', 'redact: key/value pairs with sensitive names');
select is(public.redact_text(null), null, 'redact: null');

select * from finish();
rollback;
