-- S7b: saved searches that run by hand or on a schedule, and one list of everything that failed and has not succeeded since.
-- Scheduling stays in the sync engine. A scheduled run is its own job kind ('saved_search') so it never takes the place of a
-- search a person starts, and it gives way to that search between pages.
begin;

-- ───────────────────────────── saved searches ─────────────────────────────
create table public.saved_searches (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 60),
  params        jsonb not null check (jsonb_typeof(params) = 'object' and pg_column_size(params) < 2048),
  every_hours   smallint check (every_hours in (12, 24, 48, 168)),
  next_run_at   timestamptz,
  last_run_at   timestamptz,
  skipped_at    timestamptz,                                   -- last time a due run was held back for lack of points
  failures      smallint not null default 0 check (failures between 0 and 100),
  paused_reason text check (paused_reason is null or char_length(paused_reason) <= 40),
  created_by    uuid references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check ((every_hours is null) = (next_run_at is null))
);
create unique index saved_searches_ws_name on public.saved_searches (workspace_id, lower(name));
create index saved_searches_due on public.saved_searches (next_run_at) where every_hours is not null;
create trigger saved_searches_updated_at before update on public.saved_searches for each row execute function public.set_updated_at();

alter table public.saved_searches enable row level security;
revoke all on public.saved_searches from public, anon, authenticated;
grant select on public.saved_searches to authenticated;
create policy saved_searches_read on public.saved_searches for select to authenticated using (public.is_member(workspace_id));

alter table public.sync_jobs add column search_id uuid references public.saved_searches(id) on delete set null;
create index sync_jobs_search_idx on public.sync_jobs (search_id, created_at desc) where search_id is not null;
grant select (search_id) on public.sync_jobs to authenticated;

alter table public.sync_jobs drop constraint sync_jobs_kind_check;
alter table public.sync_jobs add constraint sync_jobs_kind_check
  check (kind in ('validate','token_refresh','discovery','hydrate','refresh','webhook_refresh','webhook_sync','saved_search'));

alter table public.sync_job_items drop constraint sync_job_items_status_check;
alter table public.sync_job_items add constraint sync_job_items_status_check
  check (status in ('pending','running','succeeded','failed','dead','retried','dismissed'));

-- Newest listings first (CJ orderBy 3), whatever the caller sent: a repeated search is for finding what is new.
create or replace function public._saved_search_params(p jsonb) returns jsonb
language sql immutable set search_path = pg_catalog, public as $$
  select public._discovery_params(p) || jsonb_build_object('orderBy', 3)
$$;

-- p_every_hours null = saved only. A schedule is due at once, then every p_every_hours.
create or replace function public.saved_search_create(p_workspace uuid, p_name text, p_params jsonb, p_every_hours smallint default null)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare nm text; prm jsonb; sid uuid; cid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  nm := btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'));
  if char_length(nm) not between 1 and 60 then raise exception 'invalid name' using errcode = '22023'; end if;
  if p_every_hours is not null and p_every_hours not in (12,24,48,168) then raise exception 'invalid params' using errcode = '22023'; end if;
  prm := public._saved_search_params(p_params);
  perform 1 from public.workspaces where id = p_workspace for update;                             -- serialises the count below
  if (select count(*) from public.saved_searches where workspace_id = p_workspace) >= 5 then
    raise exception 'search_limit' using errcode = '54000';
  end if;
  select id into cid from public.connections where workspace_id = p_workspace and provider = 'cj' and status = 'active';
  if p_every_hours is not null and cid is null then raise exception 'connection_not_active' using errcode = '55000'; end if;
  begin
    insert into public.saved_searches (workspace_id, name, params, every_hours, next_run_at, created_by)
    values (p_workspace, nm, prm, p_every_hours, case when p_every_hours is not null then now() end, auth.uid())
    returning id into sid;
  exception when unique_violation then
    raise exception 'name_taken' using errcode = '23505';
  end;
  perform public._emit_event(p_workspace, cid, auth.uid(), 'saved_search_created', 'info', 'workspace', 'Search saved',
                             jsonb_build_object('count', coalesce(p_every_hours, 0)), null);
  return sid;
