-- Phase 3 / S5b: tracked products, scheduled refresh, CJ change alerts (webhooks), product subscriptions, CJ-side teardown.
-- Invariants:
--   * Only the worker ever decrypts the webhook HMAC key (Vault kind 'webhook_key'). The web tier stores the raw message and its
--     signature without being able to verify it.
--   * inbox_insert_webhook is the ONLY function the anon role may execute. It never raises and never says why it dropped something.
--   * A webhook is a HINT, never data: it can only make us re-query a product this workspace already tracks. Spend caused by
--     webhooks is capped at 30 % of the daily limit.
--   * Scheduled refresh and alerts are OFF until an admin turns them on. Nothing is changed in the CJ account before that.
--   * Losing the webhook key (disconnect or key replacement) turns alerts off here.
-- Design: docs/05-phase3-byok-cj-plan.md §2, §3 ; docs/06-phase3-review-and-sessions.md §9

-- ───────────────────────────── job kinds ─────────────────────────────
alter table public.sync_jobs drop constraint sync_jobs_kind_check;
alter table public.sync_jobs add constraint sync_jobs_kind_check
  check (kind in ('validate','token_refresh','discovery','hydrate','refresh','webhook_refresh','webhook_sync'));
create index sync_jobs_ws_kind_idx on public.sync_jobs (workspace_id, kind, created_at desc);

-- ───────────────────────────── connections: schedule + alert state ─────────────────────────────
alter table public.connections
  add column refresh_every_hours smallint check (refresh_every_hours is null or refresh_every_hours in (6,12,24,48,168)),
  add column refresh_failures smallint not null default 0 check (refresh_failures between 0 and 100),
  add column refresh_paused_reason text check (refresh_paused_reason is null or char_length(refresh_paused_reason) <= 40);
alter table public.connections drop constraint connections_webhook_state_check;
alter table public.connections add constraint connections_webhook_state_check
  check (webhook_state in ('off','pending','on','closed','disabling'));

-- ───────────────────────────── tracked products ─────────────────────────────
-- active=false means "untracked, but CJ still holds a subscription for it": the row goes once it has been unsubscribed.
create table public.catalog_tracked (
  workspace_id uuid not null,
  cj_pid text not null check (cj_pid ~ '^[A-Za-z0-9_-]{1,64}$'),
  tracked_by uuid references auth.users on delete set null,
  active boolean not null default true,
  subscribed boolean not null default false,
  subscribed_at timestamptz,
  subscribe_attempted_at timestamptz,
  refresh_attempted_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (workspace_id, cj_pid),
  foreign key (workspace_id, cj_pid) references public.catalog_products (workspace_id, cj_pid) on delete cascade
);
alter table public.catalog_tracked enable row level security;
revoke all on public.catalog_tracked from anon, authenticated, public;
grant select on public.catalog_tracked to authenticated;
create policy catalog_tracked_read on public.catalog_tracked for select to authenticated using (public.is_member(workspace_id));

-- ───────────────────────────── webhook inbox + hints (never client-readable) ─────────────────────────────
create table public.webhook_inbox (
  id bigserial primary key,
  workspace_id uuid not null,
  connection_id uuid not null,
  received_at timestamptz not null default now(),
  sign text not null check (char_length(sign) <= 100),
  body text check (body is null or octet_length(body) <= 65536),          -- cleared as soon as it has been processed
  body_sha256 text not null,
  status text not null default 'pending' check (status in ('pending','done','rejected')),
  unique (connection_id, body_sha256),
  foreign key (connection_id, workspace_id) references public.connections (id, workspace_id) on delete cascade
);
create index webhook_inbox_pending_idx on public.webhook_inbox (id) where status = 'pending';
create index webhook_inbox_recent_idx on public.webhook_inbox (connection_id, received_at desc);

create table public.webhook_hints (
  workspace_id uuid not null,
  connection_id uuid not null,
  cj_pid text not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  hits int not null default 1,
  primary key (workspace_id, cj_pid),
  foreign key (connection_id, workspace_id) references public.connections (id, workspace_id) on delete cascade
);
alter table public.webhook_inbox enable row level security;
alter table public.webhook_hints enable row level security;
revoke all on public.webhook_inbox, public.webhook_hints from anon, authenticated, public;
revoke all on sequence public.webhook_inbox_id_seq from anon, authenticated, public;

