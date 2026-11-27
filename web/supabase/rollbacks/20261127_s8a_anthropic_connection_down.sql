-- Rollback for 20261127000014_s8a_anthropic_connection.sql (local/dev use). Run as the database owner.
-- Anthropic connections are removed FIRST and their stored keys DELETED: the older claim and validate code would treat an
-- Anthropic key as a CJ key. The web and worker code must be reverted with this.
begin;

select public._connection_wipe(id, null, 'rollback') from public.connections where provider = 'anthropic' and status <> 'disconnected';

drop function if exists public.ai_read_key(uuid, uuid);

CREATE OR REPLACE FUNCTION public.connection_connect(p_workspace uuid, p_provider text, p_label text, p_cj_level smallint, p_secret text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare cid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_provider is distinct from 'cj' then raise exception 'provider not available' using errcode = '22023'; end if;   -- Anthropic arrives in S8
  cid := public.connection_create(p_workspace, p_provider, p_label, p_cj_level);
  perform public.connection_store_secret(cid, p_secret);
  return cid;
end $function$
;

CREATE OR REPLACE FUNCTION public.connection_store_secret(p_connection uuid, p_secret text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    -- credentials derived from the OLD key must never be used again
    delete from public.connection_secrets where connection_id = c.id and kind in ('tokens','webhook_key');
  end if;

  update public.connections
     set key_hint = '••••' || right(p_secret, 4), status = 'verifying', status_code = null, status_message = null,
         access_expires_at = case when old_id is null then access_expires_at else null end,
         refresh_expires_at = case when old_id is null then refresh_expires_at else null end
   where id = c.id;
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), case when old_id is null then 'secret_stored' else 'secret_rotated' end, 'info', 'admin', 'Credential saved', '{}'::jsonb, null);

  -- the key changed: results of any validation of the OLD key must never be applied
  update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = c.id and status = 'queued';
  update public.sync_jobs set cancel_requested = true where connection_id = c.id and status = 'running';
  insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, requested_by, idempotency_key)
  values (c.workspace_id, c.id, 'validate', 'user', 10, auth.uid(), 'validate:' || new_id)
  on conflict do nothing;
end $function$
;

CREATE OR REPLACE FUNCTION public.connections_removed_cleanup()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
end $function$
;

CREATE OR REPLACE FUNCTION public.claim_sync_job(p_worker text, p_lease_seconds integer DEFAULT 60)
 RETURNS TABLE(job_id uuid, claim_token uuid, conn_id uuid, ws_id uuid, job_kind text, job_params jsonb, job_cursor jsonb, job_attempts integer, lease_until timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
end $function$
;

CREATE OR REPLACE FUNCTION public.connection_assign_node(p_connection uuid, p_node uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare me text := public._calling_role(); n public.worker_nodes; cur uuid;
begin
  if not pg_has_role(me, 'cj_worker', 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into n from public.worker_nodes where id = p_node and db_role = me;       -- a node can only assign to itself
  if not found then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select worker_node_id into cur from public.connection_private where connection_id = p_connection for update;
  if cur = p_node then return; end if;
  if cur is not null then raise exception 'already assigned' using errcode = '55000'; end if;
  update public.worker_nodes set assigned_accounts = assigned_accounts + 1 where id = p_node and assigned_accounts < capacity_accounts;   -- atomic capacity check
  if not found then raise exception 'node_full' using errcode = '53400'; end if;
  update public.connection_private set worker_node_id = p_node where connection_id = p_connection;
end $function$
;

CREATE OR REPLACE FUNCTION public.connection_read_secret(p_connection uuid, p_kind text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare me text := public._calling_role(); s text; c public.connections;
begin
  if not pg_has_role(me, 'cj_worker', 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select cn.* into c from public.connections cn
    join public.connection_private p on p.connection_id = cn.id
    join public.worker_nodes n on n.id = p.worker_node_id
   where cn.id = p_connection and n.db_role = me;                                   -- node-bound
  if not found then raise exception 'not_assigned' using errcode = '42501'; end if;
  select d.decrypted_secret into s
    from public.connection_secrets cs join vault.decrypted_secrets d on d.id = cs.vault_secret_id
   where cs.connection_id = p_connection and cs.kind = p_kind;
  if s is null then raise exception 'no_secret' using errcode = 'P0002'; end if;
  perform public._emit_event(c.workspace_id, c.id, null, 'secret_read', 'info', 'admin', 'Credential read by sync engine', jsonb_build_object('kind', p_kind, 'node', me), null);
  return s;
end $function$
;

drop policy enr_insert on public.enrichments;
drop policy enr_update on public.enrichments;
create policy enr_insert on public.enrichments for insert to authenticated with check (public.is_member(workspace_id, 'member'));
create policy enr_update on public.enrichments for update to authenticated
  using (public.is_member(workspace_id, 'member')) with check (public.is_member(workspace_id, 'member'));

commit;
