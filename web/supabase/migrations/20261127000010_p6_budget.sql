-- Phase 3 / S6: budget screens. The reserve left for the user's other CJ tools, the workspace's own lower cap, a staff override,
-- an 80 % warning, and the reads behind the Usage page. No pricing, plans or credits; pool 'cj' only; no CJ call.
--
-- Today's limit  = CJ total (50,000 until CJ tells us) x share
--   share        = the lower of the workspace's own cap and the ceiling
--   ceiling      = an unexpired staff override (61-80 %), else the connection's standard share (60 %)
-- The reserve    = max(5,000, 20 % of total). Once CJ has reported a balance TODAY (UTC), holds may never exceed
--                  reported balance - reserve - what we spent after that report. Before the first report only the limit applies.
-- Clients still cannot write any budget table; the two new tables have no client grants at all.
begin;

create table public.workspace_budget_caps (
  workspace_id uuid not null references public.workspaces on delete cascade,
  pool text not null default 'cj' check (pool in ('cj')),
  cap_pct smallint not null check (cap_pct between 10 and 60),      -- only ever lowers; kept per workspace so a reconnect keeps it
  set_by uuid references auth.users on delete set null,
  set_at timestamptz not null default now(),
  primary key (workspace_id, pool)
);
create table public.budget_overrides (
  workspace_id uuid not null references public.workspaces on delete cascade,
  pool text not null default 'cj' check (pool in ('cj')),
  pct smallint not null check (pct between 61 and 80),
  reason text not null check (char_length(reason) between 5 and 200),
  set_by uuid references auth.users on delete set null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, pool)
);
alter table public.workspace_budget_caps enable row level security;
alter table public.budget_overrides enable row level security;
revoke all on public.workspace_budget_caps, public.budget_overrides from anon, authenticated, public;

alter table public.budget_usage add column warned_at timestamptz;      -- the 80 % event is written once per day

-- 'cap' and 'override' record limit changes (delta 0, so used + reserved still equals the sum of deltas)
alter table public.budget_ledger drop constraint budget_ledger_kind_check;
alter table public.budget_ledger add constraint budget_ledger_kind_check check (kind in ('reserve','settle','refund','expire','cap','override'));

-- ───────────────────────────── internal helpers ─────────────────────────────
create or replace function public._budget_ceiling(p_workspace uuid, p_base smallint) returns smallint
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select pct from public.budget_overrides where workspace_id = p_workspace and pool = 'cj' and expires_at > now()), p_base, 60::smallint)
$$;

create or replace function public._budget_share(p_workspace uuid, p_base smallint) returns smallint
language sql stable security definer set search_path = public, pg_temp as $$
  select least(public._budget_ceiling(p_workspace, p_base),                                    -- least() ignores a missing cap
               (select cap_pct from public.workspace_budget_caps where workspace_id = p_workspace and pool = 'cj'))
$$;

create or replace function public._budget_limit_for(p_workspace uuid, p_total int, p_base smallint) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select public._budget_limit(p_total, public._budget_share(p_workspace, p_base))
$$;

create or replace function public._budget_reserve_points(p_total int) returns int
language sql immutable set search_path = pg_catalog as $$ select greatest(5000, ceil(coalesce(p_total, 50000)::numeric * 0.2)::int) $$;

-- How many points may still be HELD before CJ's own balance would drop into the reserve; null when CJ has reported nothing today.
-- Spending after the report is subtracted (the report cannot know about it). Held points are subtracted by the caller.
create or replace function public._budget_floor_room(p_workspace uuid) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select c.points_remaining - public._budget_reserve_points(c.points_total)
         - coalesce((select sum(r.settled_amount) from public.budget_reservations r
                      where r.workspace_id = p_workspace and r.pool = 'cj' and r.period_key = public._budget_period_key()
                        and r.status in ('settled','expired') and r.closed_at > c.points_seen_at), 0)::int
    from public.connections c
   where c.workspace_id = p_workspace and c.provider = 'cj' and c.status <> 'disconnected'
     and c.points_remaining is not null
     and c.points_seen_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
   limit 1
$$;

