-- S8b: "Write with Claude" for one pipeline product, paid for by the workspace's own Anthropic key.
-- Invariants:
--   * Every paid request is a row in ai_requests, created BEFORE anything is sent, holding the most it could cost.
--   * A request is sent at most once. If we cannot know whether Anthropic billed it, it is counted at the most it could have cost.
--   * A workspace's spend this month (finished + held) can never pass its limit by asking for more; 20 requests an hour.
--   * Claude is given the title, category, options, weight and size of the product. The engine can read nothing else for this.
--   * Drafts are written only by the engine. A draft with warnings, or older than the product's facts, cannot be used in exports.
begin;

-- ───────────────────────────── tables ─────────────────────────────
create table public.ai_settings (
  workspace_id uuid primary key references public.workspaces on delete cascade,
  monthly_limit_cents int not null check (monthly_limit_cents between 0 and 10000),
  updated_by uuid references auth.users on delete set null,
  updated_at timestamptz not null default now()
);

-- Money is kept in millionths of a dollar. No foreign keys to jobs or connections: spend history outlives both.
create table public.ai_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces on delete cascade,
  connection_id uuid not null,
  job_id uuid unique,
  cj_pid text not null check (cj_pid ~ '^[A-Za-z0-9_-]{1,64}$'),
  requested_by uuid references auth.users on delete set null,
  status text not null default 'reserved' check (status in ('reserved','sent','done','failed','unknown','cancelled')),
  reserved_micro bigint not null check (reserved_micro >= 0),
  charged_micro bigint not null default 0 check (charged_micro >= 0),
  input_tokens int check (input_tokens >= 0),
  output_tokens int check (output_tokens >= 0),
  model text check (char_length(model) <= 80),
  outcome text check (outcome ~ '^[A-Za-z0-9_.-]{1,40}$'),
  facts_hash text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  finished_at timestamptz
);
create index ai_requests_ws_idx on public.ai_requests (workspace_id, created_at desc);
create unique index ai_requests_one_open on public.ai_requests (workspace_id, cj_pid) where status in ('reserved','sent');

create table public.ai_drafts (
  workspace_id uuid not null,
  cj_pid text not null,
  request_id uuid not null,
  content jsonb not null check (jsonb_typeof(content) = 'object' and pg_column_size(content) < 40000),
  flags jsonb not null check (jsonb_typeof(flags) = 'array' and pg_column_size(flags) < 20000),
  model text not null check (char_length(model) <= 80),
  facts_hash text not null,
  in_exports boolean not null default false,
  accepted_by uuid references auth.users on delete set null,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (workspace_id, cj_pid),
  foreign key (workspace_id, cj_pid) references public.catalog_products (workspace_id, cj_pid) on delete cascade,
  check (not in_exports or jsonb_array_length(flags) = 0)
);

alter table public.ai_settings enable row level security;
alter table public.ai_requests enable row level security;
alter table public.ai_drafts   enable row level security;
revoke all on public.ai_settings, public.ai_requests, public.ai_drafts from public, anon, authenticated;
grant select on public.ai_requests, public.ai_drafts to authenticated;
create policy ai_requests_select on public.ai_requests for select to authenticated using (public.is_member(workspace_id));
create policy ai_drafts_select   on public.ai_drafts   for select to authenticated using (public.is_member(workspace_id));

-- ───────────────────────────── the queue ─────────────────────────────
alter table public.sync_jobs drop constraint sync_jobs_kind_check;
alter table public.sync_jobs add constraint sync_jobs_kind_check
  check (kind in ('validate','token_refresh','discovery','hydrate','refresh','webhook_refresh','webhook_sync','saved_search','ai_copy'));
-- Several products may wait their turn; ai_requests_one_open already stops the same product waiting twice.
drop index public.sync_jobs_one_queued_kind;
create unique index sync_jobs_one_queued_kind on public.sync_jobs (connection_id, kind) where status = 'queued' and kind <> 'ai_copy';