end $$;

create or replace function public.saved_search_set_schedule(p_search uuid, p_every_hours smallint)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.saved_searches; cid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into s from public.saved_searches where id = p_search for update;
  if not found or not public.is_member(s.workspace_id, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_every_hours is not null and p_every_hours not in (12,24,48,168) then raise exception 'invalid params' using errcode = '22023'; end if;
  select id into cid from public.connections where workspace_id = s.workspace_id and provider = 'cj' and status = 'active';
  if p_every_hours is not null and cid is null then raise exception 'connection_not_active' using errcode = '55000'; end if;
  if s.every_hours is not distinct from p_every_hours and s.paused_reason is null then return; end if;
  update public.saved_searches
     set every_hours = p_every_hours, next_run_at = case when p_every_hours is not null then now() end,
         failures = 0, paused_reason = null, skipped_at = null
   where id = s.id;
  if p_every_hours is null then
    update public.sync_jobs set status = 'cancelled', finished_at = now() where search_id = s.id and kind = 'saved_search' and status = 'queued';
  end if;
  perform public._emit_event(s.workspace_id, cid, auth.uid(), 'saved_search_scheduled', 'info', 'workspace',
                             case when p_every_hours is null then 'Search schedule turned off' else 'Search scheduled' end,
                             jsonb_build_object('count', coalesce(p_every_hours, 0)), null);
end $$;

create or replace function public.saved_search_delete(p_search uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.saved_searches;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into s from public.saved_searches where id = p_search for update;
  if not found or not public.is_member(s.workspace_id, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  update public.sync_jobs set status = 'cancelled', finished_at = now() where search_id = s.id and kind = 'saved_search' and status = 'queued';
  update public.sync_jobs set cancel_requested = true where search_id = s.id and kind = 'saved_search' and status = 'running';
  delete from public.saved_searches where id = s.id;
  perform public._emit_event(s.workspace_id, null, auth.uid(), 'saved_search_deleted', 'info', 'workspace', 'Saved search deleted', '{}'::jsonb, null);
end $$;

-- A run a person asks for: an ordinary search (same queue, same priority), which does not move the schedule.
create or replace function public.saved_search_run(p_search uuid)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.saved_searches; c public.connections; jid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into s from public.saved_searches where id = p_search;
  if not found or not public.is_member(s.workspace_id, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into c from public.connections where workspace_id = s.workspace_id and provider = 'cj' and status <> 'disconnected' for update;
  if not found or c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = 'discovery' and status in ('queued','running')) then
    raise exception 'sync_busy' using errcode = '55000';
  end if;
  if public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct) < 50 then
    raise exception 'budget_exceeded' using errcode = '53400';
  end if;
  insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by, search_id)
  values (c.workspace_id, c.id, 'discovery', 'user', 100, s.params, left('Saved search: ' || s.name, 120), (s.params ->> 'maxPages')::int, auth.uid(), s.id)
  returning id into jid;
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Saved search run requested',
                             jsonb_build_object('kind', 'discovery', 'count', (s.params ->> 'maxPages')::int), null);
  return jid;
end $$;

-- Node-bound: queues at most one due search per connection. All scheduled searches together stay within 30 % of the daily limit,
-- and a run is only queued when all its pages fit; otherwise it stays due and is marked as held back.
create or replace function public.enqueue_due_saved_searches()
returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  n public.worker_nodes := public._caller_node();
  c record; s public.saved_searches; spent int; avail int; cost int; jid uuid; added int := 0;
  today timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
