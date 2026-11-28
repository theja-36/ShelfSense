-- Phase 3 / S6: the reserve for other CJ tools, own caps, staff overrides, the 80 % warning and the Usage page reads.
begin;
create extension if not exists pgtap with schema extensions;
select plan(96);

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) values
 ('a1000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-000000000000','authenticated','authenticated','alice-b@example.com','',now(),now(),now()),
 ('b2000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-000000000000','authenticated','authenticated','bob-b@example.com','',now(),now(),now()),
 ('c3000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-000000000000','authenticated','authenticated','carol-b@example.com','',now(),now(),now()),
 ('d4000000-0000-0000-0000-0000000000d4','00000000-0000-0000-0000-000000000000','authenticated','authenticated','dave-b@example.com','',now(),now(),now()),
 ('e5000000-0000-0000-0000-0000000000e5','00000000-0000-0000-0000-000000000000','authenticated','authenticated','erin-b@example.com','',now(),now(),now()),
 ('f6000000-0000-0000-0000-0000000000f6','00000000-0000-0000-0000-000000000000','authenticated','authenticated','staff-b@example.com','',now(),now(),now());

create role cj_worker_b1 nologin in role sync_worker;
grant cj_worker_b1 to current_user with set true;
grant usage on schema extensions to cj_worker_b1;
alter role cj_worker_b1 set search_path = public, extensions;
insert into public.worker_nodes (label, db_role, capacity_accounts) values ('b-node-1', 'cj_worker_b1', 10);
insert into public.platform_admins (user_id) values ('f6000000-0000-0000-0000-0000000000f6');

create or replace function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'set local role authenticated';
end $$;
create or replace function pg_temp.as_anon() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); execute 'set local role anon'; end $$;
create or replace function pg_temp.as_node() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); execute 'set local role cj_worker_b1'; end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true); end $$;

create temp table ids (k text primary key, v uuid);
create temp table tok (k text primary key, job uuid, token uuid);
grant all on ids, tok to public;
create or replace function pg_temp.id(k text) returns uuid language sql as $$ select v from ids where k = $1 $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_anon(), pg_temp.as_node(), pg_temp.as_admin(), pg_temp.id(text) to public;

-- helpers run as the test owner
create or replace function pg_temp.report(p_total int, p_remaining int, p_at timestamptz default now()) returns void language sql as $$
  update public.connections set points_total = p_total, points_remaining = p_remaining, points_seen_at = p_at where id = pg_temp.id('c1')
$$;
create or replace function pg_temp.fresh_day() returns void language sql as $$
  delete from public.budget_reservations where workspace_id = pg_temp.id('w1');
  delete from public.budget_usage where workspace_id = pg_temp.id('w1');
$$;
create or replace function pg_temp.set_used(p_used int) returns void language sql as $$
  insert into public.budget_usage (workspace_id, pool, period_key, used, limit_snapshot) values (pg_temp.id('w1'), 'cj', public._budget_period_key(), p_used, 30000)
  on conflict (workspace_id, pool, period_key) do update set used = excluded.used, reserved = 0, warned_at = null
$$;
-- one reservation as the worker: 'ok' or 'denied'
create or replace function pg_temp.reserve(p_amount int, p_ref text default 'r') returns text language plpgsql as $$
declare r record; t record;
begin
  select job, token into t from tok where k = 'run';
  perform pg_temp.as_node();
  select * into r from public.reserve_budget(t.job, t.token, p_amount, p_ref);
  perform pg_temp.as_admin();
  if r.reservation_id is null then return 'denied'; end if;
  insert into tok values (p_ref, r.reservation_id, null) on conflict (k) do update set job = excluded.job;
  return 'ok';
end $$;
create or replace function pg_temp.close(p_ref text, p_actual int) returns boolean language plpgsql as $$
declare t record; rid uuid; res boolean;
begin
  select job, token into t from tok where k = 'run';
  select job into rid from tok where k = p_ref;
  perform pg_temp.as_node();
  if p_actual is null then res := public.release_reservation(t.job, t.token, rid);
  else res := public.settle_budget(t.job, t.token, rid, p_actual); end if;
  perform pg_temp.as_admin();
  return res;
