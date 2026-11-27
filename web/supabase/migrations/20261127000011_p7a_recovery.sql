-- S7a: a connection recovers by itself after CJ's address limit; CJ outages pause automatic updates instead of switching
-- them off; access tokens renew 30 days ahead and repeated failures are shown; a health check for staff.
begin;

alter table public.connections
  add column status_since timestamptz not null default now(),
  add column refresh_wait_until timestamptz,
  add column refresh_wait_count smallint not null default 0 check (refresh_wait_count between 0 and 100),
  add column refresh_wait_reason text check (refresh_wait_reason is null or char_length(refresh_wait_reason) <= 40),
  add column token_renewal_failures smallint not null default 0 check (token_renewal_failures between 0 and 100);

-- When the current status began (retries rewrite last_error_at, so it cannot say that). Becoming active ends any wait.
create or replace function public.connections_status_since() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  new.status_since := now();
  if new.status = 'active' then
    new.refresh_wait_until := null;
    new.refresh_wait_reason := null;
  end if;
  return new;
end $$;
create trigger connections_status_since before update of status on public.connections
  for each row when (old.status is distinct from new.status) execute function public.connections_status_since();

-- ───────────────────────────── recovery from the address limit ─────────────────────────────
-- A running job proved access again with a free call. Only a key that has itself been fully validated may be reopened here;
-- a key that has not (new or replaced) still has to go through 'validate', with the one-account-one-workspace check.
create or replace function public.connection_reopen(p_job uuid, p_token uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  update public.connections c set status = 'active', status_code = null, status_message = null, last_success_at = now()
   where c.id = j.connection_id and c.status = 'waiting_capacity' and c.last_validated_at is not null
     and exists (select 1 from public.connection_secrets s where s.connection_id = c.id and s.kind = 'api_key'
                    and c.last_validated_at >= coalesce(s.rotated_at, s.created_at));
  if found then
    perform public._job_event(j, 'connection_recovered', 'info', 'workspace', 'CJ allowed access again', jsonb_build_object('status', 'active'));
    return true;
  end if;
  return exists (select 1 from public.connections where id = j.connection_id and status = 'active');
end $$;

-- Backstop for a connection left waiting with no job to retry it: a full validation every 30 minutes (free CJ calls).
create or replace function public.enqueue_due_recoveries() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n public.worker_nodes := public._caller_node(); added int;
begin
  with due as (
    select cn.id, cn.workspace_id
      from public.connections cn
      join public.connection_private p on p.connection_id = cn.id
     where p.worker_node_id = n.id and cn.status = 'waiting_capacity'
       and coalesce(cn.last_error_at, cn.status_since) <= now() - interval '30 minutes'
       and exists (select 1 from public.connection_secrets s where s.connection_id = cn.id and s.kind = 'api_key')
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.status in ('queued','running'))
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'validate' and x.trigger = 'schedule'
                          and x.created_at > now() - interval '30 minutes')
  ), ins as (
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority)
    select workspace_id, id, 'validate', 'schedule', 10 from due
    on conflict do nothing
    returning 1
  )
  select count(*)::int into added from ins;
  return added;
end $$;

-- ───────────────────────────── access renewal that keeps failing ─────────────────────────────
create or replace function public.sync_jobs_token_watch() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare n smallint;
begin
  if new.status = 'succeeded' then
    update public.connections set token_renewal_failures = 0 where id = new.connection_id and token_renewal_failures <> 0;
  elsif new.status = 'failed' and new.kind = 'token_refresh' then
    update public.connections set token_renewal_failures = least(token_renewal_failures + 1, 100)
     where id = new.connection_id and status not in ('disconnecting','disconnected')
    returning token_renewal_failures into n;
    if n = 3 then
      perform public._emit_event(new.workspace_id, new.connection_id, null, 'token_renewal_failing', 'error', 'workspace',
                                 'Renewing CJ access keeps failing', jsonb_build_object('code', new.error_code, 'count', n), null);
    end if;
  end if;
  return new;
