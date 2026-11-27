-- Tenant isolation tests (pgTAP). Run: npx supabase test db
begin;
create extension if not exists pgtap with schema extensions;
select plan(18);

-- three users
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
values
 ('aaaaaaaa-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'alice@example.com', '', now(), now(), now()),
 ('bbbbbbbb-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'bob@example.com',   '', now(), now(), now()),
 ('cccccccc-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'carol@example.com', '', now(), now(), now());

create or replace function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); end $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_admin() to public;

select is((select count(*)::int from public.profiles where id in ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000003')), 3, 'profile trigger created a profile for each new user');

-- Alice and Bob each create a workspace
select pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
create temp table ids (k text primary key, v uuid);
grant all on ids to authenticated;
insert into ids select 'a', public.create_workspace('Alice Co');
insert into public.workspace_products (workspace_id, product_id, approved, approved_by)
  select v, 'p001', true, auth.uid() from ids where k = 'a';

select pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000002');
insert into ids select 'b', public.create_workspace('Bob Co');

-- 1–4: Bob cannot see or touch Alice's data
select is((select count(*)::int from public.workspaces where id = (select v from ids where k='a')), 0, 'bob cannot see alice workspace');
select is((select count(*)::int from public.workspace_products where workspace_id = (select v from ids where k='a')), 0, 'bob cannot read alice products');
select throws_ok($$ insert into public.workspace_products (workspace_id, product_id) select v, 'x' from ids where k='a' $$, '42501', null, 'bob cannot insert into alice workspace');
with u as (update public.workspace_settings set settings = '{"hacked":true}' where workspace_id = (select v from ids where k='a') returning 1)
select is((select count(*)::int from u), 0, 'bob cannot update alice settings');

-- 5: direct workspace creation is not allowed
select throws_ok($$ insert into public.workspaces (name) values ('Direct') $$, '42501', null, 'direct workspace insert is blocked (RPC only)');

-- 6: bob cannot move his own row into alice's workspace
select lives_ok($$ insert into public.workspace_products (workspace_id, product_id) select v, 'p9' from ids where k='b' $$, 'sanity: bob can write to his own workspace');
select throws_ok($$ update public.workspace_products set workspace_id = (select v from ids where k='a') where workspace_id = (select v from ids where k='b') $$, '42501', null, 'cannot re-parent a row into another workspace');

-- 7: bob cannot grant himself membership in alice's workspace
select throws_ok($$ insert into public.workspace_members (workspace_id, user_id, role) select v, 'bbbbbbbb-0000-0000-0000-000000000002', 'member' from ids where k='a' $$, '42501', null, 'bob cannot self-join alice workspace');

-- 8: alice adds bob as viewer -> read yes, write no
select pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.workspace_members (workspace_id, user_id, role) select v, 'bbbbbbbb-0000-0000-0000-000000000002', 'viewer' from ids where k='a';
select pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000002');
select is((select count(*)::int from public.workspace_products where workspace_id = (select v from ids where k='a')), 1, 'viewer can read');
select throws_ok($$ insert into public.workspace_products (workspace_id, product_id) select v, 'y' from ids where k='a' $$, '42501', null, 'viewer cannot write');

-- 9: admin cannot mint owners
select pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
select throws_ok($$ insert into public.workspace_members (workspace_id, user_id, role) select v, 'cccccccc-0000-0000-0000-000000000003', 'owner' from ids where k='a' $$, '42501', null, 'cannot insert an owner');

-- 10–12: invites
insert into public.workspace_invites (workspace_id, email, role, invited_by) select v, 'carol@example.com', 'member', auth.uid() from ids where k='a';
select pg_temp.as_user('cccccccc-0000-0000-0000-000000000003');
select is((select count(*)::int from public.workspace_invites), 0, 'non-admin cannot list invites (token is a credential)');
select pg_temp.as_admin();
create temp table tok as select token from public.workspace_invites limit 1;
grant all on tok to authenticated;
select pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000002');
select throws_ok($$ select public.accept_invite((select token from tok)) $$, 'P0001', null, 'invite for another email is rejected');
select pg_temp.as_user('cccccccc-0000-0000-0000-000000000003');
select lives_ok($$ select public.accept_invite((select token from tok)) $$, 'carol accepts her invite');
select is((select count(*)::int from public.workspace_products where workspace_id = (select v from ids where k='a')), 1, 'carol now reads workspace data');
select throws_ok($$ select public.accept_invite((select token from tok)) $$, 'P0001', null, 'invite cannot be reused');

-- 13: anon has no access at all
select pg_temp.as_admin();
set local role anon;
select throws_ok($$ select * from public.workspaces $$, '42501', null, 'anon cannot read workspaces');

select * from finish();
rollback;