-- ───────────────────────────── cleanup: alerts cannot outlive the key that verifies them ─────────────────────────────
create or replace function public._webhook_reset(p_workspace uuid, p_connection uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from public.catalog_tracked where workspace_id = p_workspace and not active;
  update public.catalog_tracked set subscribed = false, subscribed_at = null, subscribe_attempted_at = null where workspace_id = p_workspace;
  delete from public.webhook_inbox where connection_id = p_connection;
  delete from public.webhook_hints where connection_id = p_connection;
end $$;

create or replace function public.connection_secrets_webhook_off() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare ws uuid;
begin
  -- on a cascading delete the connection row is already gone: the update matches nothing and nothing else happens
  update public.connections set webhook_state = 'off' where id = old.connection_id and webhook_state <> 'off' returning workspace_id into ws;
  if ws is not null then
    perform public._webhook_reset(ws, old.connection_id);
    perform public._emit_event(ws, old.connection_id, null, 'webhook_disabled', 'warn', 'workspace',
                               'CJ change alerts turned off here because the stored key was replaced or removed',
                               jsonb_build_object('reason', 'key_changed'), null);
  end if;
  return old;
end $$;
create trigger connection_secrets_webhook_off after delete on public.connection_secrets
  for each row when (old.kind = 'webhook_key') execute function public.connection_secrets_webhook_off();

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
create trigger connections_removed_cleanup before update of status on public.connections
  for each row when (new.status in ('disconnecting','disconnected') and old.status is distinct from new.status)
  execute function public.connections_removed_cleanup();

revoke all on function public._webhook_reset(uuid, uuid)              from public, anon, authenticated;
revoke all on function public.connection_secrets_webhook_off()        from public, anon, authenticated;
revoke all on function public.connections_removed_cleanup()           from public, anon, authenticated;

-- ───────────────────────────── circuit breaker for scheduled refresh ─────────────────────────────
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
create trigger sync_jobs_refresh_breaker after update of status on public.sync_jobs
  for each row when (new.kind = 'refresh' and old.status is distinct from new.status)
  execute function public.sync_jobs_refresh_breaker();
revoke all on function public.sync_jobs_refresh_breaker() from public, anon, authenticated;

-- ───────────────────────────── client-callable ─────────────────────────────
-- Track / untrack up to 100 products of this workspace's catalog. Member+. Returns the number of tracked products.
create or replace function public.catalog_track_set(p_workspace uuid, p_pids text[], p_tracked boolean)
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare pids text[]; current int; adding int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_tracked is null or p_pids is null or cardinality(p_pids) = 0 or cardinality(p_pids) > 100 then raise exception 'invalid params' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_pids) p where p is null or p !~ '^[A-Za-z0-9_-]{1,64}$') then raise exception 'invalid params' using errcode = '22023'; end if;
  select array_agg(distinct p) into pids from unnest(p_pids) p;
  perform 1 from public.workspaces where id = p_workspace for update;                                              -- serialises the cap check
  if p_tracked then
    if exists (select 1 from unnest(pids) p where not exists (select 1 from public.catalog_products cp where cp.workspace_id = p_workspace and cp.cj_pid = p)) then
      raise exception 'invalid params' using errcode = '22023';
    end if;
    select count(*) into current from public.catalog_tracked where workspace_id = p_workspace and active;
    select count(*) into adding from unnest(pids) p
     where not exists (select 1 from public.catalog_tracked t where t.workspace_id = p_workspace and t.cj_pid = p and t.active);
    if current + adding > 200 then raise exception 'tracking_full' using errcode = '54000'; end if;
    insert into public.catalog_tracked (workspace_id, cj_pid, tracked_by)
    select p_workspace, p, auth.uid() from unnest(pids) p
    on conflict (workspace_id, cj_pid) do update set active = true, tracked_by = excluded.tracked_by, refresh_attempted_at = null;
  else
    delete from public.catalog_tracked where workspace_id = p_workspace and cj_pid = any(pids) and not subscribed;
    update public.catalog_tracked set active = false where workspace_id = p_workspace and cj_pid = any(pids) and subscribed;
    delete from public.webhook_hints where workspace_id = p_workspace and cj_pid = any(pids);
  end if;
  select count(*)::int into current from public.catalog_tracked where workspace_id = p_workspace and active;
  return current;