-- As in S8a, plus: any online engine may also run a writing job on an Anthropic connection (it has no node and takes no slot).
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
    select sj.id, sj.connection_id, sj.workspace_id, sj.kind, sj.params, sj."cursor", sj.attempts, c.provider
      from public.sync_jobs sj
      join public.connections c on c.id = sj.connection_id
      join public.connection_private p on p.connection_id = sj.connection_id
     where sj.status = 'queued' and sj.run_after <= now()
       and c.status not in ('pending','suspended','invalid_credentials','disconnecting','disconnected')
       and (p.worker_node_id = n.id
            or (p.worker_node_id is null and n.status = 'online'
                and ((c.provider = 'anthropic' and sj.kind in ('validate','ai_copy'))
                     or (sj.kind = 'validate' and n.assigned_accounts < n.capacity_accounts))))
     order by sj.priority, sj.run_after, sj.created_at
       for update of sj skip locked
     limit 20
  loop
    -- serialise claimers per connection; if somebody else is mid-claim for this connection, move on
    select * into cp from public.connection_private where connection_id = j.connection_id for update skip locked;
    if not found then continue; end if;
    if exists (select 1 from public.sync_jobs r where r.connection_id = j.connection_id and r.status = 'running') then continue; end if;

    if cp.worker_node_id is null then
      if n.status <> 'online' then continue; end if;
      if j.provider = 'cj' then
        if j.kind <> 'validate' then continue; end if;
        update public.worker_nodes set assigned_accounts = assigned_accounts + 1
         where id = n.id and assigned_accounts < capacity_accounts;                  -- atomic capacity check
        if not found then continue; end if;
        update public.connection_private set worker_node_id = n.id where connection_id = j.connection_id;
      elsif j.kind not in ('validate','ai_copy') then
        continue;
      end if;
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
    return query select j.id, tok, j.connection_id, j.workspace_id, j.kind,
                        case when j.provider = 'cj' then j.params else j.params || jsonb_build_object('_provider', j.provider) end,
                        j."cursor", j.attempts, lease;
    return;
  end loop;
  return;                                                                             -- nothing eligible
end $$;

-- However a writing job ends (finished, failed, reaped, superseded, connection removed), nothing stays open:
-- never sent = free; sent with no known answer = counted at the most it could have cost.
create or replace function public.ai_requests_settle_on_job() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; ended text;
begin
  if tg_op = 'DELETE' then
    j := old; ended := 'cancelled';
    if not exists (select 1 from public.workspaces w where w.id = j.workspace_id) then return null; end if;
  else
    j := new; ended := new.status;
    if ended in ('queued','running') then return null; end if;
  end if;
  update public.ai_requests r
     set status = case when r.status = 'sent' then 'unknown' when ended = 'cancelled' then 'cancelled' else 'failed' end,
         charged_micro = case when r.status = 'sent' then r.reserved_micro else 0 end,
         outcome = case when j.error_code ~ '^[A-Za-z0-9_.-]{1,40}$' then j.error_code
                        when r.status = 'sent' then 'interrupted' else 'not_sent' end,
         finished_at = now()
   where r.job_id = j.id and r.status in ('reserved','sent');
  return null;
end $$;
create trigger sync_jobs_ai_settle after update of status on public.sync_jobs
  for each row when (new.kind = 'ai_copy') execute function public.ai_requests_settle_on_job();
create trigger sync_jobs_ai_settle_deleted after delete on public.sync_jobs
  for each row when (old.kind = 'ai_copy') execute function public.ai_requests_settle_on_job();

-- ───────────────────────────── what Claude is given ─────────────────────────────
-- The same facts the factual copy states, and nothing else about the product.
create or replace function public._ai_copy_facts(p_workspace uuid, p_pid text)
returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'title', left(btrim(regexp_replace(p.title, '\s+', ' ', 'g')), 300),
    'category', left(coalesce(p.category_path, ''), 200),
    'options', coalesce((
        select jsonb_agg(o.label order by o.first_vid)
          from (select left(btrim(regexp_replace(v.variant_key, '\s+', ' ', 'g')), 60) as label, min(v.cj_vid) as first_vid
                  from public.catalog_variants v
                 where v.workspace_id = p.workspace_id and v.cj_pid = p.cj_pid and btrim(coalesce(v.variant_key, '')) <> ''
                 group by 1 order by 2 limit 30) o), '[]'::jsonb),
    'weightGrams', round(coalesce(
        nullif(greatest(p.weight_g, 0), 0),
        (select max(v.weight_g) from public.catalog_variants v where v.workspace_id = p.workspace_id and v.cj_pid = p.cj_pid and v.weight_g > 0))),
    'sizeCm', (select jsonb_build_array(trim_scale(v.length_mm / 10), trim_scale(v.width_mm / 10), trim_scale(v.height_mm / 10))
                 from public.catalog_variants v
                where v.workspace_id = p.workspace_id and v.cj_pid = p.cj_pid and v.length_mm > 0 and v.width_mm > 0 and v.height_mm > 0
                order by v.cj_vid limit 1))
    from public.catalog_products p
   where p.workspace_id = p_workspace and p.cj_pid = p_pid and p.hydrated_at is not null
$$;
revoke all on function public._ai_copy_facts(uuid, text) from public, anon;
grant execute on function public._ai_copy_facts(uuid, text) to authenticated;