end $$;
create or replace function pg_temp.blocked_reason() returns text language sql as $$
  select meta ->> 'reason' from public.integration_events where workspace_id = pg_temp.id('w1') and kind = 'budget_blocked' order by id desc limit 1
$$;
create or replace function pg_temp.events(p_kind text) returns int language sql as $$
  select count(*)::int from public.integration_events where workspace_id = pg_temp.id('w1') and kind = p_kind
$$;

-- alice owns W1, erin is an admin, bob a member, dave a viewer; carol owns W2
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'w1', public.create_workspace('b-one');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
insert into ids select 'w2', public.create_workspace('b-two');
select pg_temp.as_admin();
insert into public.workspace_members (workspace_id, user_id, role) values
  (pg_temp.id('w1'), 'e5000000-0000-0000-0000-0000000000e5', 'admin'),
  (pg_temp.id('w1'), 'b2000000-0000-0000-0000-0000000000b2', 'member'),
  (pg_temp.id('w1'), 'd4000000-0000-0000-0000-0000000000d4', 'viewer');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'c1', public.connection_connect(pg_temp.id('w1'), 'cj', 'My CJ', 1::smallint, 'CJUser1@api@BUDGETKEYAAAAAAAAAAA1111');
select pg_temp.as_admin();
update public.sync_jobs set status = 'cancelled', finished_at = now() where kind = 'validate' and workspace_id = pg_temp.id('w1');
update public.connections set status = 'active', points_total = 50000, connected_at = now() where id = pg_temp.id('c1');
update public.connection_private set worker_node_id = (select id from public.worker_nodes where label = 'b-node-1') where connection_id = pg_temp.id('c1');
update public.worker_nodes set assigned_accounts = 1 where label = 'b-node-1';
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
insert into ids select 'j1', public.enqueue_discovery(pg_temp.id('c1'), '{"maxPages":2}'::jsonb);
select pg_temp.as_node();
insert into tok select 'run', job_id, claim_token from public.claim_sync_job('b-worker', 600);
select pg_temp.as_admin();

-- ── the reserve for other CJ tools ──
select is(public._budget_reserve_points('cj', 50000), 10000, 'reserve: 20 % of 50,000');
select is(public._budget_reserve_points('cj', 150000), 30000, 'reserve: 20 % of a larger allowance');
select is(public._budget_reserve_points('cj', 20000), 5000, 'reserve: never under 5,000');
select is(public._budget_reserve_points('cj', null), 10000, 'reserve: assumes 50,000 until CJ says');

select is(public._budget_floor_room(pg_temp.id('w1'), 'cj'), null, 'no report: no reserve limit yet');
select is(pg_temp.reserve(1000), 'ok', 'no report: only the daily limit applies');
select pg_temp.report(50000, 100, (date_trunc('day', now() at time zone 'utc') at time zone 'utc') - interval '1 minute');
select is(public._budget_floor_room(pg_temp.id('w1'), 'cj'), null, 'yesterday''s balance is ignored');
select pg_temp.fresh_day();

select pg_temp.report(50000, 10060);
select is(public._budget_floor_room(pg_temp.id('w1'), 'cj'), 60, 'reserve: 60 points of room above 10,000');
select is(pg_temp.reserve(50, 'f1'), 'ok', 'reserve: a hold that stays above the reserve is allowed');
select is(pg_temp.reserve(50), 'denied', 'reserve: a hold that would cut into it is refused (the held 50 count)');
select is(pg_temp.blocked_reason(), 'supplier_reserve', 'reserve: the refusal is recorded as the reserve, not the daily limit');
select is(pg_temp.reserve(10, 'f2'), 'ok', 'reserve: exactly down to the reserve is allowed');
select is(pg_temp.reserve(1), 'denied', 'reserve: and not one point further');
select is((select used + reserved from public.budget_usage where workspace_id = pg_temp.id('w1')), 60, 'reserve: refusals hold nothing');