end $$;
create trigger sync_jobs_token_watch after update of status on public.sync_jobs
  for each row when (new.kind in ('token_refresh','validate') and old.status is distinct from new.status)
  execute function public.sync_jobs_token_watch();
-- a replaced key starts with a clean record (its validation succeeds, which resets the count)

-- renewal starts 30 days ahead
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
       -- from 30 days ahead (once a day, and not right after a validation); in the last 3 days regardless, at most hourly
       and (cn.access_expires_at <= now() + interval '3 days'
            or (cn.access_expires_at <= now() + interval '30 days' and cn.last_validated_at <= now() - interval '24 hours'))
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'token_refresh'
                          and (x.status in ('queued','running')
                               or x.created_at > now() - case when cn.access_expires_at <= now() + interval '3 days'
                                                              then interval '1 hour' else interval '24 hours' end))
  ), ins as (
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority)
    select workspace_id, id, 'token_refresh', 'schedule', 50 from due
    on conflict do nothing
    returning 1
  )
  select count(*)::int into added from ins;
  return added;
end $$;

-- ───────────────────────────── automatic updates: outages wait, other failures still trip the breaker ─────────────────────────────
create or replace function public.sync_jobs_refresh_breaker() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare n smallint; waits smallint;
begin
  if new.status in ('succeeded','partially_failed') then
    update public.connections
       set refresh_failures = case when new.kind = 'refresh' then 0 else refresh_failures end,
           refresh_wait_until = null, refresh_wait_count = 0, refresh_wait_reason = null
     where id = new.connection_id
       and (refresh_wait_count <> 0 or refresh_wait_until is not null or (new.kind = 'refresh' and refresh_failures <> 0));
  elsif new.status = 'failed' and coalesce(new.error_code, '') in ('cj_unavailable','ip_limit','rate_limit','quota') then
    -- CJ's side, not the user's settings: wait longer each time (30 min doubling to 6 h) and never switch updates off for it
    update public.connections
       set refresh_wait_count = least(refresh_wait_count + 1, 100),
           refresh_wait_until = now() + make_interval(mins => least(360, 30 * (2 ^ least(refresh_wait_count, 10))::int)),
           refresh_wait_reason = new.error_code
     where id = new.connection_id and status not in ('disconnecting','disconnected')
    returning refresh_wait_count into waits;
    -- what this run did not update is due again as soon as the wait ends, not a whole interval later
    update public.catalog_tracked t set refresh_attempted_at = null
     where t.workspace_id = new.workspace_id and (new.params -> 'pids') ? t.cj_pid
       and not exists (select 1 from public.sync_job_items i where i.job_id = new.id and i.item_key = 'pid:' || t.cj_pid and i.status = 'succeeded');
    if waits = 1 then
      perform public._emit_event(new.workspace_id, new.connection_id, null, 'refresh_waiting', 'warn', 'workspace',
                                 'Automatic updates are waiting for CJ', jsonb_build_object('code', new.error_code), null);
    end if;
  elsif new.status = 'failed' and new.kind = 'refresh' and coalesce(new.error_code, '') not in ('budget_exceeded','run_points_cap') then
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
drop trigger sync_jobs_refresh_breaker on public.sync_jobs;
create trigger sync_jobs_refresh_breaker after update of status on public.sync_jobs
  for each row when (new.kind in ('refresh','webhook_refresh') and old.status is distinct from new.status)
  execute function public.sync_jobs_refresh_breaker();

create or replace function public.enqueue_due_refreshes()
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n public.worker_nodes := public._caller_node(); c record; pids text[]; room int; jid uuid; added int := 0;
begin
  for c in
    select cn.* from public.connections cn join public.connection_private p on p.connection_id = cn.id
     where p.worker_node_id = n.id and cn.provider = 'cj' and cn.status = 'active' and cn.refresh_every_hours is not null
       and (cn.refresh_wait_until is null or cn.refresh_wait_until <= now())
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
       and (cn.refresh_wait_until is null or cn.refresh_wait_until <= now())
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
  update public.connections set refresh_every_hours = p_hours, refresh_failures = 0, refresh_paused_reason = null,
         refresh_wait_until = null, refresh_wait_count = 0, refresh_wait_reason = null where id = c.id;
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
  new.refresh_wait_until := null;
  new.refresh_wait_count := 0;
  new.refresh_wait_reason := null;
  new.token_renewal_failures := 0;
  new.webhook_state := 'off';
  perform public._webhook_reset(new.workspace_id, new.id);
  return new;