-- Same signature as before, so every existing pre-check (searches, detail loads, retries, schedules, alerts) now respects the
-- cap, the override and the reserve. Computed from the CURRENT limit, not the day's snapshot.
create or replace function public._budget_remaining(p_workspace uuid, p_total int, p_pct smallint) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select greatest(least(
           public._budget_limit_for(p_workspace, p_total, p_pct) - coalesce(u.used, 0) - coalesce(u.reserved, 0),
           public._budget_floor_room(p_workspace) - coalesce(u.reserved, 0)), 0)                -- least() ignores "no report today"
    from (select 1) one
    left join public.budget_usage u on u.workspace_id = p_workspace and u.pool = 'cj' and u.period_key = public._budget_period_key()
$$;

revoke all on function public._budget_ceiling(uuid, smallint)        from public, anon, authenticated;
revoke all on function public._budget_share(uuid, smallint)          from public, anon, authenticated;
revoke all on function public._budget_limit_for(uuid, int, smallint) from public, anon, authenticated;
revoke all on function public._budget_reserve_points(int)            from public, anon, authenticated;
revoke all on function public._budget_floor_room(uuid)               from public, anon, authenticated;

-- ───────────────────────────── reserve (worker) ─────────────────────────────
create or replace function public.reserve_budget(p_job uuid, p_token uuid, p_amount int, p_ref text default null)
returns table (reservation_id uuid, remaining int, resets_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  j public.sync_jobs := public._job_for_state(p_job, p_token); c public.connections; pk text := public._budget_period_key();
  lim int; room int; u public.budget_usage; rid uuid; left_now int; why text;
begin
  if p_amount is null or p_amount not between 1 and 1000 then raise exception 'invalid amount' using errcode = '22023'; end if;
  select * into c from public.connections where id = j.connection_id;
  if c.id is null or c.status in ('pending','disconnecting','disconnected') then raise exception 'connection_unavailable' using errcode = 'LEASE'; end if;
  -- take today's row lock FIRST; the limit is computed afterwards, so a cap change committed while we waited is seen
  insert into public.budget_usage (workspace_id, pool, period_key, limit_snapshot)
  values (j.workspace_id, 'cj', pk, public._budget_limit_for(j.workspace_id, c.points_total, c.max_daily_points_pct))
    on conflict (workspace_id, pool, period_key) do update set updated_at = now();
  lim := public._budget_limit_for(j.workspace_id, c.points_total, c.max_daily_points_pct);
  room := public._budget_floor_room(j.workspace_id);
  update public.budget_usage set reserved = reserved + p_amount, limit_snapshot = lim, updated_at = now()
   where workspace_id = j.workspace_id and pool = 'cj' and period_key = pk
     and used + reserved + p_amount <= lim and (room is null or reserved + p_amount <= room)
  returning * into u;
  if not found then
    update public.budget_usage set limit_snapshot = lim where workspace_id = j.workspace_id and pool = 'cj' and period_key = pk returning * into u;
    why := case when u.used + u.reserved + p_amount > lim then 'daily_limit' else 'cj_reserve' end;
    left_now := greatest(least(lim - u.used - u.reserved, room - u.reserved), 0);
    perform public._job_event(j, 'budget_blocked', 'warn', 'workspace',
                              case when why = 'daily_limit' then 'Daily CJ points limit reached' else 'Stopped to keep CJ points for your other tools' end,
                              jsonb_build_object('reason', why, 'points', left_now));
    reservation_id := null; remaining := left_now; resets_at := public._budget_resets_at();
    return next; return;
  end if;
  insert into public.budget_reservations (workspace_id, pool, period_key, amount, job_id, ref, expires_at)
  values (j.workspace_id, 'cj', pk, p_amount, j.id, left(p_ref, 60), now() + interval '15 minutes') returning id into rid;
  insert into public.budget_ledger (workspace_id, pool, period_key, kind, delta, reservation_id, job_id) values (j.workspace_id, 'cj', pk, 'reserve', p_amount, rid, j.id);
  left_now := greatest(least(u.limit_snapshot - u.used - u.reserved, room - u.reserved), 0);
  update public.budget_usage set warned_at = now()
   where workspace_id = j.workspace_id and pool = 'cj' and period_key = pk and warned_at is null
     and limit_snapshot > 0 and (used + reserved)::bigint * 100 >= limit_snapshot::bigint * 80;
  if found then
    perform public._job_event(j, 'budget_warning', 'warn', 'workspace', '80 % of today’s CJ points limit is in use', jsonb_build_object('points', left_now));
  end if;
  reservation_id := rid; remaining := left_now; resets_at := public._budget_resets_at();
  return next;
end $$;

-- ───────────────────────────── scheduling: the alert allowance follows the cap ─────────────────────────────
create or replace function public.enqueue_due_webhook_refreshes(p_window_seconds int default 600)
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  n public.worker_nodes := public._caller_node();
  win int := least(greatest(coalesce(p_window_seconds, 600), 0), 3600);
  c record; pids text[]; spent int; avail int; room int; jid uuid; added int := 0;
begin
  delete from public.webhook_inbox where received_at < now() - interval '24 hours';
  delete from public.webhook_hints h where h.first_seen_at < now() - interval '24 hours'
     or not exists (select 1 from public.catalog_tracked t where t.workspace_id = h.workspace_id and t.cj_pid = h.cj_pid and t.active);
  for c in
    select cn.* from public.connections cn join public.connection_private p on p.connection_id = cn.id
     where p.worker_node_id = n.id and cn.status = 'active' and cn.webhook_state = 'on'
       and exists (select 1 from public.webhook_hints h where h.connection_id = cn.id and h.first_seen_at <= now() - make_interval(secs => win))
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'webhook_refresh' and x.status in ('queued','running'))
  loop
    select coalesce(sum(points_used), 0)::int into spent from public.sync_jobs
     where workspace_id = c.workspace_id and kind = 'webhook_refresh'
       and created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc');
    avail := least(public._budget_limit_for(c.workspace_id, c.points_total, c.max_daily_points_pct) * 30 / 100 - spent,
                   public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct));
    room := least(avail / 10, 25);
    if room < 1 then continue; end if;
    select array_agg(d.cj_pid) into pids from (
      select h.cj_pid from public.webhook_hints h where h.connection_id = c.id order by h.first_seen_at, h.cj_pid limit room) d;
    if pids is null then continue; end if;
    jid := null;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned)
    values (c.workspace_id, c.id, 'webhook_refresh', 'system', 120, jsonb_build_object('pids', to_jsonb(pids)),
            'CJ reported changes: ' || cardinality(pids) || case when cardinality(pids) = 1 then ' product' else ' products' end, cardinality(pids))
    on conflict do nothing returning id into jid;
    if jid is null then continue; end if;
    delete from public.webhook_hints where workspace_id = c.workspace_id and cj_pid = any(pids);
    added := added + 1;
  end loop;
  return added;