select pg_temp.fresh_day();
select pg_temp.report(50000, 10100, now() - interval '1 second');
select is(pg_temp.reserve(50, 'f3'), 'ok', 'after report: first hold');
select is(pg_temp.close('f3', 50), true, 'after report: it is charged');
select is(public._budget_floor_room(pg_temp.id('w1'), 'cj'), 50, 'spending after the report counts against the room');
select is(pg_temp.reserve(50, 'f4'), 'ok', 'after report: the rest can be used');
select is(pg_temp.close('f4', null), true, 'after report: returned unused');
select is(public._budget_floor_room(pg_temp.id('w1'), 'cj'), 50, 'a returned hold does not count');
select pg_temp.report(50000, 10100);
select is(public._budget_floor_room(pg_temp.id('w1'), 'cj'), 100, 'a newer report already includes earlier spending');

select pg_temp.fresh_day();
select pg_temp.report(50000, 10040);
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select is((select remaining || ',' || floor_room || ',' || reserve_points || ',' || state || ',' || blocked_by from public.budget_status(pg_temp.id('w1'), 'cj')),
          '40,40,10000,warning,reserve', 'status: the reserve is the tighter limit and says so');
select pg_temp.as_admin();
select is(public._budget_remaining(pg_temp.id('w1'), 'cj', 50000, 60::smallint), 40, 'pre-checks see the reserve too');
update public.sync_jobs set status = 'succeeded', finished_at = now(), locked_by = null, locked_node = null, lease_token = null, locked_at = null, heartbeat_at = null, lease_expires_at = null where id = pg_temp.id('j1');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{}'::jsonb)$$, '53400', 'budget_exceeded', 'a new search is refused when the reserve leaves less than one page');
select pg_temp.as_admin();
select pg_temp.report(50000, 9000);
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select is((select remaining || ',' || state || ',' || blocked_by from public.budget_status(pg_temp.id('w1'), 'cj')), '0,blocked,reserve', 'status: below the reserve is blocked');
select pg_temp.as_admin();
select pg_temp.report(50000, 49000);
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select lives_ok($$select public.enqueue_discovery(pg_temp.id('c1'), '{"maxPages":1}'::jsonb)$$, 'with room again a search is accepted');
select pg_temp.as_node();
delete from tok where k = 'run';
insert into tok select 'run', job_id, claim_token from public.claim_sync_job('b-worker', 600);
select pg_temp.as_admin();

-- ── the workspace's own cap ──
select pg_temp.fresh_day();
select pg_temp.as_user('b2000000-0000-0000-0000-0000000000b2');
select throws_ok($$select public.budget_set_cap(pg_temp.id('w1'), 'cj', 30)$$, '42501', null, 'cap: a member cannot set it');
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select throws_ok($$select public.budget_set_cap(pg_temp.id('w1'), 'cj', 30)$$, '42501', null, 'cap: a viewer cannot set it');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select throws_ok($$select public.budget_set_cap(pg_temp.id('w1'), 'cj', 30)$$, '42501', null, 'cap: another workspace''s owner cannot set it');
select pg_temp.as_anon();
select throws_ok($$select public.budget_set_cap(gen_random_uuid(), 'cj', 30)$$, '42501', null, 'cap: anonymous cannot call it');
select pg_temp.as_user('e5000000-0000-0000-0000-0000000000e5');
select throws_ok($$select public.budget_set_cap(pg_temp.id('w1'), 'cj', 61)$$, '22023', 'invalid cap', 'cap: it can only lower');
select throws_ok($$select public.budget_set_cap(pg_temp.id('w1'), 'cj', 9)$$, '22023', 'invalid cap', 'cap: not below 10 %');
select lives_ok($$select public.budget_set_cap(pg_temp.id('w1'), 'cj', 30)$$, 'cap: an admin sets 30 %');
select is((select "limit" || ',' || share_pct || ',' || cap_pct || ',' || ceiling_pct from public.budget_status(pg_temp.id('w1'), 'cj')), '15000,30,30,60', 'cap: the limit follows');
select public.budget_set_cap(pg_temp.id('w1'), 'cj', 30);
select pg_temp.as_admin();
select is((select count(*)::int from public.budget_ledger where workspace_id = pg_temp.id('w1') and kind = 'cap'), 1, 'cap: setting the same value again records nothing');
select is(pg_temp.events('budget_cap_set'), 1, 'cap: one audit event');