end $$;

-- ───────────────────────────── health check for staff ─────────────────────────────
-- Run by the database owner (scripts/health-check.sh); no client or worker role may call it. Ids, states, codes and counts only.
create or replace function public.ops_health() returns jsonb
language sql stable set search_path = public, pg_temp as $$
  with q as (
    select j.*, c.status as conn_status from public.sync_jobs j join public.connections c on c.id = j.connection_id
     where j.status in ('queued','running')
  ), overdue as (
    -- due for more than 10 minutes and not claimed, or "running" with nobody renewing the lease for 10 minutes
    select id, connection_id, kind, status,
           floor(extract(epoch from now() - case when status = 'queued' then run_after else lease_expires_at end) / 60)::int as minutes
      from q
     where (status = 'queued' and run_after <= now() - interval '10 minutes'
              and conn_status not in ('pending','suspended','invalid_credentials','disconnecting','disconnected'))
        or (status = 'running' and lease_expires_at <= now() - interval '10 minutes')
  ), stuck as (
    select id as connection_id, workspace_id, status, floor(extract(epoch from now() - status_since) / 60)::int as minutes
      from public.connections
     where (status = 'waiting_capacity' and status_since <= now() - interval '60 minutes')
        or (status = 'verifying' and status_since <= now() - interval '20 minutes')
        or (status = 'disconnecting' and status_since <= now() - interval '15 minutes')
  )
  select jsonb_build_object(
    'checked_at', now(),
    'queue', jsonb_build_object(
       'due', (select count(*) from q where status = 'queued' and run_after <= now()),
       'later', (select count(*) from q where status = 'queued' and run_after > now()),
       'running', (select count(*) from q where status = 'running'),
       'blocked_by_user', (select count(*) from q where status = 'queued' and conn_status in ('suspended','invalid_credentials')),
       'oldest_due_minutes', (select floor(extract(epoch from now() - min(run_after)) / 60)::int from q where status = 'queued' and run_after <= now())),
    'overdue', coalesce((select jsonb_agg(jsonb_build_object('job_id', id, 'connection_id', connection_id, 'kind', kind, 'status', status, 'minutes', minutes) order by minutes desc)
                           from (select * from overdue order by minutes desc limit 20) o), '[]'::jsonb),
    'overdue_count', (select count(*) from overdue),
    'stuck', coalesce((select jsonb_agg(to_jsonb(s) order by s.minutes desc) from (select * from stuck order by minutes desc limit 20) s), '[]'::jsonb),
    'stuck_count', (select count(*) from stuck),
    'failures_24h', coalesce((select jsonb_object_agg(code, n) from (
       select coalesce(error_code, 'unknown') as code, count(*) as n from public.sync_jobs
        where status = 'failed' and finished_at > now() - interval '24 hours' group by 1) f), '{}'::jsonb),
    'engines', coalesce((select jsonb_agg(jsonb_build_object('label', label, 'status', status,
       'seen_minutes_ago', floor(extract(epoch from now() - last_seen_at) / 60)::int) order by label) from public.worker_nodes), '[]'::jsonb))
$$;

-- ───────────────────────────── grants (default is none) ─────────────────────────────
revoke all on function public.connections_status_since()      from public, anon, authenticated;
revoke all on function public.connection_reopen(uuid, uuid)   from public, anon, authenticated;
revoke all on function public.enqueue_due_recoveries()        from public, anon, authenticated;
revoke all on function public.sync_jobs_token_watch()         from public, anon, authenticated;
revoke all on function public.ops_health()                    from public, anon, authenticated, service_role;
grant execute on function public.connection_reopen(uuid, uuid) to cj_worker;
grant execute on function public.enqueue_due_recoveries()      to cj_worker;

commit;
