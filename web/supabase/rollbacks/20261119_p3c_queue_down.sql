-- Manual rollback of Phase 3 / S2a (NOT applied automatically). Run as postgres on the LOCAL stack / psql.
-- Restores S1's connection_store_secret (no queue wiring) and removes the queue, its functions and its table.
-- No S1 data is touched. (Queued/finished job rows are discarded with the table.)

-- 1. S1 behaviour of connection_store_secret (identical to migration 20261119000002)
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
    -- rotation: point at the new secret first, then delete the old ciphertext (the delete trigger is not involved: we update, not delete the pointer)
    update public.connection_secrets set vault_secret_id = new_id, version = ver + 1, rotated_at = now() where connection_id = c.id and kind = 'api_key';
    delete from vault.secrets where id = old_id;
  end if;

  update public.connections set key_hint = '••••' || right(p_secret, 4), status = 'verifying', status_code = null, status_message = null where id = c.id;
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), case when old_id is null then 'secret_stored' else 'secret_rotated' end, 'info', 'admin', 'Credential saved', '{}'::jsonb, null);
end $$;
revoke all on function public.connection_store_secret(uuid, text) from public, anon;
grant execute on function public.connection_store_secret(uuid, text) to authenticated;

-- 2. worker-facing functions
drop function if exists public.job_store_derived(uuid, uuid, text, text);
drop function if exists public.connection_set_fingerprint(uuid, uuid, text);
drop function if exists public.connection_record_points(uuid, uuid, int, int, int);
drop function if exists public.connection_set_status(uuid, uuid, text, text, text);
drop function if exists public.connection_mark_active(uuid, uuid, timestamptz, timestamptz);
drop function if exists public.enqueue_due_token_refreshes();
drop function if exists public.expire_stale_verifications();
drop function if exists public.reap_expired_leases();
drop function if exists public.release_job(uuid, uuid, int);
drop function if exists public.fail_job(uuid, uuid, text, text, boolean, int, boolean);
drop function if exists public.complete_job(uuid, uuid);
drop function if exists public.heartbeat_job(uuid, uuid, int);
drop function if exists public.claim_sync_job(text, int);
drop function if exists public.worker_heartbeat(text);

-- 3. internal helpers
drop function if exists public._job_for_state(uuid, uuid);
drop function if exists public._job_terminal_failure(public.sync_jobs, text, text);
drop function if exists public._job_event(public.sync_jobs, text, text, text, text, jsonb);
drop function if exists public._job_fence(uuid, uuid);
drop function if exists public._backoff_seconds(int);
drop function if exists public._caller_node();

-- 4. the table (drops its indexes, triggers and policy) and its trigger function
drop table if exists public.sync_jobs;
drop function if exists public.sync_jobs_sanitize();