select pg_temp.set_used(14960);
select is(pg_temp.reserve(50), 'denied', 'cap: reservations respect it');
select is(pg_temp.blocked_reason(), 'daily_limit', 'cap: recorded as the daily limit');
select is(pg_temp.reserve(40, 'c1'), 'ok', 'cap: what fits is still allowed');

-- lowering below what is already spent, with a hold open
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select lives_ok($$select public.budget_set_cap(pg_temp.id('w1'), 'cj', 10)$$, 'mid-day: the owner lowers below today''s spending');
select is((select remaining || ',' || state || ',' || blocked_by from public.budget_status(pg_temp.id('w1'), 'cj')), '0,blocked,share', 'mid-day: nothing more today');
select pg_temp.as_admin();
select is((select limit_snapshot from public.budget_usage where workspace_id = pg_temp.id('w1')), 5000, 'mid-day: today''s record shows the new limit');
select is(pg_temp.reserve(10), 'denied', 'mid-day: no further hold');
select is(pg_temp.close('c1', 40), true, 'mid-day: the hold made before the change still settles');

-- the cap belongs to the workspace, not to the connection
update public.connections set status = 'disconnected' where id = pg_temp.id('c1');
insert into public.connections (workspace_id, provider, label, status, points_total) values (pg_temp.id('w1'), 'cj', 'Reconnected', 'active', 50000);
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select is((select share_pct || ',' || "limit" from public.budget_status(pg_temp.id('w1'), 'cj')), '10,5000', 'cap: survives a reconnect');
select public.budget_set_cap(pg_temp.id('w1'), 'cj', null);
select is((select share_pct || ',' || "limit" || ',' || coalesce(cap_pct::text, 'none') from public.budget_status(pg_temp.id('w1'), 'cj')), '60,30000,none', 'cap: removing it restores the standard share');
select pg_temp.as_admin();
delete from public.connections where workspace_id = pg_temp.id('w1') and label = 'Reconnected';
update public.connections set status = 'active' where id = pg_temp.id('c1');