end $$;

-- Turn scheduled refresh on (6/12/24/48/168 hours) or off (null). Admin+.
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

-- Turn CJ change alerts on or off. Admin+. The worker does the CJ side (webhook registration + product subscriptions).
create or replace function public.connection_set_webhooks(p_connection uuid, p_enabled boolean)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.connections; st text;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into c from public.connections where id = p_connection for update;
  if not found or not public.is_member(c.workspace_id, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if c.provider <> 'cj' or p_enabled is null then raise exception 'invalid params' using errcode = '22023'; end if;
  if c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;

  if p_enabled then
    if c.webhook_state in ('pending','on') then return c.webhook_state; end if;
    if not exists (select 1 from public.connection_secrets where connection_id = c.id and kind = 'webhook_key') then
      raise exception 'no_secret' using errcode = '55000';
    end if;
    if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = 'webhook_sync' and trigger = 'user' and created_at > now() - interval '10 seconds') then
      raise exception 'too_soon' using errcode = '54000';
    end if;
    st := 'pending';
  else
    if c.webhook_state in ('off','disabling') then return c.webhook_state; end if;
    -- nothing was registered with CJ yet and nobody is registering right now: nothing to undo there
    if c.webhook_state = 'closed' or (c.webhook_state = 'pending'
        and not exists (select 1 from public.sync_jobs where connection_id = c.id and kind = 'webhook_sync' and status = 'running')) then
      st := 'off';
    else
      st := 'disabling';
    end if;
  end if;

  update public.connections set webhook_state = st where id = c.id;
  if st = 'off' then
    update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = c.id and kind = 'webhook_sync' and status = 'queued';
    perform public._webhook_reset(c.workspace_id, c.id);
  else
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, title, requested_by)
    values (c.workspace_id, c.id, 'webhook_sync', 'user', 40, 'CJ change alerts', auth.uid())
    on conflict do nothing;
  end if;
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), case when p_enabled then 'webhook_enable_requested' else 'webhook_disable_requested' end,
                             'info', 'workspace', case when p_enabled then 'CJ change alerts requested' else 'CJ change alerts being turned off' end,
                             jsonb_build_object('to', st), null);
  return st;
end $$;

-- Cancel: now also for refresh runs.
create or replace function public.cancel_sync_job(p_job uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into j from public.sync_jobs where id = p_job for update;
  if not found or j.kind not in ('discovery','hydrate','refresh','webhook_refresh') or not public.is_member(j.workspace_id, 'member') then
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
                             case j.kind when 'hydrate' then 'Product details cancelled' when 'discovery' then 'Discovery cancelled' else 'Product update cancelled' end,
                             jsonb_build_object('kind', j.kind), null);
  return case when j.status = 'queued' then 'cancelled' else 'cancelling' end;
end $$;

-- Retry: a new run for exactly the failed/dead items. Failed products of a refresh run are retried as an ordinary hydrate run.
create or replace function public.request_retry_failed(p_job uuid)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; c public.connections; pages int[]; pids text[]; jid uuid; new_kind text;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into j from public.sync_jobs where id = p_job;
  if not found or j.kind not in ('discovery','hydrate','refresh','webhook_refresh') or not public.is_member(j.workspace_id, 'member') then
    raise exception 'insufficient privilege' using errcode = '42501';
  end if;
  select * into c from public.connections where id = j.connection_id for update;
  if c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;
  new_kind := case when j.kind = 'discovery' then 'discovery' else 'hydrate' end;
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = new_kind and status in ('queued','running')) then
    raise exception 'sync_busy' using errcode = '55000';
  end if;
  if j.kind = 'discovery' then
    select array_agg(substring(item_key from 6)::int order by substring(item_key from 6)::int) into pages
      from public.sync_job_items where job_id = j.id and status in ('failed','dead');
    if pages is null then raise exception 'nothing_to_retry' using errcode = '55000'; end if;
    if public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct) < 50 then
      raise exception 'budget_exceeded' using errcode = '53400';
    end if;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by)
    values (c.workspace_id, c.id, 'discovery', 'user', 100, j.params || jsonb_build_object('pages', to_jsonb(pages)),
            left('Retry: ' || coalesce(j.title, 'discovery'), 120), cardinality(pages), auth.uid())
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

