-- Rollback for 20261127000010_p6_budget.sql (local/dev use). Run as the database owner.
-- Removes own caps, overrides and the Usage page functions and restores the S4/S5b budget behaviour (no reserve for other CJ
-- tools). DESTROYS the caps and overrides. Ledger rows are append-only: if any limit change was ever recorded, the old kind
-- list cannot be restored, so it is added NOT VALID (old rows kept, new 'cap'/'override' rows refused).
-- The web code must be reverted with it.
begin;

drop function if exists public.budget_override(uuid, int, text, timestamptz);
drop function if exists public.budget_set_cap(uuid, int);
drop function if exists public.budget_receipts(uuid, int);
drop function if exists public.budget_breakdown(uuid);
drop function if exists public.budget_status(uuid);

create or replace function public._budget_remaining(p_workspace uuid, p_total int, p_pct smallint) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select greatest(coalesce((select limit_snapshot - used - reserved from public.budget_usage
                             where workspace_id = p_workspace and pool = 'cj' and period_key = public._budget_period_key()),
                           public._budget_limit(p_total, p_pct)), 0)
$$;

create or replace function public.budget_status(p_workspace uuid)
returns table (period_key text, used int, reserved int, "limit" int, remaining int, resets_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.budget_usage; c public.connections; pk text := public._budget_period_key(); lim int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace) then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into u from public.budget_usage where workspace_id = p_workspace and pool = 'cj' and budget_usage.period_key = pk;
  if found then lim := u.limit_snapshot;
  else
    select * into c from public.connections where workspace_id = p_workspace and provider = 'cj' and status <> 'disconnected' limit 1;
    lim := case when c.id is null then 0 else public._budget_limit(c.points_total, c.max_daily_points_pct) end;
  end if;
  period_key := pk; used := coalesce(u.used, 0); reserved := coalesce(u.reserved, 0); "limit" := lim;
  remaining := greatest(lim - coalesce(u.used, 0) - coalesce(u.reserved, 0), 0); resets_at := public._budget_resets_at();
  return next;
end $$;

create or replace function public.reserve_budget(p_job uuid, p_token uuid, p_amount int, p_ref text default null)
returns table (reservation_id uuid, remaining int, resets_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); c public.connections; pk text := public._budget_period_key(); lim int; u public.budget_usage; rid uuid;
begin
  if p_amount is null or p_amount not between 1 and 1000 then raise exception 'invalid amount' using errcode = '22023'; end if;
  select * into c from public.connections where id = j.connection_id;
  if c.id is null or c.status in ('pending','disconnecting','disconnected') then raise exception 'connection_unavailable' using errcode = 'LEASE'; end if;
  lim := public._budget_limit(c.points_total, c.max_daily_points_pct);
  insert into public.budget_usage (workspace_id, pool, period_key, limit_snapshot) values (j.workspace_id, 'cj', pk, lim)
    on conflict (workspace_id, pool, period_key) do update set limit_snapshot = excluded.limit_snapshot, updated_at = now();   -- takes the row lock
  update public.budget_usage set reserved = reserved + p_amount, updated_at = now()
   where workspace_id = j.workspace_id and pool = 'cj' and period_key = pk and used + reserved + p_amount <= limit_snapshot
  returning * into u;
  if not found then
    select * into u from public.budget_usage where workspace_id = j.workspace_id and pool = 'cj' and period_key = pk;
    perform public._job_event(j, 'budget_blocked', 'warn', 'workspace', 'Daily CJ points limit reached',
                              jsonb_build_object('reason', 'daily_limit', 'points', greatest(u.limit_snapshot - u.used - u.reserved, 0)));
    reservation_id := null; remaining := greatest(u.limit_snapshot - u.used - u.reserved, 0); resets_at := public._budget_resets_at();
    return next; return;
  end if;
  insert into public.budget_reservations (workspace_id, pool, period_key, amount, job_id, ref, expires_at)
  values (j.workspace_id, 'cj', pk, p_amount, j.id, left(p_ref, 60), now() + interval '15 minutes') returning id into rid;
  insert into public.budget_ledger (workspace_id, pool, period_key, kind, delta, reservation_id, job_id) values (j.workspace_id, 'cj', pk, 'reserve', p_amount, rid, j.id);
  reservation_id := rid; remaining := greatest(u.limit_snapshot - u.used - u.reserved, 0); resets_at := public._budget_resets_at();
  return next;
end $$;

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
    avail := least(public._budget_limit(c.points_total, c.max_daily_points_pct) * 30 / 100 - spent,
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

revoke all on function public.budget_status(uuid) from public, anon, authenticated;
grant execute on function public.budget_status(uuid) to authenticated;

drop function if exists public._budget_floor_room(uuid);
drop function if exists public._budget_reserve_points(int);
drop function if exists public._budget_limit_for(uuid, int, smallint);
drop function if exists public._budget_share(uuid, smallint);
drop function if exists public._budget_ceiling(uuid, smallint);
drop table if exists public.budget_overrides;
drop table if exists public.workspace_budget_caps;
alter table public.budget_usage drop column if exists warned_at;

alter table public.budget_ledger drop constraint budget_ledger_kind_check;
do $$
begin
  if exists (select 1 from public.budget_ledger where kind in ('cap','override')) then
    alter table public.budget_ledger add constraint budget_ledger_kind_check check (kind in ('reserve','settle','refund','expire')) not valid;
  else
    alter table public.budget_ledger add constraint budget_ledger_kind_check check (kind in ('reserve','settle','refund','expire'));
  end if;
end $$;

commit;
