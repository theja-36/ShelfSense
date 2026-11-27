-- Phase 3 / S3 — connection lifecycle: atomic connect, rotate (hardened), re-verify, and disconnect.
-- Invariants:
--   * Disconnect destroys every stored credential IMMEDIATELY and in one transaction (api key, tokens, webhook key from Vault),
--     releases the node slot and the CJ-account fingerprint, and supersedes in-flight jobs. It does not depend on a worker being online.
--     (Late writes by a worker that was mid-job are already refused by the S2a state functions: cancelled job + removed connection.)
--   * Rotating a key also destroys the derived tokens of the OLD key, so nothing issued for the previous key is ever used again.
--   * Every function is admin-only (auth.uid() + is_member(...,'admin') in SQL), answers "missing" and "forbidden" identically,
--     and never returns or echoes a secret.

-- ───────────────────────────── internal: wipe a connection ─────────────────────────────
create or replace function public._connection_wipe(p_connection uuid, p_actor uuid, p_reason text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.connections; node uuid;
begin
  select * into c from public.connections where id = p_connection for update;
  if not found or c.status = 'disconnected' then return; end if;
  -- 1) supersede work first: waits for (and so serialises with) any worker call currently holding a job row
  update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = c.id and status = 'queued';
  update public.sync_jobs set cancel_requested = true where connection_id = c.id and status = 'running';
  -- 2) destroy credentials (the trigger deletes the Vault rows)
  delete from public.connection_secrets where connection_id = c.id;
  -- 3) release the node slot and the CJ-account fingerprint
  select worker_node_id into node from public.connection_private where connection_id = c.id for update;
  update public.connection_private set worker_node_id = null, account_fingerprint = null, version = version + 1 where connection_id = c.id;
  if node is not null then
    update public.worker_nodes set assigned_accounts = greatest(assigned_accounts - 1, 0) where id = node;
  end if;
  -- 4) the row stays as history, with nothing sensitive on it
  update public.connections
     set status = 'disconnected', status_code = null, status_message = null, key_hint = null,
         access_expires_at = null, refresh_expires_at = null, disconnected_at = now(), webhook_state = 'off'
   where id = c.id;
  perform public._emit_event(c.workspace_id, c.id, p_actor, 'disconnected', 'info', 'workspace', 'Connection removed; stored credentials deleted',
                             jsonb_build_object('reason', p_reason), null);
end $$;
revoke all on function public._connection_wipe(uuid, uuid, text) from public, anon, authenticated;

-- ───────────────────────────── client-callable (authenticated, admin only) ─────────────────────────────
-- Atomic "connect": creates the connection and stores the key in ONE transaction (no orphan "pending" connection if the key is malformed).
create or replace function public.connection_connect(p_workspace uuid, p_provider text, p_label text, p_cj_level smallint, p_secret text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare cid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_provider is distinct from 'cj' then raise exception 'provider not available' using errcode = '22023'; end if;   -- Anthropic arrives in S8
  cid := public.connection_create(p_workspace, p_provider, p_label, p_cj_level);
  perform public.connection_store_secret(cid, p_secret);
  return cid;
end $$;

create or replace function public.connection_request_disconnect(p_connection uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.connections;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into c from public.connections where id = p_connection;
  if not found or not public.is_member(c.workspace_id, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if c.status = 'disconnected' then return; end if;                               -- idempotent
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'disconnect_requested', 'info', 'admin', 'Disconnect requested', '{}'::jsonb, null);
  perform public._connection_wipe(c.id, auth.uid(), 'user_request');
end $$;

-- "Check again": re-verifies the stored key without changing it (for waiting_capacity / error / token_expired / rate_limited ...).
create or replace function public.connection_request_validation(p_connection uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.connections;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into c from public.connections where id = p_connection for update;
  if not found or not public.is_member(c.workspace_id, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if c.status in ('disconnected','disconnecting') then raise exception 'connection is not editable' using errcode = '55000'; end if;
  if not exists (select 1 from public.connection_secrets where connection_id = c.id and kind = 'api_key') then
    raise exception 'no_secret' using errcode = '55000';
  end if;
  -- already being verified: nothing to do
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = 'validate' and status in ('queued','running')) then return; end if;
  -- cheap flood guard: one user-triggered check per 10 s per connection
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = 'validate' and trigger = 'user' and created_at > now() - interval '10 seconds') then
    raise exception 'too_soon' using errcode = '54000';
  end if;
  update public.connections set status = 'verifying', status_code = null, status_message = null where id = c.id;
  insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, requested_by, idempotency_key)
  values (c.workspace_id, c.id, 'validate', 'user', 10, auth.uid(), 'revalidate:' || gen_random_uuid());
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'validation_requested', 'info', 'admin', 'Verification requested', '{}'::jsonb, null);
end $$;

-- ───────────────────────────── rotate: connection_store_secret, hardened ─────────────────────────────
-- Same contract as S2a. Additions: when a key is REPLACED, the tokens/webhook key derived from the old key are destroyed too.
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
end $$;

-- ───────────────────────────── grants (explicit; default is none) ─────────────────────────────
revoke all on function public.connection_connect(uuid, text, text, smallint, text) from public, anon;
revoke all on function public.connection_request_disconnect(uuid)                  from public, anon;
revoke all on function public.connection_request_validation(uuid)                  from public, anon;
grant execute on function public.connection_connect(uuid, text, text, smallint, text) to authenticated;
grant execute on function public.connection_request_disconnect(uuid)                  to authenticated;
grant execute on function public.connection_request_validation(uuid)                  to authenticated;
revoke all on function public.connection_store_secret(uuid, text) from public, anon;
grant execute on function public.connection_store_secret(uuid, text) to authenticated;