begin
  for c in
    select cn.* from public.connections cn join public.connection_private p on p.connection_id = cn.id
     where p.worker_node_id = n.id and cn.provider = 'cj' and cn.status = 'active'
       and (cn.refresh_wait_until is null or cn.refresh_wait_until <= now())
       and exists (select 1 from public.saved_searches x where x.workspace_id = cn.workspace_id and x.every_hours is not null and x.next_run_at <= now())
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'saved_search' and x.status in ('queued','running'))
  loop
    select coalesce(sum(points_used), 0)::int into spent from public.sync_jobs
     where workspace_id = c.workspace_id and kind = 'saved_search' and created_at >= today;
    avail := least(public._budget_limit_for(c.workspace_id, c.points_total, c.max_daily_points_pct) * 30 / 100 - spent,
                   public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct));
    for s in
      select * from public.saved_searches where workspace_id = c.workspace_id and every_hours is not null and next_run_at <= now()
       order by next_run_at, created_at, id for update skip locked
    loop
      cost := (s.params ->> 'maxPages')::int * 50;
      if cost > avail then
        if s.skipped_at is null or s.skipped_at < today then
          update public.saved_searches set skipped_at = now() where id = s.id;
          perform public._emit_event(c.workspace_id, c.id, null, 'saved_search_skipped', 'warn', 'workspace',
                                     'A scheduled search is waiting for CJ points', jsonb_build_object('points', cost), null);
        end if;
        continue;
      end if;
      jid := null;
      insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, search_id)
      values (c.workspace_id, c.id, 'saved_search', 'schedule', 150, s.params, left('Scheduled search: ' || s.name, 120), (s.params ->> 'maxPages')::int, s.id)
      on conflict do nothing returning id into jid;
      if jid is null then exit; end if;
      update public.saved_searches set last_run_at = now(), next_run_at = now() + make_interval(hours => s.every_hours), skipped_at = null where id = s.id;
      added := added + 1;
      exit;                                                                                       -- one at a time per connection
    end loop;
  end loop;
  return added;
end $$;