-- ───────────────────────────── limits ─────────────────────────────
-- The most one request can cost: 16,000 input and 4,000 output tokens at $2 / $10 per million, twice (a declined
-- request may be tried once more on a backup model), rounded up. The engine refuses to send anything larger.
create or replace function public._ai_reserve_micro() returns bigint language sql immutable set search_path = public, pg_temp as $$ select 150000::bigint $$;
create or replace function public._ai_hour_cap() returns int language sql immutable set search_path = public, pg_temp as $$ select 20 $$;
create or replace function public._ai_month_start() returns timestamptz language sql stable set search_path = public, pg_temp as $$
  select date_trunc('month', now() at time zone 'utc') at time zone 'utc'
$$;
create or replace function public._ai_limit_cents(p_workspace uuid) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select monthly_limit_cents from public.ai_settings where workspace_id = p_workspace), 1000)
$$;
revoke all on function public._ai_reserve_micro(), public._ai_hour_cap(), public._ai_month_start(), public._ai_limit_cents(uuid) from public, anon, authenticated;

create or replace function public.ai_usage(p_workspace uuid)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare used bigint; held bigint; hour_used int; conn text;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace) then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select coalesce(sum(charged_micro) filter (where status not in ('reserved','sent')), 0),
         coalesce(sum(reserved_micro) filter (where status in ('reserved','sent')), 0)
    into used, held
    from public.ai_requests where workspace_id = p_workspace and created_at >= public._ai_month_start();
  select count(*)::int into hour_used from public.ai_requests
   where workspace_id = p_workspace and status <> 'cancelled' and created_at > now() - interval '1 hour';
  select status into conn from public.connections
   where workspace_id = p_workspace and provider = 'anthropic' and status <> 'disconnected'
   order by (status = 'active') desc, connected_at desc nulls last limit 1;
  return jsonb_build_object(
    'connection', conn, 'limitCents', public._ai_limit_cents(p_workspace), 'usedMicro', used, 'heldMicro', held,
    'reserveMicro', public._ai_reserve_micro(), 'hourUsed', hour_used, 'hourCap', public._ai_hour_cap(),
    'resetsAt', (public._ai_month_start() at time zone 'utc' + interval '1 month') at time zone 'utc');
end $$;

create or replace function public.ai_set_monthly_limit(p_workspace uuid, p_cents int)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_cents is null or p_cents not between 0 and 10000 then raise exception 'invalid limit' using errcode = '22023'; end if;
  insert into public.ai_settings (workspace_id, monthly_limit_cents, updated_by) values (p_workspace, p_cents, auth.uid())
  on conflict (workspace_id) do update set monthly_limit_cents = excluded.monthly_limit_cents, updated_by = excluded.updated_by, updated_at = now();
  perform public._emit_event(p_workspace, null, auth.uid(), 'ai_limit_changed', 'info', 'admin', 'Monthly Claude limit changed',
                             jsonb_build_object('cents', p_cents), null);
end $$;

-- ───────────────────────────── asking for a draft ─────────────────────────────
create or replace function public.ai_copy_request(p_workspace uuid, p_pid text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare rid uuid; jid uuid; cid uuid; spent bigint;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  -- one request at a time per workspace, so two tabs cannot both fit under the limit
  perform pg_advisory_xact_lock(hashtextextended('ai_copy:' || p_workspace::text, 0));

  select id into rid from public.ai_requests where workspace_id = p_workspace and cj_pid = p_pid and status in ('reserved','sent');
  if found then return rid; end if;                                                  -- already being written: nothing new to pay for

  if not exists (select 1 from public.pipeline_items i join public.catalog_products p on p.workspace_id = i.workspace_id and p.cj_pid = i.cj_pid
                  where i.workspace_id = p_workspace and i.cj_pid = p_pid and p.hydrated_at is not null and p.availability = 'active') then
    raise exception 'product_unavailable' using errcode = '55000';
  end if;
  select id into cid from public.connections
   where workspace_id = p_workspace and provider = 'anthropic' and status = 'active' order by connected_at desc nulls last limit 1;
  if cid is null then raise exception 'ai_not_connected' using errcode = '55000'; end if;

  if (select count(*) from public.ai_requests where workspace_id = p_workspace and status <> 'cancelled'
         and created_at > now() - interval '1 hour') >= public._ai_hour_cap() then
    raise exception 'ai_hour_cap' using errcode = '54000';
  end if;
  select coalesce(sum(case when status in ('reserved','sent') then reserved_micro else charged_micro end), 0) into spent
    from public.ai_requests where workspace_id = p_workspace and created_at >= public._ai_month_start();
  if spent + public._ai_reserve_micro() > public._ai_limit_cents(p_workspace)::bigint * 10000 then
    raise exception 'ai_month_limit' using errcode = '54000';
  end if;

  insert into public.ai_requests (workspace_id, connection_id, cj_pid, requested_by, reserved_micro)
  values (p_workspace, cid, p_pid, auth.uid(), public._ai_reserve_micro()) returning id into rid;
  -- one attempt: the engine never sends the same request twice
  insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, max_attempts, requested_by, idempotency_key)
  values (p_workspace, cid, 'ai_copy', 'user', 20, jsonb_build_object('cj_pid', p_pid), 1, auth.uid(), 'ai:' || rid) returning id into jid;
  update public.ai_requests set job_id = jid where id = rid;
  return rid;
