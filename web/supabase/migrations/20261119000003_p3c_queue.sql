-- Phase 3 / S2a — database-backed job queue (leases + fencing) and worker-only state functions.
-- Invariants:
--   * Clients (browser / web tier) can only READ a safe subset of sync_jobs columns. They cannot write, claim, or see lease tokens.
--   * Workers have NO table grants. They act only through SECURITY DEFINER functions, bound to their own node (db role).
--   * One RUNNING job per connection (partial unique index) — the hard backstop for "no double execution".
--   * Every worker write is fenced by a per-claim random token (`lease_token`) + the claiming node. A reaped / superseded
--     worker holds a token that no longer matches and can no longer change anything.
--   * Job kinds in S2: 'validate' and 'token_refresh' only. Later sessions extend the CHECK.
-- Design: docs/05-phase3-byok-cj-plan.md, docs/06-phase3-review-and-sessions.md §9

-- ───────────────────────────── sync_jobs ─────────────────────────────
create table public.sync_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  connection_id uuid not null,
  kind text not null check (kind in ('validate','token_refresh')),
  trigger text not null default 'system' check (trigger in ('system','user','schedule','reaper')),
  status text not null default 'queued' check (status in ('queued','running','succeeded','failed','partially_failed','cancelled')),
  priority smallint not null default 100 check (priority between 0 and 1000),          -- lower number = claimed sooner
  params jsonb not null default '{}'::jsonb check (jsonb_typeof(params) = 'object' and pg_column_size(params) < 4096),
  "cursor" jsonb check ("cursor" is null or pg_column_size("cursor") < 4096),
  attempts int not null default 0 check (attempts >= 0),                                -- failures + crashes ("burned")
  max_attempts smallint not null default 5 check (max_attempts between 1 and 20),
  deferrals int not null default 0 check (deferrals >= 0),                              -- quota/rate waits (do not burn attempts, but are capped)
  claims int not null default 0 check (claims >= 0),
  run_after timestamptz not null default now(),
  locked_by text check (locked_by is null or char_length(locked_by) <= 80),              -- worker instance id (observability only)
  locked_node uuid references public.worker_nodes,
  lease_token uuid,                                                                      -- fencing token, regenerated on every claim, never client-readable
  locked_at timestamptz,
  heartbeat_at timestamptz,
  lease_expires_at timestamptz,
  cancel_requested boolean not null default false,
  error_code text check (error_code is null or error_code ~ '^[A-Za-z0-9_.-]{1,40}$'),
  error_message text check (error_message is null or char_length(error_message) <= 300),
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) <= 120),
  requested_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now(),
  foreign key (connection_id, workspace_id) references public.connections (id, workspace_id) on delete cascade,
  -- a running job always has a complete lease; a non-running job never keeps any part of one
  check ((status = 'running' and lease_token is not null and locked_node is not null and lease_expires_at is not null)
      or (status <> 'running' and lease_token is null and locked_node is null and lease_expires_at is null))
);

create index sync_jobs_claim_idx on public.sync_jobs (priority, run_after, created_at) where status = 'queued';
create index sync_jobs_lease_idx on public.sync_jobs (lease_expires_at) where status = 'running';
create index sync_jobs_conn_idx  on public.sync_jobs (connection_id, created_at desc);
create index sync_jobs_ws_idx    on public.sync_jobs (workspace_id, created_at desc);
-- HARD INVARIANTS (the database enforces these even if a function has a bug):
create unique index sync_jobs_one_running      on public.sync_jobs (connection_id) where status = 'running';
create unique index sync_jobs_one_queued_kind  on public.sync_jobs (connection_id, kind) where status = 'queued';
create unique index sync_jobs_idempotency      on public.sync_jobs (connection_id, idempotency_key) where idempotency_key is not null;

create trigger sync_jobs_updated_at before update on public.sync_jobs for each row execute function public.set_updated_at();

-- error text is untrusted (it can echo provider responses): redact + bound on every write path
create or replace function public.sync_jobs_sanitize() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  new.error_message := left(public.redact_text(new.error_message), 300);
  new.locked_by := left(public.redact_text(new.locked_by), 80);
  return new;
end $$;
create trigger sync_jobs_sanitize before insert or update on public.sync_jobs for each row execute function public.sync_jobs_sanitize();