-- True when a scheduled run should hand the connection back because something more urgent (a person's run) is waiting.
create or replace function public.job_should_yield(p_job uuid, p_token uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  return j.kind = 'saved_search' and exists (
    select 1 from public.sync_jobs q where q.connection_id = j.connection_id and q.status = 'queued' and q.run_after <= now() and q.priority < j.priority);
end $$;

-- ───────────────────────────── scheduled runs are searches ─────────────────────────────
-- Same bodies as before; only the accepted job kinds (and the wording of the start event) change.
do $do$
declare fn text; def text;
begin
  foreach fn in array array['public.discovery_begin(uuid, uuid)', 'public.discovery_commit_page(uuid, uuid, int, int, int, jsonb)',
                            'public.discovery_fail_page(uuid, uuid, int, text, text, int)'] loop
    def := pg_get_functiondef(fn::regprocedure);
    if position('if j.kind <> ''discovery'' then' in def) = 0 then raise exception 'unexpected definition of %', fn; end if;
    def := replace(def, 'if j.kind <> ''discovery'' then', 'if j.kind not in (''discovery'',''saved_search'') then');
    if fn = 'public.discovery_begin(uuid, uuid)' then
      if position('''Discovery started'', jsonb_build_object(''kind'', ''discovery''' in def) = 0 then raise exception 'unexpected definition of %', fn; end if;
      def := replace(def, '''Discovery started'', jsonb_build_object(''kind'', ''discovery''',
                     'case when j.kind = ''saved_search'' then ''Scheduled search started'' else ''Discovery started'' end, jsonb_build_object(''kind'', j.kind');
    end if;
    execute def;
  end loop;
end $do$;

create or replace function public.complete_job(p_job uuid, p_token uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; final text; visible boolean;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then return false; end if;
  visible := j.kind in ('discovery','saved_search','hydrate','refresh','webhook_refresh');
  final := case when j.cancel_requested then 'cancelled'
                when visible and exists (select 1 from public.sync_job_items i where i.job_id = j.id and i.status in ('failed','dead')) then 'partially_failed'
                else 'succeeded' end;
  update public.sync_jobs
     set status = final, finished_at = now(), locked_by = null, locked_node = null, lease_token = null, locked_at = null,
         heartbeat_at = null, lease_expires_at = null, error_code = null, error_message = null
   where id = j.id;
  perform public._job_event(j, case final when 'succeeded' then 'job_succeeded' when 'partially_failed' then 'job_partial' else 'job_cancelled' end, 'info',
                            case when visible then 'workspace' else 'admin' end,
                            case final when 'succeeded' then 'Job completed'
                                       when 'partially_failed' then case when j.kind in ('discovery','saved_search') then 'Job completed with failed pages' else 'Job completed with failed products' end
                                       else 'Job superseded' end,
                            jsonb_build_object('kind', j.kind, 'attempt', j.attempts));
  return true;
end $$;

create or replace function public.cancel_sync_job(p_job uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into j from public.sync_jobs where id = p_job for update;
  if not found or j.kind not in ('discovery','saved_search','hydrate','refresh','webhook_refresh') or not public.is_member(j.workspace_id, 'member') then
    raise exception 'insufficient privilege' using errcode = '42501';
  end if;
  if j.status = 'queued' then
    update public.sync_jobs set status = 'cancelled', finished_at = now() where id = j.id;
  elsif j.status = 'running' then
    update public.sync_jobs set cancel_requested = true where id = j.id;
  else
    return j.status;
  end if;
  perform public._emit_event(j.workspace_id, j.connection_id, auth.uid(), 'sync_cancel_requested', 'info', 'workspace',
                             case j.kind when 'hydrate' then 'Product details cancelled' when 'discovery' then 'Discovery cancelled'
                                         when 'saved_search' then 'Scheduled search cancelled' else 'Product update cancelled' end,
                             jsonb_build_object('kind', j.kind), null);
  return case when j.status = 'queued' then 'cancelled' else 'cancelling' end;
end $$;

create or replace function public.request_retry_failed(p_job uuid)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; c public.connections; pages int[]; pids text[]; jid uuid; new_kind text; searching boolean;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into j from public.sync_jobs where id = p_job;
  if not found or j.kind not in ('discovery','saved_search','hydrate','refresh','webhook_refresh') or not public.is_member(j.workspace_id, 'member') then
    raise exception 'insufficient privilege' using errcode = '42501';
  end if;
  select * into c from public.connections where id = j.connection_id for update;
  if c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;
  searching := j.kind in ('discovery','saved_search');
  new_kind := case when searching then 'discovery' else 'hydrate' end;
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = new_kind and status in ('queued','running')) then
    raise exception 'sync_busy' using errcode = '55000';
  end if;
  if searching then
    select array_agg(substring(item_key from 6)::int order by substring(item_key from 6)::int) into pages
      from public.sync_job_items where job_id = j.id and status in ('failed','dead');
    if pages is null then raise exception 'nothing_to_retry' using errcode = '55000'; end if;
    if public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct) < 50 then
      raise exception 'budget_exceeded' using errcode = '53400';
    end if;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by, search_id)
    values (c.workspace_id, c.id, 'discovery', 'user', 100, j.params || jsonb_build_object('pages', to_jsonb(pages)),
            left('Retry: ' || coalesce(j.title, 'discovery'), 120), cardinality(pages), auth.uid(), j.search_id)
    returning id into jid;
    perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Retry of failed pages requested',
                               jsonb_build_object('kind', 'discovery', 'count', cardinality(pages)), null);
  else
    select array_agg(substring(item_key from 5) order by substring(item_key from 5)) into pids
      from public.sync_job_items where job_id = j.id and status in ('failed','dead');
    if pids is null then raise exception 'nothing_to_retry' using errcode = '55000'; end if;
    if public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct) < 10 then
      raise exception 'budget_exceeded' using errcode = '53400';
    end if;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by)
    values (c.workspace_id, c.id, 'hydrate', 'user', 100, jsonb_build_object('pids', to_jsonb(pids)),
            left('Retry: ' || coalesce(j.title, 'details'), 120), cardinality(pids), auth.uid())
    returning id into jid;
    perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Retry of failed products requested',
                               jsonb_build_object('kind', 'hydrate', 'count', cardinality(pids)), null);
  end if;
  update public.sync_job_items set status = 'retried' where job_id = j.id and status in ('failed','dead');
  return jid;
end $$;