-- ───────────────────────────── the one anonymous entry point: store a raw webhook ─────────────────────────────
-- Never raises, never answers differently: a caller learns nothing about which connection or token exists.
create or replace function public.inbox_insert_webhook(p_connection uuid, p_path_token text, p_sign text, p_body text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.connections;
begin
  if p_connection is null or p_path_token is null or p_sign is null or p_body is null then return; end if;
  if p_path_token !~ '^[0-9a-f]{36}$' or p_sign !~ '^[A-Za-z0-9+/]{43}=$' then return; end if;       -- base64 of a SHA-256 MAC
  if octet_length(p_body) not between 2 and 65536 then return; end if;
  select cn.* into c from public.connections cn join public.connection_private p on p.connection_id = cn.id
   where cn.id = p_connection and p.webhook_path_token = p_path_token and cn.webhook_state in ('pending','on')
     and cn.status not in ('disconnecting','disconnected','suspended');
  if not found then return; end if;
  if (select count(*) from public.webhook_inbox where connection_id = c.id and received_at > now() - interval '1 minute') >= 120 then return; end if;
  if (select count(*) from public.webhook_inbox where connection_id = c.id and status = 'pending') >= 500 then return; end if;
  insert into public.webhook_inbox (workspace_id, connection_id, sign, body, body_sha256)
  values (c.workspace_id, c.id, p_sign, p_body, encode(sha256(convert_to(p_body, 'utf8')), 'hex'))
  on conflict (connection_id, body_sha256) do nothing;
end $$;

-- ───────────────────────────── worker-callable: hydrate now also serves refresh runs ─────────────────────────────
create or replace function public.hydrate_begin(p_job uuid, p_token uuid)
returns table (conn_status text, done_pids text[], points_used int)
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if j.kind not in ('hydrate','refresh','webhook_refresh') then raise exception 'invalid job kind' using errcode = '22023'; end if;
  select status into conn_status from public.connections where id = j.connection_id;
  select coalesce(array_agg(substring(item_key from 5) order by substring(item_key from 5)), '{}') into done_pids
    from public.sync_job_items where job_id = j.id and status in ('succeeded','dead');
  points_used := j.points_used;
  perform public._job_event(j, 'sync_started', 'info', 'workspace', case when j.kind = 'hydrate' then 'Product details started' else 'Product update started' end,
                            jsonb_build_object('kind', j.kind, 'attempt', j.attempts));
  return next;
end $$;

-- Same bodies as S5a; only the accepted job kinds change.
do $do$
declare fn text; def text;
begin
  foreach fn in array array['public.hydrate_commit_product(uuid, uuid, text, int, jsonb)', 'public.hydrate_fail_item(uuid, uuid, text, text, text, int, boolean)'] loop
    def := pg_get_functiondef(fn::regprocedure);
    if position('if j.kind <> ''hydrate'' then' in def) = 0 then raise exception 'unexpected definition of %', fn; end if;
    execute replace(def, 'if j.kind <> ''hydrate'' then', 'if j.kind not in (''hydrate'',''refresh'',''webhook_refresh'') then');
  end loop;
end $do$;

create or replace function public.complete_job(p_job uuid, p_token uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; final text; visible boolean;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then return false; end if;
  visible := j.kind in ('discovery','hydrate','refresh','webhook_refresh');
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
                                       when 'partially_failed' then case when j.kind = 'discovery' then 'Job completed with failed pages' else 'Job completed with failed products' end
                                       else 'Job superseded' end,
                            jsonb_build_object('kind', j.kind, 'attempt', j.attempts));
  return true;
end $$;

-- A terminal failure to REGISTER alerts leaves them off (the admin can try again). Failures while on / disabling are retried later.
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
  perform public._job_event(j, 'job_failed', 'error', 'workspace', coalesce(p_msg, 'Job failed'), jsonb_build_object('kind', j.kind, 'code', left(p_code, 40), 'attempt', j.attempts));
end $$;

-- ───────────────────────────── worker-callable: schedules ─────────────────────────────
-- Due scheduled refreshes for this node's connections: at most one run per connection, only as many products as today's budget allows.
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

-- Turns collected hints into at most one webhook_refresh run per connection, after a quiet window, within 30 % of the daily limit.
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

-- Queues the CJ-side work: registering / cancelling alerts, subscribing new products, unsubscribing untracked ones, renewals.
create or replace function public.enqueue_due_webhook_syncs()
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n public.worker_nodes := public._caller_node(); c record; diff boolean; jid uuid; added int := 0;
begin
  for c in
    select cn.* from public.connections cn join public.connection_private p on p.connection_id = cn.id
     where p.worker_node_id = n.id and cn.status = 'active' and cn.webhook_state in ('pending','on','disabling')
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'webhook_sync' and x.status in ('queued','running'))
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'webhook_sync' and x.status = 'failed'
                         and x.finished_at > now() - interval '15 minutes')
  loop
    if c.webhook_state = 'on' then
      diff := exists (select 1 from public.catalog_tracked t where t.workspace_id = c.workspace_id
                        and ((t.active and (not t.subscribed or t.subscribed_at < now() - interval '25 days')
                              and (t.subscribe_attempted_at is null or t.subscribe_attempted_at < now() - interval '24 hours'))
                          or (not t.active and t.subscribed)));
      if not diff then continue; end if;
    end if;
    if c.webhook_state <> 'pending' and public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct) < 10
       and exists (select 1 from public.catalog_tracked t where t.workspace_id = c.workspace_id) then continue; end if;
    jid := null;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, title)
    values (c.workspace_id, c.id, 'webhook_sync', 'system', 40, 'CJ change alerts')
    on conflict do nothing returning id into jid;
    if jid is not null then added := added + 1; end if;
  end loop;
  return added;