end $$;

-- ───────────────────────────── client reads ─────────────────────────────
drop function public.budget_status(uuid);
create function public.budget_status(p_workspace uuid)
returns table (period_key text, used int, reserved int, "limit" int, remaining int, resets_at timestamptz,
               share_pct smallint, ceiling_pct smallint, cap_pct smallint, override_until timestamptz,
               cj_total int, cj_remaining int, cj_used_today int, cj_seen_at timestamptz,
               reserve_points int, floor_room int, state text, blocked_by text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.budget_usage; c public.connections; pk text := public._budget_period_key(); base smallint; room int; share_left int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace) then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into u from public.budget_usage b where b.workspace_id = p_workspace and b.pool = 'cj' and b.period_key = pk;
  select * into c from public.connections x where x.workspace_id = p_workspace and x.provider = 'cj' and x.status <> 'disconnected' limit 1;
  base := coalesce(c.max_daily_points_pct, 60);
  period_key := pk; used := coalesce(u.used, 0); reserved := coalesce(u.reserved, 0); resets_at := public._budget_resets_at();
  ceiling_pct := public._budget_ceiling(p_workspace, base);
  share_pct := public._budget_share(p_workspace, base);
  select w.cap_pct into cap_pct from public.workspace_budget_caps w where w.workspace_id = p_workspace and w.pool = 'cj';
  select o.expires_at into override_until from public.budget_overrides o where o.workspace_id = p_workspace and o.pool = 'cj' and o.expires_at > now();
  if c.id is null then
    "limit" := coalesce(u.limit_snapshot, 0); remaining := 0; state := 'none';
    return next; return;
  end if;
  "limit" := public._budget_limit(c.points_total, share_pct);
  cj_total := c.points_total; cj_remaining := c.points_remaining; cj_used_today := c.points_used_today; cj_seen_at := c.points_seen_at;
  reserve_points := public._budget_reserve_points(c.points_total);
  room := public._budget_floor_room(p_workspace);
  share_left := greatest("limit" - used - reserved, 0);
  floor_room := case when room is null then null else greatest(room - reserved, 0) end;
  remaining := least(share_left, floor_room);                                  -- least() ignores a null floor_room
  state := case when remaining < 10 then 'blocked'                             -- 10 = the cheapest paid call
                when remaining < 50 or (used + reserved)::bigint * 100 >= "limit"::bigint * 80 then 'warning'
                else 'ok' end;
  blocked_by := case when remaining >= 50 then null when floor_room is not null and floor_room < share_left then 'reserve' else 'share' end;
  return next;