-- ── staff override ──
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select throws_ok($$select public.budget_override(pg_temp.id('w1'), 'cj', 70, 'give me more', now() + interval '1 day')$$, '42501', null, 'override: a workspace owner cannot raise their own limit');
select pg_temp.as_user('f6000000-0000-0000-0000-0000000000f6');
select throws_ok($$select public.budget_override(pg_temp.id('w1'), 'cj', 81, 'launch week', now() + interval '1 day')$$, '22023', 'invalid override', 'override: at most 80 %');
select throws_ok($$select public.budget_override(pg_temp.id('w1'), 'cj', 60, 'launch week', now() + interval '1 day')$$, '22023', 'invalid override', 'override: it only raises');
select throws_ok($$select public.budget_override(pg_temp.id('w1'), 'cj', 70, '  ', now() + interval '1 day')$$, '22023', 'a reason is required', 'override: needs a reason');
select throws_ok($$select public.budget_override(pg_temp.id('w1'), 'cj', 70, 'launch week')$$, '22023', 'an expiry within 90 days is required', 'override: needs an expiry');
select throws_ok($$select public.budget_override(pg_temp.id('w1'), 'cj', 70, 'launch week', now() + interval '91 days')$$, '22023', 'an expiry within 90 days is required', 'override: at most 90 days');
select lives_ok($$select public.budget_override(pg_temp.id('w1'), 'cj', 70, 'launch week for token=abc123secret', now() + interval '1 day')$$, 'override: staff raise a workspace they do not belong to');
select pg_temp.as_user('a1000000-0000-0000-0000-0000000000a1');
select is((select "limit" || ',' || share_pct || ',' || ceiling_pct || ',' || (override_until is not null) from public.budget_status(pg_temp.id('w1'), 'cj')), '35000,70,70,true', 'override: the limit is raised');
select public.budget_set_cap(pg_temp.id('w1'), 'cj', 30);
select is((select share_pct || ',' || ceiling_pct from public.budget_status(pg_temp.id('w1'), 'cj')), '30,70', 'override: the workspace''s own cap still wins');
select public.budget_set_cap(pg_temp.id('w1'), 'cj', null);
select is((select count(*)::int from public.integration_events where workspace_id = pg_temp.id('w1') and kind = 'budget_override'), 1, 'override: the owner sees the admin audit event');
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select is((select count(*)::int from public.integration_events where workspace_id = pg_temp.id('w1') and kind = 'budget_override'), 0, 'override: a viewer does not');
select is((select count(*)::int from public.budget_ledger where workspace_id = pg_temp.id('w1') and kind = 'override' and meta::text like '%launch%'), 0, 'override: the reason is not in the member-readable ledger');
select pg_temp.as_admin();
select ok((select meta ->> 'reason' not like '%abc123secret%' from public.integration_events where workspace_id = pg_temp.id('w1') and kind = 'budget_override'), 'override: the audited reason is redacted');
update public.budget_overrides set expires_at = now() - interval '1 second' where workspace_id = pg_temp.id('w1');
select is(public._budget_share(pg_temp.id('w1'), 'cj', 60::smallint)::int, 60, 'override: it ends by itself');
select pg_temp.as_user('f6000000-0000-0000-0000-0000000000f6');
select lives_ok($$select public.budget_override(pg_temp.id('w1'), 'cj', null)$$, 'override: staff can withdraw it');
select pg_temp.as_admin();
select is((select count(*)::int from public.budget_overrides), 0, 'override: withdrawn');

-- ── 80 % warning ──
select pg_temp.fresh_day();
select pg_temp.report(50000, 49000);
select pg_temp.set_used(23900);
create temp table warned as select pg_temp.events('budget_warning') as before;      -- earlier sections warned on their own "days"
select is(pg_temp.reserve(50, 'w1'), 'ok', 'warning: 79.8 %');
select is(pg_temp.events('budget_warning') - (select before from warned), 0, 'warning: not yet');
select is(pg_temp.reserve(50, 'w2'), 'ok', 'warning: 80 %');
select is(pg_temp.reserve(50, 'w3'), 'ok', 'warning: beyond');
select is(pg_temp.events('budget_warning') - (select before from warned), 1, 'warning: exactly one event a day');
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select is((select state from public.budget_status(pg_temp.id('w1'), 'cj')), 'warning', 'warning: status says so');

-- ── Usage page reads ──
select pg_temp.as_admin();
select pg_temp.fresh_day();
select is(pg_temp.reserve(50, 'u1'), 'ok', 'reads: hold u1');
select pg_temp.close('u1', 50);
select is(pg_temp.reserve(40, 'u2'), 'ok', 'reads: hold u2');
select pg_temp.close('u2', null);
select is(pg_temp.reserve(30, 'u3'), 'ok', 'reads: hold u3');
update public.budget_reservations set expires_at = now() - interval '1 minute' where id = (select job from tok where k = 'u3');
select pg_temp.as_node();
select public.expire_budget_reservations();
select pg_temp.as_admin();
select is(pg_temp.reserve(20, 'u4'), 'ok', 'reads: hold u4');

select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select is((select string_agg(status || ':' || points || '/' || held, ' ' order by entry_id desc) from public.budget_receipts(pg_temp.id('w1'), 'cj', 4)),
          'held:20/20 assumed:30/30 returned:0/40 charged:50/50', 'receipts: one line per hold, newest first, with what it really cost');
