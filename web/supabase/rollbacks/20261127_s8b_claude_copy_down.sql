-- Rollback for 20261127000015_s8b_claude_copy.sql (local/dev use). Run as the database owner.
-- Deletes every Claude draft, the spend record and the monthly limits, and removes writing jobs. Stored keys and connections
-- stay (S8a). The web and worker code must be reverted with this.
begin;

drop trigger if exists sync_jobs_ai_settle on public.sync_jobs;
drop trigger if exists sync_jobs_ai_settle_deleted on public.sync_jobs;
drop function if exists public.ai_requests_settle_on_job();

drop function if exists public.ai_draft_use(uuid, text, uuid, boolean);
drop function if exists public.ai_copy_drafts(uuid);
drop function if exists public.ai_copy_finish(uuid, uuid, text, int, int, text, jsonb, jsonb);
drop function if exists public.ai_copy_not_billed(uuid, uuid, text);
drop function if exists public.ai_copy_unsent(uuid, uuid);
drop function if exists public.ai_copy_begin(uuid, uuid);
drop function if exists public.ai_copy_request(uuid, text);
drop function if exists public.ai_set_monthly_limit(uuid, int);
drop function if exists public.ai_usage(uuid);
drop function if exists public._ai_copy_facts(uuid, text);
drop function if exists public._ai_limit_cents(uuid);
drop function if exists public._ai_month_start();
drop function if exists public._ai_hour_cap();
drop function if exists public._ai_reserve_micro();
drop table if exists public.ai_drafts, public.ai_requests, public.ai_settings;
delete from public.integration_events where kind in ('copy_written','ai_limit_changed');

delete from public.sync_jobs where kind = 'ai_copy';
alter table public.sync_jobs drop constraint sync_jobs_kind_check;
alter table public.sync_jobs add constraint sync_jobs_kind_check
  check (kind in ('validate','token_refresh','discovery','hydrate','refresh','webhook_refresh','webhook_sync','saved_search'));
drop index public.sync_jobs_one_queued_kind;
create unique index sync_jobs_one_queued_kind on public.sync_jobs (connection_id, kind) where status = 'queued';

-- as in S8a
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
            or (p.worker_node_id is null and sj.kind = 'validate' and n.status = 'online'
                and (c.provider = 'anthropic' or n.assigned_accounts < n.capacity_accounts)))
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
      if j.provider = 'cj' then
        update public.worker_nodes set assigned_accounts = assigned_accounts + 1
         where id = n.id and assigned_accounts < capacity_accounts;                  -- atomic capacity check
        if not found then continue; end if;
        update public.connection_private set worker_node_id = n.id where connection_id = j.connection_id;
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

create or replace function public.ai_read_key(p_job uuid, p_token uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); s text;
begin
  if j.kind <> 'validate'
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

commit;