end $$;

-- ───────────────────────────── worker-callable: webhook_sync (fenced) ─────────────────────────────
-- Current state plus the next batch (≤ 100 each) of products to subscribe / unsubscribe. The path token leaves the database only here.
create or replace function public.webhook_sync_begin(p_job uuid, p_token uuid)
returns table (conn_status text, webhook_state text, path_token text, to_subscribe text[], to_unsubscribe text[])
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if j.kind <> 'webhook_sync' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  select c.status, c.webhook_state, p.webhook_path_token into conn_status, webhook_state, path_token
    from public.connections c join public.connection_private p on p.connection_id = c.id where c.id = j.connection_id;
  to_subscribe := '{}'; to_unsubscribe := '{}';
  if webhook_state in ('pending','on') then
    select coalesce(array_agg(d.cj_pid), '{}') into to_subscribe from (
      select t.cj_pid from public.catalog_tracked t
       where t.workspace_id = j.workspace_id and t.active and (not t.subscribed or t.subscribed_at < now() - interval '25 days')
         and (t.subscribe_attempted_at is null or t.subscribe_attempted_at < now() - interval '24 hours')
       order by t.cj_pid limit 100) d;
    select coalesce(array_agg(d.cj_pid), '{}') into to_unsubscribe from (
      select t.cj_pid from public.catalog_tracked t where t.workspace_id = j.workspace_id and not t.active and t.subscribed order by t.cj_pid limit 100) d;
  elsif webhook_state = 'disabling' then
    select coalesce(array_agg(d.cj_pid), '{}') into to_unsubscribe from (
      select t.cj_pid from public.catalog_tracked t where t.workspace_id = j.workspace_id and t.subscribed order by t.cj_pid limit 100) d;
  end if;
  return next;
end $$;

-- CJ accepted the registration. Only moves pending -> on (a disable requested meanwhile wins). Returns the state now in force.
create or replace function public.webhook_sync_registered(p_job uuid, p_token uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); st text;
begin
  if j.kind <> 'webhook_sync' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  update public.connections set webhook_state = 'on' where id = j.connection_id and webhook_state = 'pending';
  if found then
    perform public._job_event(j, 'webhook_enabled', 'info', 'workspace', 'CJ change alerts are on', jsonb_build_object('kind', j.kind));
  end if;
  select c.webhook_state into st from public.connections c where c.id = j.connection_id;
  return st;
end $$;

