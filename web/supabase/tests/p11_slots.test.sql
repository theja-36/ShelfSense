-- A sync engine has a limited number of account slots. Deleting a connection by any route (the workspace delete an owner can
-- do through the Data API cascades to it) must give the slot back, exactly once.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-s@example.com','',now(),now(),now());

create role cj_worker_s1 nologin in role sync_worker;
grant cj_worker_s1 to current_user with set true;
grant usage on schema extensions to cj_worker_s1;
alter role cj_worker_s1 set search_path = public, extensions;
update public.worker_nodes set status = 'offline';
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('s-node-1', 'cj_worker_s1', 2);
create temp table before_vault as select count(*)::int as n from vault.secrets;

create or replace function pg_temp.as_user() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', 'a1000000-0000-0000-0000-0000000000a1', 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', 'a1000000-0000-0000-0000-0000000000a1', true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_node() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); execute 'set local role cj_worker_s1'; end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); end $$;

create temp table ids (k text primary key, w uuid, c uuid);
grant all on ids to public;
grant execute on function pg_temp.as_user(), pg_temp.as_node(), pg_temp.as_admin() to public;

create or replace function pg_temp.slots() returns int language sql as $$ select assigned_accounts from public.worker_nodes where label = 's-node-1' $$;
create or replace function pg_temp.w(p text) returns uuid language sql as $$ select w from ids where k = p $$;
create or replace function pg_temp.c(p text) returns uuid language sql as $$ select c from ids where k = p $$;
grant execute on function pg_temp.w(text), pg_temp.c(text) to public;

-- a new workspace with a CJ connection; its validation is waiting to be picked up
create or replace function pg_temp.connect(p text) returns void language plpgsql as $$
declare ws uuid; cid uuid;
begin
  perform pg_temp.as_user();
  ws := public.create_workspace('s-' || p);
  cid := public.connection_connect(ws, 'cj', 'CJ ' || p, 1::smallint, 'CJUser' || p || '@api@SLOTKEYAAAAAAAAAAAAAAAA' || p);
  insert into ids values (p, ws, cid);
  perform pg_temp.as_admin();
  -- now() is the same all through the test: give the waiting validations a definite order
  update public.sync_jobs set run_after = now() - interval '1 hour' + (select count(*) from ids) * interval '1 second' where connection_id = cid;
end $$;
-- the engine claims the next validation (this is what takes a slot); returns the connection it picked up, if any
create or replace function pg_temp.claim() returns uuid language plpgsql as $$
declare r record;
begin
  perform pg_temp.as_node();
  select * into r from public.claim_sync_job('s-test', 600);
  perform pg_temp.as_admin();
  return r.conn_id;
end $$;
-- what an owner can do from the browser with their own session
create or replace function pg_temp.delete_workspace(p text) returns int language plpgsql as $$
declare n int;
begin
  perform pg_temp.as_user();
  delete from public.workspaces where id = pg_temp.w(p);
  get diagnostics n = row_count;
  perform pg_temp.as_admin();
  return n;
end $$;

select pg_temp.connect('one');
select pg_temp.connect('two');
select pg_temp.connect('three');
select is(pg_temp.claim(), pg_temp.c('one'), 'first account picked up');
select is(pg_temp.claim(), pg_temp.c('two'), 'second account picked up');
select is(pg_temp.claim(), null, 'engine is full: the third waits');
select is(pg_temp.slots(), 2, 'two slots taken');

-- ── deleting a workspace ──
select is(pg_temp.delete_workspace('one'), 1, 'an owner can delete their workspace through the Data API');
select is((select count(*)::int from public.connections where id = pg_temp.c('one')), 0, 'its connection is gone');
select is(pg_temp.slots(), 1, 'and its slot is free again');
select is(pg_temp.claim(), pg_temp.c('three'), 'so the waiting account gets picked up');
select is(pg_temp.slots(), 2, 'engine full again');

-- ── already freed by disconnecting: not freed twice ──
select pg_temp.as_user();
select public.connection_request_disconnect(pg_temp.c('two'));
select pg_temp.as_admin();
select is((select worker_node_id from public.connection_private where connection_id = pg_temp.c('two')), null, 'disconnected: no longer on the engine');
select is(pg_temp.slots(), 1, 'disconnecting freed its slot');
select pg_temp.delete_workspace('two');
select is(pg_temp.slots(), 1, 'deleting it afterwards does not free another');

-- ── never picked up: nothing to free ──
select pg_temp.connect('four');
select pg_temp.delete_workspace('four');
select is(pg_temp.slots(), 1, 'deleting a connection no engine had picked up changes nothing');

-- ── deleting just the connection row (maintenance by staff) ──
delete from public.connections where id = pg_temp.c('three');
select is(pg_temp.slots(), 0, 'the slot comes back however the connection is removed');

select is((select count(*)::int from vault.secrets) - (select n from before_vault), 0, 'no stored key is left behind');
select ok(not has_function_privilege(r, 'public.connection_private_free_slot()', 'execute'), r || ' may not call the release function')
  from unnest(array['anon','authenticated','sync_worker']) r;

select * from finish();
rollback;