select is((select count(*)::int from public.budget_receipts(pg_temp.id('w1'), 'cj', 4) where job_kind = 'discovery' and job_id is not null), 4, 'receipts: linked to the run');
select ok(exists (select 1 from public.budget_receipts(pg_temp.id('w1'), 'cj', 200) where status = 'cap' and pct = 10), 'receipts: limit changes are listed');
select ok(exists (select 1 from public.budget_receipts(pg_temp.id('w1'), 'cj', 200) where status = 'override' and pct = 70), 'receipts: staff changes are listed');
select pg_temp.as_admin();
insert into public.budget_ledger (workspace_id, pool, period_key, kind, delta, meta)
select pg_temp.id('w1'), 'cj', public._budget_period_key(), 'cap', 0, '{"pct":50}'::jsonb from generate_series(1, 210);
select pg_temp.as_user('d4000000-0000-0000-0000-0000000000d4');
select is((select count(*)::int from public.budget_receipts(pg_temp.id('w1'), 'cj', 100000)), 200, 'receipts: capped at 200 lines');
select is((select string_agg(distinct kind, ',') from public.budget_breakdown(pg_temp.id('w1'), 'cj')), 'discovery', 'breakdown: by kind of work');
select is((select sum(points)::int from public.budget_breakdown(pg_temp.id('w1'), 'cj')),
          (select sum(delta)::int from public.budget_ledger where workspace_id = pg_temp.id('w1')), 'breakdown: adds up to the ledger');
select pg_temp.as_user('c3000000-0000-0000-0000-0000000000c3');
select is((select count(*)::int from public.budget_receipts(pg_temp.id('w1'), 'cj')), 0, 'receipts: another workspace sees nothing');
select is((select count(*)::int from public.budget_breakdown(pg_temp.id('w1'), 'cj')), 0, 'breakdown: another workspace sees nothing');
select throws_ok($$select * from public.budget_status(pg_temp.id('w1'), 'cj')$$, '42501', null, 'status: another workspace is refused');
select pg_temp.as_anon();
select throws_ok($$select * from public.budget_receipts(gen_random_uuid(), 'cj')$$, '42501', null, 'receipts: anonymous cannot call it');

-- ── grants ──
select pg_temp.as_admin();
select ok(not has_table_privilege('authenticated', 'public.workspace_budget_caps', 'SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege('anon', 'public.workspace_budget_caps', 'SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege('sync_worker', 'public.workspace_budget_caps', 'SELECT,INSERT,UPDATE,DELETE'), 'grants: no client or worker access to caps');
select ok(not has_table_privilege('authenticated', 'public.budget_overrides', 'SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege('anon', 'public.budget_overrides', 'SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege('sync_worker', 'public.budget_overrides', 'SELECT,INSERT,UPDATE,DELETE'), 'grants: no client or worker access to overrides');
select ok(not has_function_privilege('authenticated', f, 'EXECUTE') and not has_function_privilege('anon', f, 'EXECUTE') and not has_function_privilege('sync_worker', f, 'EXECUTE'), 'internal: ' || f)
  from unnest(array['public._budget_ceiling(uuid,text,smallint)', 'public._budget_share(uuid,text,smallint)', 'public._budget_limit_for(uuid,text,integer,smallint)',
                    'public._budget_reserve_points(text,integer)', 'public._budget_floor_room(uuid,text)']) f;
select ok(has_function_privilege('authenticated', f, 'EXECUTE') and not has_function_privilege('anon', f, 'EXECUTE'), 'signed-in only: ' || f)
  from unnest(array['public.budget_status(uuid,text)', 'public.budget_set_cap(uuid,text,integer)', 'public.budget_override(uuid,text,integer,text,timestamp with time zone)',
                    'public.budget_receipts(uuid,text,integer)', 'public.budget_breakdown(uuid,text)']) f;
select ok(not has_function_privilege('authenticated', 'public.reserve_budget(uuid,uuid,integer,text)', 'EXECUTE'), 'grants: browsers still cannot reserve');

select * from finish();
rollback;