alter table public.sync_jobs enable row level security;
revoke all on public.sync_jobs from anon, authenticated, public;
-- column-level: lease_token, locked_by, locked_node, params, cursor, idempotency_key, requested_by are NOT readable
grant select (id, workspace_id, connection_id, kind, trigger, status, priority, attempts, max_attempts, run_after,
              cancel_requested, error_code, error_message, created_at, started_at, finished_at)
  on public.sync_jobs to authenticated;
create policy sync_jobs_read on public.sync_jobs for select to authenticated using (public.is_member(workspace_id));

-- ───────────────────────────── internal helpers (no client / worker grants) ─────────────────────────────
-- Node row of the calling DB role. Raises for anyone who is not a registered worker node.
create or replace function public._caller_node() returns public.worker_nodes
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare me text := public._calling_role(); n public.worker_nodes;
begin
  if not pg_has_role(me, 'cj_worker', 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into n from public.worker_nodes where db_role = me;
  if not found then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  return n;
end $$;

-- 5s · 2^(attempt-1), capped at 15 min, ±20 % jitter
create or replace function public._backoff_seconds(p_attempts int) returns int
language sql volatile set search_path = pg_catalog as $$
  select greatest(1, round(least(900, 5 * power(2, greatest(coalesce(p_attempts, 1) - 1, 0))) * (0.8 + random() * 0.4)))::int
$$;

-- The fence. Returns (and ROW-LOCKS) the job only if: it is running, the token matches, and it is locked by the calling node.
-- The returned row's id is null when the caller is not the current lease holder.
create or replace function public._job_fence(p_job uuid, p_token uuid) returns public.sync_jobs
language plpgsql security definer set search_path = public, pg_temp as $$
declare n public.worker_nodes := public._caller_node(); j public.sync_jobs;
begin
  select * into j from public.sync_jobs
   where id = p_job and status = 'running' and lease_token = p_token and p_token is not null and locked_node = n.id
   for update;
  if not found then return null; end if;
  return j;
end $$;

create or replace function public._job_event(j public.sync_jobs, p_kind text, p_sev text, p_vis text, p_msg text, p_meta jsonb)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.integration_events (workspace_id, connection_id, job_id, actor, kind, severity, visibility, message, meta)
  values (j.workspace_id, j.connection_id, j.id, null, p_kind, p_sev, p_vis, p_msg, coalesce(p_meta, '{}'::jsonb))
$$;

-- Side effects of a TERMINAL failure: a validation that can never succeed must not leave the connection "verifying" forever.
create or replace function public._job_terminal_failure(j public.sync_jobs, p_code text, p_msg text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if j.kind = 'validate' then
    update public.connections
       set status = 'error', status_code = left(p_code, 40), status_message = left(public.redact_text(p_msg), 300), last_error_at = now()
     where id = j.connection_id and status = 'verifying';
  end if;
  perform public._job_event(j, 'job_failed', 'error', 'workspace', coalesce(p_msg, 'Job failed'), jsonb_build_object('kind', j.kind, 'code', left(p_code, 40), 'attempt', j.attempts));
end $$;

revoke all on function public._caller_node()                                   from public, anon, authenticated;
revoke all on function public._backoff_seconds(int)                            from public, anon, authenticated;
revoke all on function public._job_fence(uuid, uuid)                           from public, anon, authenticated;
revoke all on function public._job_event(public.sync_jobs, text, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public._job_terminal_failure(public.sync_jobs, text, text)         from public, anon, authenticated;

-- ───────────────────────────── worker node heartbeat ─────────────────────────────
create or replace function public.worker_heartbeat(p_version text default null)
returns table (node_id uuid, node_status text, capacity int, assigned int)
language plpgsql security definer set search_path = public, pg_temp as $$
declare n public.worker_nodes := public._caller_node();
begin
  update public.worker_nodes set last_seen_at = now(), version = left(public.redact_text(p_version), 40) where id = n.id
  returning id, status, capacity_accounts, assigned_accounts into node_id, node_status, capacity, assigned;
  return next;
end $$;

-- ───────────────────────────── claim ─────────────────────────────
-- Atomically claims at most ONE eligible job for the calling node and returns it with a fresh fencing token.
--  * queued, due, connection in a workable state
--  * the connection is assigned to THIS node, or it is unassigned AND the job is a 'validate' AND this node has spare capacity
--    (in which case the claim also performs the atomic assignment)
--  * no other job of that connection is running (serialised via a row lock on connection_private; the unique index is the backstop)
create or replace function public.claim_sync_job(p_worker text, p_lease_seconds int default 60)
returns table (job_id uuid, claim_token uuid, conn_id uuid, ws_id uuid, job_kind text, job_params jsonb, job_cursor jsonb, job_attempts int, lease_until timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  n public.worker_nodes := public._caller_node();
  j record; cp public.connection_private; tok uuid; lease timestamptz;
begin
  if n.status = 'offline' then return; end if;
  if p_worker is null or char_length(p_worker) not between 1 and 80 then raise exception 'invalid worker id' using errcode = '22023'; end if;
  p_lease_seconds := least(greatest(coalesce(p_lease_seconds, 60), 15), 300);

  for j in
    select sj.id, sj.connection_id, sj.workspace_id, sj.kind, sj.params, sj."cursor", sj.attempts
      from public.sync_jobs sj
      join public.connections c on c.id = sj.connection_id
      join public.connection_private p on p.connection_id = sj.connection_id
     where sj.status = 'queued' and sj.run_after <= now()
       and c.status not in ('pending','suspended','invalid_credentials','disconnecting','disconnected')
       and (p.worker_node_id = n.id
            or (p.worker_node_id is null and sj.kind = 'validate' and n.status = 'online' and n.assigned_accounts < n.capacity_accounts))
     order by sj.priority, sj.run_after, sj.created_at
       for update of sj skip locked
     limit 20
  loop
    -- serialise claimers per connection; if somebody else is mid-claim for this connection, move on
    select * into cp from public.connection_private where connection_id = j.connection_id for update skip locked;
    if not found then continue; end if;
    if exists (select 1 from public.sync_jobs r where r.connection_id = j.connection_id and r.status = 'running') then continue; end if;

    if cp.worker_node_id is null then
      if j.kind <> 'validate' or n.status <> 'online' then continue; end if;
      update public.worker_nodes set assigned_accounts = assigned_accounts + 1
       where id = n.id and assigned_accounts < capacity_accounts;                    -- atomic capacity check
      if not found then continue; end if;
      update public.connection_private set worker_node_id = n.id where connection_id = j.connection_id;
    elsif cp.worker_node_id <> n.id then
      continue;                                                                       -- belongs to another node
    end if;

    tok := gen_random_uuid();
    lease := now() + make_interval(secs => p_lease_seconds);
    begin
      update public.sync_jobs
         set status = 'running', locked_by = p_worker, locked_node = n.id, lease_token = tok, locked_at = now(), heartbeat_at = now(),
             lease_expires_at = lease, started_at = coalesce(started_at, now()), claims = claims + 1
       where id = j.id;
    exception when unique_violation then
      continue;                                                                       -- backstop: another running job exists for this connection
    end;
    return query select j.id, tok, j.connection_id, j.workspace_id, j.kind, j.params, j."cursor", j.attempts, lease;
    return;
  end loop;
  return;                                                                             -- nothing eligible
end $$;

-- ───────────────────────────── heartbeat / complete / fail / release (all fenced) ─────────────────────────────
-- Never raises for a lost lease: returns alive=false so the worker can stop quietly and discard its work.
create or replace function public.heartbeat_job(p_job uuid, p_token uuid, p_lease_seconds int default 60)
returns table (alive boolean, should_cancel boolean)
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs;
begin
  p_lease_seconds := least(greatest(coalesce(p_lease_seconds, 60), 15), 300);
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then alive := false; should_cancel := false; return next; return; end if;
  update public.sync_jobs set heartbeat_at = now(), lease_expires_at = now() + make_interval(secs => p_lease_seconds) where id = j.id;
  alive := true; should_cancel := j.cancel_requested; return next;
end $$;

create or replace function public.complete_job(p_job uuid, p_token uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; final text;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then return false; end if;
  final := case when j.cancel_requested then 'cancelled' else 'succeeded' end;
  update public.sync_jobs
     set status = final, finished_at = now(), locked_by = null, locked_node = null, lease_token = null, locked_at = null,
         heartbeat_at = null, lease_expires_at = null, error_code = null, error_message = null
   where id = j.id;
  perform public._job_event(j, case when final = 'succeeded' then 'job_succeeded' else 'job_cancelled' end, 'info', 'admin',
                            case when final = 'succeeded' then 'Job completed' else 'Job superseded' end, jsonb_build_object('kind', j.kind, 'attempt', j.attempts));
  return true;
end $$;

-- Returns the resulting status ('queued' | 'failed' | 'cancelled'), or null when the caller no longer holds the lease.
--   p_retryable=false            -> terminal failure (e.g. invalid credentials)
--   p_burn_attempt=false         -> quota / rate wait: requeue after p_retry_in_seconds WITHOUT burning an attempt (capped at 20 deferrals)
create or replace function public.fail_job(p_job uuid, p_token uuid, p_code text, p_message text,
                                           p_retryable boolean default true, p_retry_in_seconds int default null, p_burn_attempt boolean default true)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  j public.sync_jobs; code text; msg text; new_attempts int; new_deferrals int; burn boolean := coalesce(p_burn_attempt, true); delay int;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then return null; end if;
  code := case when p_code ~ '^[A-Za-z0-9_.-]{1,40}$' then p_code else 'error' end;
  msg := left(public.redact_text(p_message), 300);

  if j.cancel_requested then
    update public.sync_jobs set status = 'cancelled', finished_at = now(), locked_by = null, locked_node = null, lease_token = null, locked_at = null,
           heartbeat_at = null, lease_expires_at = null where id = j.id;
    perform public._job_event(j, 'job_cancelled', 'info', 'admin', 'Job superseded', jsonb_build_object('kind', j.kind));
    return 'cancelled';
  end if;

  if not burn and j.deferrals >= 20 then burn := true; end if;                         -- a job cannot wait for quota forever
  new_attempts := j.attempts + case when burn then 1 else 0 end;
  new_deferrals := j.deferrals + case when burn then 0 else 1 end;

  if coalesce(p_retryable, true) and new_attempts < j.max_attempts then
    delay := least(greatest(coalesce(p_retry_in_seconds, public._backoff_seconds(new_attempts)), 1), 86400);
    begin
      update public.sync_jobs
         set status = 'queued', attempts = new_attempts, deferrals = new_deferrals, run_after = now() + make_interval(secs => delay),
             locked_by = null, locked_node = null, lease_token = null, locked_at = null, heartbeat_at = null, lease_expires_at = null,
             error_code = code, error_message = msg
       where id = j.id;
    exception when unique_violation then                                                -- an identical job is already queued: this one is redundant
      update public.sync_jobs set status = 'cancelled', finished_at = now(), locked_by = null, locked_node = null, lease_token = null,
             locked_at = null, heartbeat_at = null, lease_expires_at = null where id = j.id;
      return 'cancelled';
    end;
    perform public._job_event(j, 'job_retry_scheduled', 'warn', 'admin', msg,
                              jsonb_build_object('kind', j.kind, 'code', code, 'attempt', new_attempts, 'reason', case when burn then 'failure' else 'wait' end));
    return 'queued';
  end if;

  update public.sync_jobs
     set status = 'failed', attempts = new_attempts, deferrals = new_deferrals, finished_at = now(), locked_by = null, locked_node = null,
         lease_token = null, locked_at = null, heartbeat_at = null, lease_expires_at = null, error_code = code, error_message = msg
   where id = j.id;
  perform public._job_terminal_failure(j, code, msg);
  return 'failed';
end $$;

-- Graceful shutdown: give the job back without burning an attempt.
create or replace function public.release_job(p_job uuid, p_token uuid, p_delay_seconds int default 0)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then return false; end if;
  if j.cancel_requested then
    update public.sync_jobs set status = 'cancelled', finished_at = now(), locked_by = null, locked_node = null, lease_token = null, locked_at = null,
           heartbeat_at = null, lease_expires_at = null where id = j.id;
    return true;
  end if;
  begin
    update public.sync_jobs
       set status = 'queued', run_after = now() + make_interval(secs => least(greatest(coalesce(p_delay_seconds, 0), 0), 3600)),
           locked_by = null, locked_node = null, lease_token = null, locked_at = null, heartbeat_at = null, lease_expires_at = null
     where id = j.id;
  exception when unique_violation then
    update public.sync_jobs set status = 'cancelled', finished_at = now(), locked_by = null, locked_node = null, lease_token = null,
           locked_at = null, heartbeat_at = null, lease_expires_at = null where id = j.id;
  end;
  return true;
end $$;

-- ───────────────────────────── reaper (idempotent; safe to call from any node, any number of times) ─────────────────────────────
-- A running job whose lease expired is a crash: requeue it (burning an attempt) or fail it after max_attempts.
-- Its old token stops matching immediately, so the dead/stalled worker cannot write anything afterwards.
create or replace function public.reap_expired_leases()
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; reaped int := 0; na int;
begin
  perform public._caller_node();
  for j in
    select * from public.sync_jobs where status = 'running' and lease_expires_at < now()
     order by lease_expires_at for update skip locked limit 100
  loop
    reaped := reaped + 1;
    na := j.attempts + 1;
    if j.cancel_requested then
      update public.sync_jobs set status = 'cancelled', finished_at = now(), locked_by = null, locked_node = null, lease_token = null,
             locked_at = null, heartbeat_at = null, lease_expires_at = null where id = j.id;
      perform public._job_event(j, 'job_cancelled', 'info', 'admin', 'Job superseded', jsonb_build_object('kind', j.kind));
    elsif na >= j.max_attempts then
      update public.sync_jobs set status = 'failed', attempts = na, finished_at = now(), locked_by = null, locked_node = null, lease_token = null,
             locked_at = null, heartbeat_at = null, lease_expires_at = null, error_code = 'lease_expired', error_message = 'The sync engine stopped responding.'
       where id = j.id;
      perform public._job_terminal_failure(j, 'lease_expired', 'The sync engine stopped responding.');
    else
      begin
        update public.sync_jobs set status = 'queued', attempts = na, run_after = now() + make_interval(secs => public._backoff_seconds(na)),
               locked_by = null, locked_node = null, lease_token = null, locked_at = null, heartbeat_at = null, lease_expires_at = null,
               error_code = 'lease_expired', error_message = 'The sync engine stopped responding.'
         where id = j.id;
        perform public._job_event(j, 'lease_expired', 'warn', 'admin', 'Worker stopped responding; job requeued', jsonb_build_object('kind', j.kind, 'attempt', na));
      exception when unique_violation then
        update public.sync_jobs set status = 'cancelled', finished_at = now(), locked_by = null, locked_node = null, lease_token = null,
               locked_at = null, heartbeat_at = null, lease_expires_at = null where id = j.id;
      end;
    end if;
  end loop;
  -- queued jobs of connections that are being / have been removed will never run
  update public.sync_jobs sj set status = 'cancelled', finished_at = now()
   where sj.status = 'queued'
     and exists (select 1 from public.connections c where c.id = sj.connection_id and c.status in ('disconnecting','disconnected'));
  return reaped;
end $$;

-- A key that was submitted but never validated must not sit in Vault: after 15 minutes the secret is purged and the
-- connection becomes `error: validation_timeout`. (A running job with a live lease is left alone; the reaper handles crashes first.)
create or replace function public.expire_stale_verifications()
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare c record; expired int := 0;
begin
  perform public._caller_node();
  for c in
    select cn.id, cn.workspace_id
      from public.connections cn
      join public.connection_secrets s on s.connection_id = cn.id and s.kind = 'api_key'
     where cn.status = 'verifying'
       and coalesce(s.rotated_at, s.created_at) < now() - interval '15 minutes'
       and not exists (select 1 from public.sync_jobs r where r.connection_id = cn.id and r.status = 'running' and r.lease_expires_at >= now())
     for update of cn skip locked
  loop
    delete from public.connection_secrets where connection_id = c.id;                  -- trigger deletes the Vault rows
    update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = c.id and status = 'queued';
    update public.connections
       set status = 'error', status_code = 'validation_timeout', key_hint = null, last_error_at = now(),
           status_message = 'Verification timed out. Re-enter your API key to try again.'
     where id = c.id;
    perform public._emit_event(c.workspace_id, c.id, null, 'verification_timeout', 'warn', 'workspace',
                               'Verification timed out; the stored key was deleted', jsonb_build_object('reason', 'validation_timeout'), null);
    expired := expired + 1;
  end loop;
  return expired;
end $$;

-- Token refresh is a first-class job so it is serialised with everything else on the connection.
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

-- ───────────────────────────── connection state, written only by the lease holder ─────────────────────────────
-- All of these: fenced (running + token + node), refused after cancellation, refused on removed connections.
create or replace function public._job_for_state(p_job uuid, p_token uuid) returns public.sync_jobs
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then raise exception 'lease_lost' using errcode = 'LEASE'; end if;
  if j.cancel_requested then raise exception 'job_cancelled' using errcode = 'LEASE'; end if;
  return j;
end $$;
revoke all on function public._job_for_state(uuid, uuid) from public, anon, authenticated;

create or replace function public.connection_mark_active(p_job uuid, p_token uuid, p_access_expires_at timestamptz, p_refresh_expires_at timestamptz)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  update public.connections
     set status = 'active', status_code = null, status_message = null,
         access_expires_at = p_access_expires_at, refresh_expires_at = p_refresh_expires_at,
         last_validated_at = now(), last_success_at = now(), connected_at = coalesce(connected_at, now())
   where id = j.connection_id and status not in ('pending','disconnecting','disconnected');
  if not found then raise exception 'connection_unavailable' using errcode = 'LEASE'; end if;
  perform public._job_event(j, 'validated', 'info', 'workspace', 'Connection verified', jsonb_build_object('status', 'active'));
end $$;

create or replace function public.connection_set_status(p_job uuid, p_token uuid, p_status text, p_code text, p_message text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if p_status not in ('invalid_credentials','token_expired','rate_limited','suspended','waiting_capacity','error') then
    raise exception 'invalid status' using errcode = '22023';
  end if;
  update public.connections
     set status = p_status, status_code = left(p_code, 40), status_message = left(public.redact_text(p_message), 300), last_error_at = now()
   where id = j.connection_id and status not in ('pending','disconnecting','disconnected');
  if not found then raise exception 'connection_unavailable' using errcode = 'LEASE'; end if;
  perform public._job_event(j, 'status_changed', case when p_status in ('invalid_credentials','suspended','error') then 'error' else 'warn' end, 'workspace',
                            left(public.redact_text(p_message), 300), jsonb_build_object('status', p_status, 'code', left(p_code, 40)));
end $$;

create or replace function public.connection_record_points(p_job uuid, p_token uuid, p_total int, p_remaining int, p_used int)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if least(coalesce(p_total, 0), coalesce(p_remaining, 0), coalesce(p_used, 0)) < 0 or greatest(coalesce(p_total, 0), coalesce(p_remaining, 0), coalesce(p_used, 0)) > 100000000 then
    raise exception 'invalid points' using errcode = '22023';
  end if;
  update public.connections set points_total = p_total, points_remaining = p_remaining, points_used_today = p_used, points_seen_at = now()
   where id = j.connection_id and status not in ('disconnecting','disconnected');
end $$;

-- Returns true when set; false when this CJ account is already attached elsewhere (the caller learns nothing more than that,
-- and the connection gets a deliberately generic error).
create or replace function public.connection_set_fingerprint(p_job uuid, p_token uuid, p_fingerprint text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$' then raise exception 'invalid fingerprint' using errcode = '22023'; end if;
  begin
    update public.connection_private set account_fingerprint = p_fingerprint where connection_id = j.connection_id;
  exception when unique_violation then
    update public.connections set status = 'error', status_code = 'connection_conflict', last_error_at = now(),
           status_message = 'This CJ account cannot be connected to this workspace.'
     where id = j.connection_id and status not in ('disconnecting','disconnected');
    perform public._job_event(j, 'connection_conflict', 'error', 'workspace', 'This CJ account cannot be connected to this workspace.', jsonb_build_object('code', 'connection_conflict'));
    return false;
  end;
  return true;
end $$;

-- Fenced variant of S1's connection_store_derived: a stalled worker whose lease was reaped can no longer write tokens.
create or replace function public.job_store_derived(p_job uuid, p_token uuid, p_kind text, p_secret text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  perform public.connection_store_derived(j.connection_id, p_kind, p_secret);
end $$;

-- ───────────────────────────── S1 wiring: storing a key enqueues exactly one validation ─────────────────────────────
-- Same signature/behaviour as S1, plus: supersede any in-flight validation of the previous key, then enqueue a fresh one.
create or replace function public.connection_store_secret(p_connection uuid, p_secret text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.connections; old_id uuid; new_id uuid; ver int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into c from public.connections where id = p_connection;
  if not found or not public.is_member(c.workspace_id, 'admin') then
    raise exception 'insufficient privilege' using errcode = '42501';     -- same answer for "missing" and "forbidden"
  end if;
  if c.status in ('disconnected','disconnecting') then raise exception 'connection is not editable' using errcode = '55000'; end if;
  if p_secret is null or char_length(p_secret) not between 20 and 2048 or p_secret ~ '[[:space:]]' then
    raise exception 'invalid secret format' using errcode = '22023';
  end if;

  select vault_secret_id, version into old_id, ver from public.connection_secrets where connection_id = c.id and kind = 'api_key';
  new_id := vault.create_secret(p_secret, 'conn:' || c.id || ':api_key:v' || coalesce(ver + 1, 1), 'arcatic ' || c.provider || ' api key');
  if old_id is null then
    insert into public.connection_secrets (connection_id, workspace_id, kind, vault_secret_id) values (c.id, c.workspace_id, 'api_key', new_id);
  else
    update public.connection_secrets set vault_secret_id = new_id, version = ver + 1, rotated_at = now() where connection_id = c.id and kind = 'api_key';
    delete from vault.secrets where id = old_id;
  end if;

  update public.connections set key_hint = '••••' || right(p_secret, 4), status = 'verifying', status_code = null, status_message = null where id = c.id;
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), case when old_id is null then 'secret_stored' else 'secret_rotated' end, 'info', 'admin', 'Credential saved', '{}'::jsonb, null);

  -- the key changed: results of any validation of the OLD key must never be applied
  update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = c.id and status = 'queued';
  update public.sync_jobs set cancel_requested = true where connection_id = c.id and status = 'running';
  insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, requested_by, idempotency_key)
  values (c.workspace_id, c.id, 'validate', 'user', 10, auth.uid(), 'validate:' || new_id)
  on conflict do nothing;
end $$;

-- ───────────────────────────── function grants (explicit; default is none) ─────────────────────────────
revoke all on function public.worker_heartbeat(text)                                   from public, anon, authenticated;
revoke all on function public.claim_sync_job(text, int)                                from public, anon, authenticated;
revoke all on function public.heartbeat_job(uuid, uuid, int)                           from public, anon, authenticated;
revoke all on function public.complete_job(uuid, uuid)                                 from public, anon, authenticated;
revoke all on function public.fail_job(uuid, uuid, text, text, boolean, int, boolean)  from public, anon, authenticated;
revoke all on function public.release_job(uuid, uuid, int)                             from public, anon, authenticated;
revoke all on function public.reap_expired_leases()                                    from public, anon, authenticated;
revoke all on function public.expire_stale_verifications()                             from public, anon, authenticated;
revoke all on function public.enqueue_due_token_refreshes()                            from public, anon, authenticated;
revoke all on function public.connection_mark_active(uuid, uuid, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.connection_set_status(uuid, uuid, text, text, text)      from public, anon, authenticated;
revoke all on function public.connection_record_points(uuid, uuid, int, int, int)      from public, anon, authenticated;
revoke all on function public.connection_set_fingerprint(uuid, uuid, text)             from public, anon, authenticated;
revoke all on function public.job_store_derived(uuid, uuid, text, text)                from public, anon, authenticated;

grant execute on function public.worker_heartbeat(text)                                   to cj_worker;
grant execute on function public.claim_sync_job(text, int)                                to cj_worker;
grant execute on function public.heartbeat_job(uuid, uuid, int)                           to cj_worker;
grant execute on function public.complete_job(uuid, uuid)                                 to cj_worker;
grant execute on function public.fail_job(uuid, uuid, text, text, boolean, int, boolean)  to cj_worker;
grant execute on function public.release_job(uuid, uuid, int)                             to cj_worker;
grant execute on function public.reap_expired_leases()                                    to cj_worker;
grant execute on function public.expire_stale_verifications()                             to cj_worker;
grant execute on function public.enqueue_due_token_refreshes()                            to cj_worker;
grant execute on function public.connection_mark_active(uuid, uuid, timestamptz, timestamptz) to cj_worker;
grant execute on function public.connection_set_status(uuid, uuid, text, text, text)      to cj_worker;
grant execute on function public.connection_record_points(uuid, uuid, int, int, int)      to cj_worker;
grant execute on function public.connection_set_fingerprint(uuid, uuid, text)             to cj_worker;
grant execute on function public.job_store_derived(uuid, uuid, text, text)                to cj_worker;
-- connection_store_secret keeps its S1 ACL (CREATE OR REPLACE preserves it); re-asserted for clarity:
revoke all on function public.connection_store_secret(uuid, text) from public, anon;
grant execute on function public.connection_store_secret(uuid, text) to authenticated;