-- ───────────────────────────── what a failed run never got to ─────────────────────────────
-- A run that stops as a whole (points, CJ outage, rejected key, engine gone) leaves no row for what it had not reached. Record
-- those pages and products as failed, so they appear in the failed list and can be retried.
create or replace function public._record_unreached(j public.sync_jobs, p_code text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare code text := case when p_code ~ '^[A-Za-z0-9_.-]{1,40}$' then p_code else 'error' end; planned int;
begin
  if code = 'cancelled' or j.kind not in ('discovery','saved_search','hydrate','refresh','webhook_refresh') then return; end if;
  if not exists (select 1 from public.connections c where c.id = j.connection_id and c.status not in ('disconnecting','disconnected')) then return; end if;
  if j.kind in ('discovery','saved_search') then
    -- pages_planned is read from the row, not from j: committing a page lowers it when CJ has fewer results than asked for
    select pages_planned into planned from public.sync_jobs where id = j.id;
    insert into public.sync_job_items (job_id, workspace_id, connection_id, item_key, status, last_error_code)
    select j.id, j.workspace_id, j.connection_id, 'page:' || g.page, 'failed', code
      from (select value::int as page from jsonb_array_elements_text(case when jsonb_typeof(j.params -> 'pages') = 'array' then j.params -> 'pages' else '[]'::jsonb end)
            union
            select generate_series(1, least(coalesce(planned, (j.params ->> 'maxPages')::int, 0), 5)) where not j.params ? 'pages') g
     where g.page between 1 and 1000
    on conflict (job_id, item_key) do nothing;
  else
    insert into public.sync_job_items (job_id, workspace_id, connection_id, item_key, status, last_error_code)
    select j.id, j.workspace_id, j.connection_id, 'pid:' || p.pid, 'failed', code
      from jsonb_array_elements_text(case when jsonb_typeof(j.params -> 'pids') = 'array' then j.params -> 'pids' else '[]'::jsonb end) as p(pid)
     where p.pid ~ '^[A-Za-z0-9_-]{1,64}$'
    on conflict (job_id, item_key) do nothing;
  end if;
end $$;

create or replace function public._job_terminal_failure(j public.sync_jobs, p_code text, p_msg text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if j.kind = 'validate' then
    update public.connections
       set status = 'error', status_code = left(p_code, 40), status_message = left(public.redact_text(p_msg), 300), last_error_at = now()
     where id = j.connection_id and status = 'verifying';
  elsif j.kind = 'webhook_sync' then
    update public.connections set webhook_state = 'off' where id = j.connection_id and webhook_state = 'pending';
  end if;
  perform public._record_unreached(j, p_code);
  perform public._job_event(j, 'job_failed', 'error', 'workspace', coalesce(p_msg, 'Job failed'), jsonb_build_object('kind', j.kind, 'code', left(p_code, 40), 'attempt', j.attempts));
end $$;

-- ───────────────────────────── outages and repeated failures ─────────────────────────────
create or replace function public.sync_jobs_refresh_breaker() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare n smallint; waits smallint; until_at timestamptz;
begin
  if new.status in ('succeeded','partially_failed') then
    update public.connections
       set refresh_failures = case when new.kind = 'refresh' then 0 else refresh_failures end,
           refresh_wait_until = null, refresh_wait_count = 0, refresh_wait_reason = null
     where id = new.connection_id
       and (refresh_wait_count <> 0 or refresh_wait_until is not null or (new.kind = 'refresh' and refresh_failures <> 0));
    if new.kind = 'saved_search' then
      update public.saved_searches set failures = 0 where id = new.search_id and failures <> 0;
    end if;
  elsif new.status = 'failed' and coalesce(new.error_code, '') in ('cj_unavailable','ip_limit','rate_limit','quota') then
    -- CJ's side, not the user's settings: wait longer each time (30 min doubling to 6 h) and never switch anything off for it
    update public.connections
       set refresh_wait_count = least(refresh_wait_count + 1, 100),
           refresh_wait_until = now() + make_interval(mins => least(360, 30 * (2 ^ least(refresh_wait_count, 10))::int)),
           refresh_wait_reason = new.error_code
     where id = new.connection_id and status not in ('disconnecting','disconnected')
    returning refresh_wait_count, refresh_wait_until into waits, until_at;
    -- what this run did not do is due again as soon as the wait ends, not a whole interval later
    update public.catalog_tracked t set refresh_attempted_at = null
     where t.workspace_id = new.workspace_id and (new.params -> 'pids') ? t.cj_pid
       and not exists (select 1 from public.sync_job_items i where i.job_id = new.id and i.item_key = 'pid:' || t.cj_pid and i.status = 'succeeded');
    if new.kind = 'saved_search' and until_at is not null then
      update public.saved_searches set next_run_at = until_at where id = new.search_id and every_hours is not null;
    end if;
    if waits = 1 then
      perform public._emit_event(new.workspace_id, new.connection_id, null, 'refresh_waiting', 'warn', 'workspace',
                                 case when new.kind = 'saved_search' then 'Scheduled searches are waiting for CJ' else 'Automatic updates are waiting for CJ' end,
                                 jsonb_build_object('code', new.error_code), null);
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
  elsif new.status = 'failed' and new.kind = 'saved_search' and coalesce(new.error_code, '') not in ('budget_exceeded','run_points_cap','cancelled') then
    update public.saved_searches set failures = least(failures + 1, 100)
     where id = new.search_id and every_hours is not null
    returning failures into n;
    if n >= 5 then
      update public.saved_searches set every_hours = null, next_run_at = null, failures = 0, skipped_at = null,
             paused_reason = left(coalesce(new.error_code, 'error'), 40)
       where id = new.search_id;
      perform public._emit_event(new.workspace_id, new.connection_id, null, 'saved_search_paused', 'error', 'workspace',
                                 'A search schedule was turned off after repeated failures', jsonb_build_object('code', new.error_code, 'count', n), null);
    end if;
  end if;
  return new;
end $$;
drop trigger sync_jobs_refresh_breaker on public.sync_jobs;
create trigger sync_jobs_refresh_breaker after update of status on public.sync_jobs
  for each row when (new.kind in ('refresh','webhook_refresh','saved_search') and old.status is distinct from new.status)
  execute function public.sync_jobs_refresh_breaker();

-- Removing the CJ connection turns every search schedule off; the saved searches themselves stay.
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
  if new.provider = 'cj' then
    update public.saved_searches set every_hours = null, next_run_at = null, failures = 0, paused_reason = null, skipped_at = null
     where workspace_id = new.workspace_id;
  end if;
  return new;
end $$;

-- ───────────────────────────── the failed list ─────────────────────────────
-- One row per product, or per page of one search, whose LATEST failure has not been dismissed, is not being fetched right now,
-- and has not succeeded since. Item ids only ever grow and runs of a connection are serial, so a higher id means "later".
create or replace function public._open_failures(p_workspace uuid)
returns table (item_id bigint, job_id uuid, job_kind text, item_key text, code text, failed_at timestamptz, search_id uuid, base_params jsonb, job_title text, ident text)
language sql stable security definer set search_path = public, pg_temp as $$
  with latest as (
    select distinct on (x.ident) x.*
      from (select i.id, i.job_id, i.item_key, i.status, i.last_error_code, i.created_at, j.kind, j.status as job_status, j.search_id, j.title,
                   j.params - 'pages' as base,
                   case when i.item_key like 'page:%' then i.item_key || '|' || md5((j.params - 'pages')::text) else i.item_key end as ident
              from public.sync_job_items i join public.sync_jobs j on j.id = i.job_id
             where i.workspace_id = p_workspace and i.status in ('failed','dead','retried','dismissed')) x
     order by x.ident, x.id desc
  )
  select l.id, l.job_id, l.kind, l.item_key, l.last_error_code, l.created_at, l.search_id, l.base, l.title, l.ident
    from latest l
   where l.status <> 'dismissed' and l.job_status not in ('queued','running')
     and case when l.item_key like 'pid:%' then
           not exists (select 1 from public.sync_job_items s where s.workspace_id = p_workspace and s.item_key = l.item_key and s.status = 'succeeded' and s.id > l.id)
           and not exists (select 1 from public.catalog_products p where p.workspace_id = p_workspace and p.cj_pid = substring(l.item_key from 5) and p.hydrated_at > l.created_at)
           and not exists (select 1 from public.sync_jobs q where q.workspace_id = p_workspace and q.status in ('queued','running')
                              and q.kind in ('hydrate','refresh','webhook_refresh') and (q.params -> 'pids') ? substring(l.item_key from 5))
         else
           -- the same page of the same search succeeded later, or a later complete run of that search reached the end without it
           not exists (select 1 from public.sync_job_items s join public.sync_jobs r on r.id = s.job_id
                        where s.workspace_id = p_workspace and s.status = 'succeeded' and s.id > l.id and r.kind in ('discovery','saved_search')
                          and (r.params - 'pages') = l.base
                          and (s.item_key = l.item_key or (r.status = 'succeeded' and not r.params ? 'pages')))
           and not exists (select 1 from public.sync_jobs q where q.workspace_id = p_workspace and q.status in ('queued','running')
                              and q.kind in ('discovery','saved_search') and (q.params - 'pages') = l.base
                              and (not q.params ? 'pages' or (q.params -> 'pages') @> to_jsonb(substring(l.item_key from 6)::int)))
         end
$$;

-- group_key is what can be retried together: 'products', or the pages of one search.
create or replace function public.failed_items(p_workspace uuid, p_limit int default 200)
returns table (item_id bigint, job_id uuid, job_kind text, item_key text, code text, failed_at timestamptz, label text, group_key text, group_label text, total bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace) then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  return query
    select f.item_id, f.job_id, f.job_kind, f.item_key, f.code, f.failed_at,
           case when f.item_key like 'pid:%' then coalesce(p.title, substring(f.item_key from 5)) else 'Page ' || substring(f.item_key from 6) end,
           case when f.item_key like 'pid:%' then 'products' else 'search:' || md5(f.base_params::text) end,
           case when f.item_key like 'pid:%' then 'Products'
                else coalesce('Saved search: ' || s.name, regexp_replace(coalesce(f.job_title, 'Search'), '^(Retry: |Scheduled search: |Saved search: )+', '')) end,
           count(*) over ()
      from public._open_failures(p_workspace) f
      left join public.catalog_products p on f.item_key like 'pid:%' and p.workspace_id = p_workspace and p.cj_pid = substring(f.item_key from 5)
      left join public.saved_searches s on s.id = f.search_id
     order by f.item_id desc
     limit least(greatest(coalesce(p_limit, 200), 1), 500);
end $$;

-- Retry chosen entries: up to 25 products, or up to 20 pages of ONE search. Always started by a person, at a person's priority.
create or replace function public.request_retry_items(p_workspace uuid, p_items bigint[])
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.connections; products int; pages_n int; bases int; idents text[]; pids text[]; pages int[];
  base jsonb; ttl text; sid uuid; jid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_items is null or cardinality(p_items) not between 1 and 200 then raise exception 'invalid params' using errcode = '22023'; end if;
  select * into c from public.connections where workspace_id = p_workspace and provider = 'cj' and status <> 'disconnected' for update;
  if not found or c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;

  select count(*) filter (where f.item_key like 'pid:%'), count(*) filter (where f.item_key like 'page:%'),
         count(distinct f.base_params) filter (where f.item_key like 'page:%'), array_agg(f.ident),
         array_agg(substring(f.item_key from 5) order by f.item_key) filter (where f.item_key like 'pid:%'),
         array_agg(substring(f.item_key from 6)::int order by substring(f.item_key from 6)::int) filter (where f.item_key like 'page:%')
    into products, pages_n, bases, idents, pids, pages
    from public._open_failures(p_workspace) f where f.item_id = any(p_items);
  if idents is null then raise exception 'nothing_to_retry' using errcode = '55000'; end if;
  if (products > 0 and pages_n > 0) or bases > 1 then raise exception 'mixed_selection' using errcode = '22023'; end if;
  if products > 25 or pages_n > 20 then raise exception 'too_many' using errcode = '22023'; end if;
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = case when products > 0 then 'hydrate' else 'discovery' end
                and status in ('queued','running')) then
    raise exception 'sync_busy' using errcode = '55000';
  end if;
  if public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct) < (case when products > 0 then 10 else 50 end) then
    raise exception 'budget_exceeded' using errcode = '53400';
  end if;

  if products > 0 then
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by)
    values (c.workspace_id, c.id, 'hydrate', 'user', 100, jsonb_build_object('pids', to_jsonb(pids)),
            'Retry: ' || products || case when products = 1 then ' product' else ' products' end, products, auth.uid())
    returning id into jid;
  else
    select f.base_params, f.job_title, f.search_id into base, ttl, sid
      from public._open_failures(p_workspace) f where f.item_id = any(p_items) order by f.item_id desc limit 1;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by, search_id)
    values (c.workspace_id, c.id, 'discovery', 'user', 100, base || jsonb_build_object('pages', to_jsonb(pages)),
            left('Retry: ' || regexp_replace(coalesce(ttl, 'Search'), '^(Retry: )+', ''), 120), pages_n, auth.uid(), sid)
    returning id into jid;
  end if;
  update public.sync_job_items i set status = 'retried'
    from public.sync_jobs j
   where j.id = i.job_id and i.workspace_id = p_workspace and i.status in ('failed','dead')
     and (case when i.item_key like 'page:%' then i.item_key || '|' || md5((j.params - 'pages')::text) else i.item_key end) = any(idents);
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Retry of failed items requested',
                             jsonb_build_object('kind', case when products > 0 then 'hydrate' else 'discovery' end, 'count', coalesce(nullif(products, 0), pages_n)), null);
  return jid;