end $$;

-- Points per day and per kind of work. Runs as the caller: row-level security limits it to their workspaces.
create function public.budget_breakdown(p_workspace uuid)
returns table (period_key text, kind text, points int)
language sql stable security invoker set search_path = public, pg_temp as $$
  select l.period_key, coalesce(j.kind, 'other'), sum(l.delta)::int
    from public.budget_ledger l
    left join public.sync_jobs j on j.id = l.job_id
   where l.workspace_id = p_workspace and l.pool = 'cj' and l.kind in ('reserve','settle','refund')
     and l.period_key >= to_char((now() at time zone 'utc') - interval '29 days', 'YYYY-MM-DD')
   group by 1, 2
  having sum(l.delta) <> 0
   order by 1 desc, 3 desc
$$;

-- One line per hold (what the append-only ledger entries add up to) and one per limit change, newest first.
create function public.budget_receipts(p_workspace uuid, p_limit int default 100)
returns table (entry_id bigint, at timestamptz, period_key text, job_id uuid, job_kind text, points int, held int, status text, pct int)
language sql stable security invoker set search_path = public, pg_temp as $$
  with g as (
    select max(l.id) as entry_id, min(l.created_at) as at, min(l.period_key) as period_key, (array_agg(l.job_id order by l.id))[1] as job_id,
           sum(l.delta)::int as points, coalesce(sum(l.delta) filter (where l.kind = 'reserve'), 0)::int as held,
           case when bool_or(l.kind = 'cap') then 'cap' when bool_or(l.kind = 'override') then 'override'
                when bool_or(l.kind = 'refund') then 'returned' when bool_or(l.kind = 'settle') then 'charged'
                when bool_or(l.kind = 'expire') then 'assumed' else 'held' end as status,
           max((l.meta ->> 'pct')::int) filter (where l.kind in ('cap','override')) as pct
      from public.budget_ledger l
     where l.workspace_id = p_workspace and l.pool = 'cj'
       and l.period_key >= to_char((now() at time zone 'utc') - interval '29 days', 'YYYY-MM-DD')
     group by coalesce(l.reservation_id::text, 'e' || l.id::text))
  select g.entry_id, g.at, g.period_key, g.job_id, j.kind, g.points, g.held, g.status, g.pct
    from g left join public.sync_jobs j on j.id = g.job_id
   order by g.entry_id desc
   limit least(greatest(coalesce(p_limit, 100), 1), 200)
$$;

-- ───────────────────────────── limit changes ─────────────────────────────
-- Admins and owners lower the share (10-60 %), or pass null to go back to the ceiling.
create function public.budget_set_cap(p_workspace uuid, p_pct int)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare old smallint; c public.connections; pk text := public._budget_period_key();
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_pct is not null and p_pct not between 10 and 60 then raise exception 'invalid cap' using errcode = '22023'; end if;
  perform 1 from public.workspaces where id = p_workspace for no key update;        -- one limit change at a time per workspace
  select cap_pct into old from public.workspace_budget_caps where workspace_id = p_workspace and pool = 'cj';
  if old is not distinct from p_pct::smallint then return; end if;                  -- nothing to change, nothing to log
  if p_pct is null then
    delete from public.workspace_budget_caps where workspace_id = p_workspace and pool = 'cj';
  else
    insert into public.workspace_budget_caps (workspace_id, pool, cap_pct, set_by) values (p_workspace, 'cj', p_pct, auth.uid())
      on conflict (workspace_id, pool) do update set cap_pct = excluded.cap_pct, set_by = excluded.set_by, set_at = now();
  end if;
  select * into c from public.connections where workspace_id = p_workspace and provider = 'cj' and status <> 'disconnected' limit 1;
  if c.id is not null then                                                          -- waits for a reservation in progress
    update public.budget_usage set limit_snapshot = public._budget_limit_for(p_workspace, c.points_total, c.max_daily_points_pct), updated_at = now()
     where workspace_id = p_workspace and pool = 'cj' and period_key = pk;
  end if;
  insert into public.budget_ledger (workspace_id, pool, period_key, kind, delta, meta)
  values (p_workspace, 'cj', pk, 'cap', 0, jsonb_build_object('pct', p_pct, 'by', auth.uid()));
  perform public._emit_event(p_workspace, c.id, auth.uid(), 'budget_cap_set', 'info', 'workspace',
                             case when p_pct is null then 'Own CJ points cap removed' else 'Own CJ points cap set to ' || p_pct || ' %' end, '{}'::jsonb, null);
