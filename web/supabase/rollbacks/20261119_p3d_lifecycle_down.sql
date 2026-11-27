-- Rolls back S3: drops the lifecycle functions and restores connection_store_secret to its S2a behaviour.
drop function if exists public.connection_connect(uuid, text, text, smallint, text);
drop function if exists public.connection_request_disconnect(uuid);
drop function if exists public.connection_request_validation(uuid);
drop function if exists public._connection_wipe(uuid, uuid, text);
create or replace function public.connection_store_secret(p_connection uuid, p_secret text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.connections; old_id uuid; new_id uuid; ver int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into c from public.connections where id = p_connection;
  if not found or not public.is_member(c.workspace_id, 'admin') then
    raise exception 'insufficient privilege' using errcode = '42501';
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
  update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = c.id and status = 'queued';
  update public.sync_jobs set cancel_requested = true where connection_id = c.id and status = 'running';
  insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, requested_by, idempotency_key)
  values (c.workspace_id, c.id, 'validate', 'user', 10, auth.uid(), 'validate:' || new_id)
  on conflict do nothing;
end $$;