end $$;

-- Take entries off the list. A new failure of the same product or page puts it back.
create or replace function public.dismiss_failed_items(p_workspace uuid, p_items bigint[])
returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare idents text[];
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_items is null or cardinality(p_items) not between 1 and 500 then raise exception 'invalid params' using errcode = '22023'; end if;
  select array_agg(f.ident) into idents from public._open_failures(p_workspace) f where f.item_id = any(p_items);
  if idents is null then return 0; end if;
  update public.sync_job_items i set status = 'dismissed'
    from public.sync_jobs j
   where j.id = i.job_id and i.workspace_id = p_workspace and i.status in ('failed','dead','retried')
     and (case when i.item_key like 'page:%' then i.item_key || '|' || md5((j.params - 'pages')::text) else i.item_key end) = any(idents);
  perform public._emit_event(p_workspace, null, auth.uid(), 'failed_items_dismissed', 'info', 'workspace', 'Failed items dismissed',
                             jsonb_build_object('count', cardinality(idents)), null);
  return cardinality(idents);
end $$;

-- ───────────────────────────── privileges ─────────────────────────────
revoke all on function public._saved_search_params(jsonb), public._record_unreached(public.sync_jobs, text), public._open_failures(uuid)
  from public, anon, authenticated;
revoke all on function public.saved_search_create(uuid, text, jsonb, smallint), public.saved_search_set_schedule(uuid, smallint),
  public.saved_search_delete(uuid), public.saved_search_run(uuid), public.failed_items(uuid, int),
  public.request_retry_items(uuid, bigint[]), public.dismiss_failed_items(uuid, bigint[]) from public, anon;
grant execute on function public.saved_search_create(uuid, text, jsonb, smallint), public.saved_search_set_schedule(uuid, smallint),
  public.saved_search_delete(uuid), public.saved_search_run(uuid), public.failed_items(uuid, int),
  public.request_retry_items(uuid, bigint[]), public.dismiss_failed_items(uuid, bigint[]) to authenticated;
revoke all on function public.enqueue_due_saved_searches(), public.job_should_yield(uuid, uuid) from public, anon, authenticated;
grant execute on function public.enqueue_due_saved_searches(), public.job_should_yield(uuid, uuid) to cj_worker;

commit;