-- Result of a subscribe call. Everything attempted is remembered (a refused product is not retried for 24 h).
create or replace function public.webhook_sync_subscribed(p_job uuid, p_token uuid, p_attempted text[], p_ok text[])
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); refused int;
begin
  if j.kind <> 'webhook_sync' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  if p_attempted is null or cardinality(p_attempted) > 100 or coalesce(cardinality(p_ok), 0) > 100 then raise exception 'invalid params' using errcode = '22023'; end if;
  update public.catalog_tracked set subscribe_attempted_at = now() where workspace_id = j.workspace_id and cj_pid = any(p_attempted);
  update public.catalog_tracked set subscribed = true, subscribed_at = now(), subscribe_attempted_at = null
   where workspace_id = j.workspace_id and cj_pid = any(p_attempted) and cj_pid = any(coalesce(p_ok, '{}'));
  select count(*)::int into refused from unnest(p_attempted) a where not a = any(coalesce(p_ok, '{}'));
  if refused > 0 then
    perform public._job_event(j, 'subscribe_refused', 'warn', 'workspace', 'CJ did not accept alerts for some products', jsonb_build_object('count', refused));
  end if;
end $$;

create or replace function public.webhook_sync_unsubscribed(p_job uuid, p_token uuid, p_pids text[])
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if j.kind <> 'webhook_sync' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  if p_pids is null or cardinality(p_pids) > 100 then raise exception 'invalid params' using errcode = '22023'; end if;
  delete from public.catalog_tracked where workspace_id = j.workspace_id and cj_pid = any(p_pids) and not active;
  update public.catalog_tracked set subscribed = false, subscribed_at = null, subscribe_attempted_at = null where workspace_id = j.workspace_id and cj_pid = any(p_pids);
end $$;