end $$;

-- Platform staff only (a row in platform_admins): raise a workspace's ceiling to 61-80 % until a date, or null to withdraw it.
create function public.budget_override(p_workspace uuid, p_pct int, p_reason text default null, p_expires_at timestamptz default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.connections; pk text := public._budget_period_key(); why text := btrim(coalesce(p_reason, ''));
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_platform_admin() then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  perform 1 from public.workspaces where id = p_workspace for no key update;
  if not found then raise exception 'no such workspace' using errcode = '22023'; end if;
  if p_pct is null then
    delete from public.budget_overrides where workspace_id = p_workspace and pool = 'cj';
    if not found then return; end if;
  else
    if p_pct not between 61 and 80 then raise exception 'invalid override' using errcode = '22023'; end if;
    if char_length(why) not between 5 and 200 then raise exception 'a reason is required' using errcode = '22023'; end if;
    if p_expires_at is null or p_expires_at <= now() or p_expires_at > now() + interval '90 days' then
      raise exception 'an expiry within 90 days is required' using errcode = '22023';
    end if;
    insert into public.budget_overrides (workspace_id, pool, pct, reason, set_by, expires_at) values (p_workspace, 'cj', p_pct, why, auth.uid(), p_expires_at)
      on conflict (workspace_id, pool) do update set pct = excluded.pct, reason = excluded.reason, set_by = excluded.set_by, expires_at = excluded.expires_at, created_at = now();
  end if;
  select * into c from public.connections where workspace_id = p_workspace and provider = 'cj' and status <> 'disconnected' limit 1;
  if c.id is not null then
    update public.budget_usage set limit_snapshot = public._budget_limit_for(p_workspace, c.points_total, c.max_daily_points_pct), updated_at = now()
     where workspace_id = p_workspace and pool = 'cj' and period_key = pk;
  end if;
  -- the reason stays out of the ledger and the member-visible events
  insert into public.budget_ledger (workspace_id, pool, period_key, kind, delta, meta)
  values (p_workspace, 'cj', pk, 'override', 0, jsonb_build_object('pct', p_pct, 'until', p_expires_at, 'by', auth.uid()));
  perform public._emit_event(p_workspace, c.id, auth.uid(), 'budget_override', 'warn', 'admin',
                             case when p_pct is null then 'Staff override of the CJ points share withdrawn' else 'Staff raised the CJ points share to ' || p_pct || ' %' end,
                             case when p_pct is null then '{}'::jsonb else jsonb_build_object('reason', why) end, null);
end $$;

revoke all on function public.budget_status(uuid)                                  from public, anon, authenticated;
revoke all on function public.budget_breakdown(uuid)                               from public, anon, authenticated;
revoke all on function public.budget_receipts(uuid, int)                           from public, anon, authenticated;
revoke all on function public.budget_set_cap(uuid, int)                            from public, anon, authenticated;
revoke all on function public.budget_override(uuid, int, text, timestamptz)        from public, anon, authenticated;
grant execute on function public.budget_status(uuid)                               to authenticated;
grant execute on function public.budget_breakdown(uuid)                            to authenticated;
grant execute on function public.budget_receipts(uuid, int)                        to authenticated;
grant execute on function public.budget_set_cap(uuid, int)                         to authenticated;
grant execute on function public.budget_override(uuid, int, text, timestamptz)     to authenticated;   -- re-checks staff inside

commit;