end $$;

-- ───────────────────────────── the engine's side ─────────────────────────────
-- As in S8a; a writing job may read the key too.
create or replace function public.ai_read_key(p_job uuid, p_token uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); s text;
begin
  if j.kind not in ('validate','ai_copy')
     or not exists (select 1 from public.connections c where c.id = j.connection_id and c.provider = 'anthropic'
                       and c.status not in ('pending','disconnecting','disconnected')) then
    raise exception 'wrong_provider' using errcode = '42501';
  end if;
  select d.decrypted_secret into s
    from public.connection_secrets cs join vault.decrypted_secrets d on d.id = cs.vault_secret_id
   where cs.connection_id = j.connection_id and cs.kind = 'api_key';
  if s is null then raise exception 'no_secret' using errcode = 'P0002'; end if;
  perform public._job_event(j, 'secret_read', 'info', 'admin', 'Credential read by sync engine', jsonb_build_object('kind', 'api_key'));
  return s;
end $$;

-- Marks the request as sent BEFORE the engine sends it. A second call for the same request is told so, and must not send.
create or replace function public.ai_copy_begin(p_job uuid, p_token uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); r public.ai_requests; facts jsonb;
begin
  if j.kind <> 'ai_copy' then raise exception 'wrong_provider' using errcode = '42501'; end if;
  select * into r from public.ai_requests where job_id = j.id for update;
  if not found then return jsonb_build_object('state', 'gone'); end if;
  if r.status = 'sent' then return jsonb_build_object('state', 'already_sent'); end if;
  if r.status <> 'reserved' then return jsonb_build_object('state', 'gone'); end if;
  if not exists (select 1 from public.pipeline_items where workspace_id = r.workspace_id and cj_pid = r.cj_pid) then
    return jsonb_build_object('state', 'gone');
  end if;
  facts := public._ai_copy_facts(r.workspace_id, r.cj_pid);
  if facts is null then return jsonb_build_object('state', 'gone'); end if;
  update public.ai_requests set status = 'sent', sent_at = now(), facts_hash = md5(facts::text) where id = r.id;
  return jsonb_build_object('state', 'go', 'facts', facts);
end $$;