-- Everything was cancelled and unsubscribed at CJ.
create or replace function public.webhook_sync_disabled(p_job uuid, p_token uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if j.kind <> 'webhook_sync' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  update public.connections set webhook_state = 'off' where id = j.connection_id and webhook_state = 'disabling';
  if found then
    perform public._webhook_reset(j.workspace_id, j.connection_id);
    perform public._job_event(j, 'webhook_disabled', 'info', 'workspace', 'CJ change alerts are off', jsonb_build_object('reason', 'user_request'));
  end if;
end $$;

-- ───────────────────────────── worker-callable: inbox (node-bound; verification happens in the worker) ─────────────────────────────
create or replace function public.webhook_inbox_pending(p_limit int default 100)
returns table (inbox_id bigint, conn_id uuid, signature text, raw_body text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare n public.worker_nodes := public._caller_node();
begin
  return query
    select i.id, i.connection_id, i.sign, i.body from public.webhook_inbox i
      join public.connection_private p on p.connection_id = i.connection_id
     where i.status = 'pending' and p.worker_node_id = n.id
     order by i.id limit least(greatest(coalesce(p_limit, 100), 1), 200);
end $$;

-- p_ok=false: the signature or the message was bad. Otherwise the named products / variants become hints, but only tracked ones.
create or replace function public.webhook_inbox_resolve(p_id bigint, p_ok boolean, p_pids text[] default '{}', p_vids text[] default '{}')
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n public.worker_nodes := public._caller_node(); i public.webhook_inbox; hinted int := 0;
begin
  select w.* into i from public.webhook_inbox w
    join public.connection_private p on p.connection_id = w.connection_id
   where w.id = p_id and w.status = 'pending' and p.worker_node_id = n.id for update of w;
  if not found then return 0; end if;
  if coalesce(cardinality(p_pids), 0) > 500 or coalesce(cardinality(p_vids), 0) > 500 then raise exception 'invalid params' using errcode = '22023'; end if;
  update public.webhook_inbox set status = case when coalesce(p_ok, false) then 'done' else 'rejected' end, body = null where id = i.id;
  if not coalesce(p_ok, false) then
    if not exists (select 1 from public.integration_events e where e.connection_id = i.connection_id and e.kind = 'webhook_rejected' and e.created_at > now() - interval '1 hour') then
      perform public._emit_event(i.workspace_id, i.connection_id, null, 'webhook_rejected', 'warn', 'admin', 'An incoming CJ alert failed verification', '{}'::jsonb, null);
    end if;
    return 0;
  end if;
  insert into public.webhook_hints (workspace_id, connection_id, cj_pid)
  select i.workspace_id, i.connection_id, t.cj_pid from public.catalog_tracked t
   where t.workspace_id = i.workspace_id and t.active
     and (t.cj_pid = any(coalesce(p_pids, '{}'))
       or t.cj_pid in (select v.cj_pid from public.catalog_variants v where v.workspace_id = i.workspace_id and v.cj_vid = any(coalesce(p_vids, '{}'))))
  on conflict (workspace_id, cj_pid) do update set last_seen_at = now(), hits = webhook_hints.hits + 1, connection_id = excluded.connection_id;
  get diagnostics hinted = row_count;
  return hinted;
end $$;

-- ───────────────────────────── grants (explicit; default is none) ─────────────────────────────
revoke all on function public.catalog_track_set(uuid, text[], boolean)       from public, anon;
revoke all on function public.connection_set_refresh(uuid, smallint)         from public, anon;
revoke all on function public.connection_set_webhooks(uuid, boolean)         from public, anon;
revoke all on function public.cancel_sync_job(uuid)                          from public, anon;
revoke all on function public.request_retry_failed(uuid)                     from public, anon;
grant execute on function public.catalog_track_set(uuid, text[], boolean)    to authenticated;
grant execute on function public.connection_set_refresh(uuid, smallint)      to authenticated;
grant execute on function public.connection_set_webhooks(uuid, boolean)      to authenticated;
grant execute on function public.cancel_sync_job(uuid)                       to authenticated;
grant execute on function public.request_retry_failed(uuid)                  to authenticated;

revoke all on function public.inbox_insert_webhook(uuid, text, text, text)   from public, anon, authenticated;
grant execute on function public.inbox_insert_webhook(uuid, text, text, text) to anon;

revoke all on function public.hydrate_begin(uuid, uuid)                      from public, anon, authenticated;
revoke all on function public.complete_job(uuid, uuid)                       from public, anon, authenticated;
revoke all on function public._job_terminal_failure(public.sync_jobs, text, text) from public, anon, authenticated;
revoke all on function public.enqueue_due_refreshes()                        from public, anon, authenticated;
revoke all on function public.enqueue_due_webhook_refreshes(int)             from public, anon, authenticated;
revoke all on function public.enqueue_due_webhook_syncs()                    from public, anon, authenticated;
revoke all on function public.webhook_sync_begin(uuid, uuid)                 from public, anon, authenticated;
revoke all on function public.webhook_sync_registered(uuid, uuid)            from public, anon, authenticated;
revoke all on function public.webhook_sync_subscribed(uuid, uuid, text[], text[]) from public, anon, authenticated;
revoke all on function public.webhook_sync_unsubscribed(uuid, uuid, text[])  from public, anon, authenticated;
revoke all on function public.webhook_sync_disabled(uuid, uuid)              from public, anon, authenticated;
revoke all on function public.webhook_inbox_pending(int)                     from public, anon, authenticated;
revoke all on function public.webhook_inbox_resolve(bigint, boolean, text[], text[]) from public, anon, authenticated;
grant execute on function public.hydrate_begin(uuid, uuid)                   to cj_worker;
grant execute on function public.complete_job(uuid, uuid)                    to cj_worker;
grant execute on function public.enqueue_due_refreshes()                     to cj_worker;
grant execute on function public.enqueue_due_webhook_refreshes(int)          to cj_worker;
grant execute on function public.enqueue_due_webhook_syncs()                 to cj_worker;
grant execute on function public.webhook_sync_begin(uuid, uuid)              to cj_worker;
grant execute on function public.webhook_sync_registered(uuid, uuid)         to cj_worker;
grant execute on function public.webhook_sync_subscribed(uuid, uuid, text[], text[]) to cj_worker;
grant execute on function public.webhook_sync_unsubscribed(uuid, uuid, text[]) to cj_worker;
grant execute on function public.webhook_sync_disabled(uuid, uuid)           to cj_worker;
grant execute on function public.webhook_inbox_pending(int)                  to cj_worker;
grant execute on function public.webhook_inbox_resolve(bigint, boolean, text[], text[]) to cj_worker;
