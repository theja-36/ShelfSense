-- Rollback for 20261127000011_p7a_recovery.sql (local/dev use). Run as the database owner.
-- Removes recovery, outage waiting, the renewal watch and the health check, and restores the S6 behaviour.
-- No data is deleted except the new columns. The web and worker code must be reverted with it.
begin;

drop trigger if exists connections_status_since on public.connections;
drop trigger if exists sync_jobs_token_watch on public.sync_jobs;
drop function if exists public.ops_health();
drop function if exists public.connections_status_since();
drop function if exists public.sync_jobs_token_watch();
drop function if exists public.enqueue_due_recoveries();
drop function if exists public.connection_reopen(uuid, uuid);

create or replace function public.enqueue_due_token_refreshes()
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n public.worker_nodes := public._caller_node(); added int;
begin
  with due as (
    select cn.id, cn.workspace_id
      from public.connections cn
      join public.connection_private p on p.connection_id = cn.id
     where p.worker_node_id = n.id and cn.status = 'active' and cn.access_expires_at is not null
       and cn.access_expires_at <= now() + interval '3 days'
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'token_refresh' and x.status in ('queued','running'))
  ), ins as (
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority)
    select workspace_id, id, 'token_refresh', 'schedule', 50 from due
    on conflict do nothing
    returning 1
  )
  select count(*)::int into added from ins;
  return added;
end $$;

create or replace function public.sync_jobs_refresh_breaker() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare n smallint;
begin
  if new.status in ('succeeded','partially_failed') then
    update public.connections set refresh_failures = 0 where id = new.connection_id and refresh_failures <> 0;
  elsif new.status = 'failed' and coalesce(new.error_code, '') not in ('budget_exceeded','run_points_cap') then
    update public.connections set refresh_failures = least(refresh_failures + 1, 100)
     where id = new.connection_id and refresh_every_hours is not null
    returning refresh_failures into n;
    if n >= 5 then
      update public.connections set refresh_every_hours = null, refresh_failures = 0, refresh_paused_reason = left(coalesce(new.error_code, 'error'), 40)
       where id = new.connection_id;
      perform public._emit_event(new.workspace_id, new.connection_id, null, 'refresh_paused', 'error', 'workspace',
                                 'Automatic updates turned off after repeated failures', jsonb_build_object('code', new.error_code, 'count', n), null);
    end if;
  end if;
  return new;
end $$;

create or replace function public.enqueue_due_refreshes()
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n public.worker_nodes := public._caller_node(); c record; pids text[]; room int; jid uuid; added int := 0;
begin
  for c in
    select cn.* from public.connections cn join public.connection_private p on p.connection_id = cn.id
     where p.worker_node_id = n.id and cn.provider = 'cj' and cn.status = 'active' and cn.refresh_every_hours is not null
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'refresh' and x.status in ('queued','running'))
  loop
    room := least(public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct) / 10, 25);
    if room < 1 then continue; end if;
    select array_agg(d.cj_pid) into pids from (
      select t.cj_pid from public.catalog_tracked t
        join public.catalog_products cp on cp.workspace_id = t.workspace_id and cp.cj_pid = t.cj_pid
       where t.workspace_id = c.workspace_id and t.active and cp.availability <> 'unavailable'
         and (cp.hydrated_at is null or cp.hydrated_at <= now() - make_interval(hours => c.refresh_every_hours))
         and (t.refresh_attempted_at is null or t.refresh_attempted_at <= now() - make_interval(hours => c.refresh_every_hours))
       order by cp.hydrated_at nulls first, t.cj_pid
       limit room) d;
    if pids is null then continue; end if;
    jid := null;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned)
    values (c.workspace_id, c.id, 'refresh', 'schedule', 150, jsonb_build_object('pids', to_jsonb(pids)),
            'Scheduled update: ' || cardinality(pids) || case when cardinality(pids) = 1 then ' product' else ' products' end, cardinality(pids))
    on conflict do nothing returning id into jid;
    if jid is null then continue; end if;
    update public.catalog_tracked set refresh_attempted_at = now() where workspace_id = c.workspace_id and cj_pid = any(pids);
    added := added + 1;
  end loop;
  return added;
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

create or replace function public.connection_set_refresh(p_connection uuid, p_hours smallint)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.connections;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into c from public.connections where id = p_connection for update;
  if not found or not public.is_member(c.workspace_id, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if c.provider <> 'cj' then raise exception 'invalid params' using errcode = '22023'; end if;
  if p_hours is not null and p_hours not in (6,12,24,48,168) then raise exception 'invalid params' using errcode = '22023'; end if;
  if c.status in ('disconnected','disconnecting') or (p_hours is not null and c.status <> 'active') then
    raise exception 'connection_not_active' using errcode = '55000';
  end if;
  update public.connections set refresh_every_hours = p_hours, refresh_failures = 0, refresh_paused_reason = null where id = c.id;
  if p_hours is null then
    update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = c.id and kind = 'refresh' and status = 'queued';
  end if;
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'refresh_schedule_set', 'info', 'workspace',
                             case when p_hours is null then 'Automatic updates turned off' else 'Automatic updates scheduled' end,
                             jsonb_build_object('count', coalesce(p_hours, 0)), null);
end $$;

create or replace function public.connections_removed_cleanup() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.refresh_every_hours := null;
  new.refresh_failures := 0;
  new.refresh_paused_reason := null;
  new.webhook_state := 'off';
  perform public._webhook_reset(new.workspace_id, new.id);
  return new;
end $$;

drop trigger sync_jobs_refresh_breaker on public.sync_jobs;
create trigger sync_jobs_refresh_breaker after update of status on public.sync_jobs
  for each row when (new.kind = 'refresh' and old.status is distinct from new.status)
  execute function public.sync_jobs_refresh_breaker();

alter table public.connections
  drop column if exists status_since,
  drop column if exists refresh_wait_until,
  drop column if exists refresh_wait_count,
  drop column if exists refresh_wait_reason,
  drop column if exists token_renewal_failures;

commit;