-- Anthropic answered with an error, so nothing was written and nothing billed. The request may be sent again later.
create or replace function public.ai_copy_unsent(p_job uuid, p_token uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  update public.ai_requests set status = 'reserved', sent_at = null where job_id = j.id and status = 'sent';
  return found;
end $$;

-- Over without anything billed.
create or replace function public.ai_copy_not_billed(p_job uuid, p_token uuid, p_outcome text)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; done boolean;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null or j.kind <> 'ai_copy' then return false; end if;
  update public.ai_requests
     set status = 'failed', charged_micro = 0, finished_at = now(),
         outcome = case when p_outcome ~ '^[A-Za-z0-9_.-]{1,40}$' then p_outcome else 'error' end
   where job_id = j.id and status in ('reserved','sent');
  done := found;
  -- the key itself is the problem: the others waiting on it would only meet the same answer
  if p_outcome in ('invalid_credentials','permission_denied','billing') then
    update public.sync_jobs set status = 'cancelled', finished_at = now()
     where connection_id = j.connection_id and kind = 'ai_copy' and status = 'queued';
  end if;
  return done;
end $$;

-- Claude answered: record what it cost, and keep the draft if there is one. Deliberately works for a superseded job too
-- (the money was spent), but then keeps no draft.
create or replace function public.ai_copy_finish(
  p_job uuid, p_token uuid, p_outcome text, p_input_tokens int, p_output_tokens int, p_model text, p_content jsonb, p_flags jsonb)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; r public.ai_requests; kept boolean := false; tin int; tout int; mdl text;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null or j.kind <> 'ai_copy' then return false; end if;
  select * into r from public.ai_requests where job_id = j.id and status = 'sent' for update;
  if not found then return false; end if;
  tin := least(greatest(coalesce(p_input_tokens, 0), 0), 10000000);
  tout := least(greatest(coalesce(p_output_tokens, 0), 0), 10000000);
  mdl := left(coalesce(p_model, ''), 80);
  if p_content is not null and not j.cancel_requested
     and exists (select 1 from public.pipeline_items where workspace_id = r.workspace_id and cj_pid = r.cj_pid) then
    insert into public.ai_drafts (workspace_id, cj_pid, request_id, content, flags, model, facts_hash)
    values (r.workspace_id, r.cj_pid, r.id, p_content, coalesce(p_flags, '[]'::jsonb), mdl, r.facts_hash)
    on conflict (workspace_id, cj_pid) do update
      set request_id = excluded.request_id, content = excluded.content, flags = excluded.flags, model = excluded.model,
          facts_hash = excluded.facts_hash, in_exports = false, accepted_by = null, accepted_at = null, created_at = now();
    kept := true;
  end if;
  update public.ai_requests
     set status = case when kept then 'done' else 'failed' end,
         input_tokens = tin, output_tokens = tout, model = mdl, charged_micro = tin * 2::bigint + tout * 10::bigint,
         outcome = case when p_outcome ~ '^[A-Za-z0-9_.-]{1,40}$' then p_outcome else 'error' end,
         finished_at = now()
   where id = r.id;
  if kept then
    perform public._job_event(j, 'copy_written', 'info', 'workspace', 'Claude wrote a listing draft', jsonb_build_object('pid', r.cj_pid));
  end if;
  return true;
end $$;

revoke all on function public.ai_copy_begin(uuid, uuid), public.ai_copy_unsent(uuid, uuid), public.ai_copy_not_billed(uuid, uuid, text),
  public.ai_copy_finish(uuid, uuid, text, int, int, text, jsonb, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.ai_copy_begin(uuid, uuid), public.ai_copy_unsent(uuid, uuid), public.ai_copy_not_billed(uuid, uuid, text),
  public.ai_copy_finish(uuid, uuid, text, int, int, text, jsonb, jsonb) to cj_worker;
revoke all on function public.ai_requests_settle_on_job() from public, anon, authenticated;

-- ───────────────────────────── reading and using drafts ─────────────────────────────
create or replace function public.ai_copy_drafts(p_workspace uuid)
returns table (cj_pid text, request_id uuid, content jsonb, flags jsonb, model text, in_exports boolean, stale boolean, created_at timestamptz)
language sql stable security invoker set search_path = public, pg_temp as $$
  select d.cj_pid, d.request_id, d.content, d.flags, d.model, d.in_exports,
         d.facts_hash is distinct from md5(public._ai_copy_facts(d.workspace_id, d.cj_pid)::text), d.created_at
    from public.ai_drafts d
    join public.pipeline_items i on i.workspace_id = d.workspace_id and i.cj_pid = d.cj_pid
   where d.workspace_id = p_workspace
$$;

create or replace function public.ai_draft_use(p_workspace uuid, p_pid text, p_request uuid, p_use boolean)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.ai_drafts;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into d from public.ai_drafts where workspace_id = p_workspace and cj_pid = p_pid for update;
  -- the person approves the text they saw, not whatever replaced it since
  if not found or d.request_id is distinct from p_request then raise exception 'draft_changed' using errcode = '55000'; end if;
  if coalesce(p_use, false) then
    if jsonb_array_length(d.flags) > 0 then raise exception 'draft_flagged' using errcode = '55000'; end if;
    if d.facts_hash is distinct from md5(public._ai_copy_facts(p_workspace, p_pid)::text) then
      raise exception 'draft_stale' using errcode = '55000';
    end if;
    update public.ai_drafts set in_exports = true, accepted_by = auth.uid(), accepted_at = now() where workspace_id = p_workspace and cj_pid = p_pid;
  else
    update public.ai_drafts set in_exports = false, accepted_by = null, accepted_at = null where workspace_id = p_workspace and cj_pid = p_pid;
  end if;
end $$;

revoke all on function public.ai_usage(uuid), public.ai_set_monthly_limit(uuid, int), public.ai_copy_request(uuid, text),
  public.ai_copy_drafts(uuid), public.ai_draft_use(uuid, text, uuid, boolean) from public, anon;
grant execute on function public.ai_usage(uuid), public.ai_set_monthly_limit(uuid, int), public.ai_copy_request(uuid, text),
  public.ai_copy_drafts(uuid), public.ai_draft_use(uuid, text, uuid, boolean) to authenticated;

commit;
