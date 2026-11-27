-- Phase 3 / S1b — connections and secret custody (BYOK).
-- Invariants:
--   * Raw credentials live ONLY in Supabase Vault. Normal tables hold pointers and safe metadata.
--   * Browsers/web tier can WRITE a credential (admin only, auth.uid() checked in SQL) but can never read one.
--   * Only a worker DB role (member of cj_worker) assigned to the connection's node can decrypt it.
--   * Tenant isolation: composite FKs + RLS + no client write grants.

-- ───────────────────────────── worker nodes ─────────────────────────────
create table public.worker_nodes (
  id uuid primary key default gen_random_uuid(),
  label text not null unique check (char_length(label) between 1 and 60),
  db_role text not null unique,                       -- the LOGIN role this node connects as
  capacity_accounts smallint not null default 3 check (capacity_accounts between 1 and 50),
  assigned_accounts int not null default 0 check (assigned_accounts >= 0),
  public_key text,                                    -- reserved for optional client-side envelope encryption (H1)
  status text not null default 'online' check (status in ('online','draining','offline')),
  last_seen_at timestamptz,
  version text,
  created_at timestamptz not null default now(),
  check (assigned_accounts <= capacity_accounts)
);
alter table public.worker_nodes enable row level security;
revoke all on public.worker_nodes from anon, authenticated, public;
-- only non-sensitive columns are readable (so the UI can show "sync engine online")
grant select (id, label, status, last_seen_at) on public.worker_nodes to authenticated;
create policy worker_nodes_read on public.worker_nodes for select to authenticated using (true);

-- ───────────────────────────── connections (client-safe metadata only) ─────────────────────────────
create table public.connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces on delete cascade,
  provider text not null check (provider in ('cj','anthropic')),
  label text not null check (char_length(label) between 1 and 60),
  status text not null default 'pending' check (status in
    ('pending','verifying','active','invalid_credentials','token_expired','rate_limited','suspended','waiting_capacity','error','disconnecting','disconnected')),
  status_code text check (status_code is null or char_length(status_code) <= 40),
  status_message text check (status_message is null or char_length(status_message) <= 300),
  key_hint text check (key_hint is null or char_length(key_hint) <= 12),   -- "••••a1f9": last 4 only
  cj_level smallint not null default 1 check (cj_level between 1 and 5),
  qps_limit smallint not null default 1 check (qps_limit between 1 and 6),
  max_daily_points_pct smallint not null default 60 check (max_daily_points_pct between 10 and 80),
  points_total int, points_remaining int, points_used_today int, points_seen_at timestamptz,
  access_expires_at timestamptz, refresh_expires_at timestamptz,
  connected_by uuid references auth.users on delete set null,
  connected_at timestamptz, last_validated_at timestamptz, last_success_at timestamptz, last_error_at timestamptz,
  ip_whitelisted boolean not null default false,
  webhook_state text not null default 'off' check (webhook_state in ('off','pending','on','closed')),
  disconnected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, workspace_id)
);
-- one live connection per provider per workspace
create unique index connections_one_active_per_provider on public.connections (workspace_id, provider) where status <> 'disconnected';
create index connections_workspace_idx on public.connections (workspace_id, created_at desc);
create trigger connections_updated_at before update on public.connections for each row execute function public.set_updated_at();
alter table public.connections enable row level security;
revoke all on public.connections from anon, authenticated, public;
grant select on public.connections to authenticated;
create policy connections_read on public.connections for select to authenticated using (public.is_member(workspace_id));

-- ───────────────────────────── connection_private (never client-readable) ─────────────────────────────
create table public.connection_private (
  connection_id uuid primary key,
  workspace_id uuid not null,
  account_fingerprint text,                           -- hmac(openId, pepper); set by the worker after validation
  worker_node_id uuid references public.worker_nodes,
  webhook_path_token text not null default encode(gen_random_bytes(18), 'hex'),
  version int not null default 1,
  foreign key (connection_id, workspace_id) references public.connections (id, workspace_id) on delete cascade
);
-- one CJ account cannot back two workspaces (blocks quota multiplication); error stays generic to callers
create unique index connection_private_fingerprint_uniq on public.connection_private (account_fingerprint) where account_fingerprint is not null;
alter table public.connection_private enable row level security;
revoke all on public.connection_private from anon, authenticated, public;

-- ───────────────────────────── connection_secrets (pointers into Vault) ─────────────────────────────
create table public.connection_secrets (
  connection_id uuid not null,
  workspace_id uuid not null,
  kind text not null check (kind in ('api_key','tokens','webhook_key')),
  vault_secret_id uuid not null,
  version int not null default 1,
  created_at timestamptz not null default now(),
  rotated_at timestamptz,
  primary key (connection_id, kind),
  foreign key (connection_id, workspace_id) references public.connections (id, workspace_id) on delete cascade
);
alter table public.connection_secrets enable row level security;
revoke all on public.connection_secrets from anon, authenticated, public;

-- Deleting a pointer (including by cascade from a workspace/connection) must delete the ciphertext too.
create or replace function public.connection_secrets_purge_vault() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from vault.secrets where id = old.vault_secret_id;
  return old;
end $$;
revoke all on function public.connection_secrets_purge_vault() from public, anon, authenticated;
create trigger connection_secrets_purge after delete on public.connection_secrets
  for each row execute function public.connection_secrets_purge_vault();

-- ───────────────────────────── integration_events (append-only operational log) ─────────────────────────────
create table public.integration_events (
  id bigserial primary key,
  workspace_id uuid not null references public.workspaces on delete cascade,
  connection_id uuid,
  job_id uuid,
  actor uuid,                                         -- null = system
  kind text not null check (kind ~ '^[a-z][a-z0-9_]*$' and char_length(kind) <= 40),
  severity text not null default 'info' check (severity in ('info','warn','error')),
  visibility text not null default 'workspace' check (visibility in ('workspace','admin')),
  message text,
  meta jsonb not null default '{}'::jsonb,
  request_id text,
  created_at timestamptz not null default now()
);
create index integration_events_ws_idx on public.integration_events (workspace_id, created_at desc);
create index integration_events_conn_idx on public.integration_events (connection_id, created_at desc);

-- sanitise on the way in: redact text, keep only allow-listed scalar meta keys, cap sizes
create or replace function public.integration_events_sanitize() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  clean jsonb := '{}'::jsonb; k text; v jsonb;
  allowed text[] := array['count','status','from','to','code','duration_ms','role','reason','kind','attempt','points','node','provider','http_status'];
begin
  new.message := left(public.redact_text(new.message), 500);
  new.request_id := left(public.redact_text(new.request_id), 80);
  if jsonb_typeof(new.meta) = 'object' then
    for k, v in select * from jsonb_each(new.meta) loop
      if k = any(allowed) and jsonb_typeof(v) in ('string','number','boolean') then
        clean := clean || jsonb_build_object(k, case when jsonb_typeof(v) = 'string' then to_jsonb(left(public.redact_text(v #>> '{}'), 200)) else v end);
      end if;
    end loop;
  end if;
  new.meta := clean;
  return new;
end $$;
create trigger integration_events_sanitize before insert on public.integration_events
  for each row execute function public.integration_events_sanitize();

-- Append-only. The one exception: an FK cascade (workspace/connection deletion) runs the trigger at depth > 1.
create or replace function public.integration_events_immutable() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old; end if;
  raise exception 'integration_events is append-only' using errcode = '42501';
end $$;
create trigger integration_events_no_update before update on public.integration_events for each row execute function public.integration_events_immutable();
create trigger integration_events_no_delete before delete on public.integration_events for each row execute function public.integration_events_immutable();

alter table public.integration_events enable row level security;
revoke all on public.integration_events from anon, authenticated, public;
grant select on public.integration_events to authenticated;
create policy integration_events_read on public.integration_events for select to authenticated
  using (public.is_member(workspace_id, 'admin') or (visibility = 'workspace' and public.is_member(workspace_id)));

-- ───────────────────────────── internal helpers (no client grants) ─────────────────────────────
create or replace function public._emit_event(p_ws uuid, p_conn uuid, p_actor uuid, p_kind text, p_sev text, p_vis text, p_msg text, p_meta jsonb, p_req text)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.integration_events (workspace_id, connection_id, actor, kind, severity, visibility, message, meta, request_id)
  values (p_ws, p_conn, p_actor, p_kind, p_sev, p_vis, p_msg, coalesce(p_meta, '{}'::jsonb), p_req)
$$;
revoke all on function public._emit_event(uuid, uuid, uuid, text, text, text, text, jsonb, text) from public, anon, authenticated;

-- Identity of the DB role actually calling: honours SET ROLE (so tests can impersonate a node) and
-- falls back to the login role for real direct connections.
create or replace function public._calling_role() returns text
language sql stable set search_path = pg_catalog as $$
  select coalesce(nullif(current_setting('role', true), 'none'), session_user::text)
$$;
revoke all on function public._calling_role() from public, anon, authenticated;

-- ───────────────────────────── client-callable (authenticated) ─────────────────────────────
create or replace function public.connection_create(p_workspace uuid, p_provider text, p_label text, p_cj_level smallint default 1)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare cid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'admin') then
    raise exception 'insufficient privilege' using errcode = '42501';
  end if;
  if p_provider not in ('cj','anthropic') then raise exception 'invalid provider' using errcode = '22023'; end if;
  if p_label is null or char_length(trim(p_label)) not between 1 and 60 then raise exception 'invalid label' using errcode = '22023'; end if;
  begin
    insert into public.connections (workspace_id, provider, label, cj_level, qps_limit, connected_by)
    values (p_workspace, p_provider, trim(p_label), coalesce(p_cj_level, 1),
            case coalesce(p_cj_level, 1) when 1 then 1 when 2 then 2 when 3 then 4 else 6 end, auth.uid())
    returning id into cid;
  exception when unique_violation then
    raise exception 'connection_conflict' using errcode = '23505';   -- generic: never says where/why
  end;
  insert into public.connection_private (connection_id, workspace_id) values (cid, p_workspace);
  perform public._emit_event(p_workspace, cid, auth.uid(), 'connect_requested', 'info', 'admin', 'Connection created', jsonb_build_object('provider', p_provider), null);
  return cid;
end $$;

-- WRITE-ONLY. Returns nothing. Never echoes the secret (not even in errors).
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

-- ───────────────────────────── worker-only ─────────────────────────────
create or replace function public.connection_assign_node(p_connection uuid, p_node uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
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
end $$;

create or replace function public.connection_read_secret(p_connection uuid, p_kind text)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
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
end $$;

-- Worker stores derived credentials (tokens, webhook key). Never callable by clients.
create or replace function public.connection_store_derived(p_connection uuid, p_kind text, p_secret text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me text := public._calling_role(); c public.connections; old_id uuid; new_id uuid; ver int;
begin
  if not pg_has_role(me, 'cj_worker', 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_kind not in ('tokens','webhook_key') then raise exception 'invalid kind' using errcode = '22023'; end if;
  select cn.* into c from public.connections cn
    join public.connection_private p on p.connection_id = cn.id
    join public.worker_nodes n on n.id = p.worker_node_id
   where cn.id = p_connection and n.db_role = me;
  if not found then raise exception 'not_assigned' using errcode = '42501'; end if;
  select vault_secret_id, version into old_id, ver from public.connection_secrets where connection_id = c.id and kind = p_kind;
  new_id := vault.create_secret(p_secret, 'conn:' || c.id || ':' || p_kind || ':v' || coalesce(ver + 1, 1), 'arcatic derived credential');
  if old_id is null then
    insert into public.connection_secrets (connection_id, workspace_id, kind, vault_secret_id) values (c.id, c.workspace_id, p_kind, new_id);
  else
    update public.connection_secrets set vault_secret_id = new_id, version = ver + 1, rotated_at = now() where connection_id = c.id and kind = p_kind;
    delete from vault.secrets where id = old_id;
  end if;
end $$;

create or replace function public.connection_purge(p_connection uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me text := public._calling_role(); c public.connections; node uuid;
begin
  if not pg_has_role(me, 'cj_worker', 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select cn.* into c from public.connections cn
    join public.connection_private p on p.connection_id = cn.id
    join public.worker_nodes n on n.id = p.worker_node_id
   where cn.id = p_connection and n.db_role = me;
  if not found then raise exception 'not_assigned' using errcode = '42501'; end if;
  delete from public.connection_secrets where connection_id = c.id;                  -- trigger deletes the Vault rows
  select worker_node_id into node from public.connection_private where connection_id = c.id;
  update public.connection_private set worker_node_id = null, account_fingerprint = null, version = version + 1 where connection_id = c.id;
  update public.worker_nodes set assigned_accounts = greatest(assigned_accounts - 1, 0) where id = node;
  update public.connections set status = 'disconnected', status_code = null, status_message = null, key_hint = null,
         access_expires_at = null, refresh_expires_at = null, disconnected_at = now(), webhook_state = 'off' where id = c.id;
  perform public._emit_event(c.workspace_id, c.id, null, 'disconnected', 'info', 'workspace', 'Connection removed; stored credentials deleted', '{}'::jsonb, null);
end $$;

create or replace function public.emit_integration_event(p_connection uuid, p_kind text, p_severity text, p_visibility text, p_message text, p_meta jsonb default '{}'::jsonb, p_request_id text default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare me text := public._calling_role(); c public.connections;
begin
  if not pg_has_role(me, 'cj_worker', 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select cn.* into c from public.connections cn
    join public.connection_private p on p.connection_id = cn.id
    join public.worker_nodes n on n.id = p.worker_node_id
   where cn.id = p_connection and n.db_role = me;
  if not found then raise exception 'not_assigned' using errcode = '42501'; end if;
  perform public._emit_event(c.workspace_id, c.id, null, p_kind, p_severity, p_visibility, p_message, p_meta, p_request_id);
end $$;

-- ───────────────────────────── function grants (explicit; default is none) ─────────────────────────────
revoke all on function public.connection_create(uuid, text, text, smallint)  from public, anon, authenticated;
revoke all on function public.connection_store_secret(uuid, text)            from public, anon, authenticated;
revoke all on function public.connection_assign_node(uuid, uuid)             from public, anon, authenticated;
revoke all on function public.connection_read_secret(uuid, text)             from public, anon, authenticated;
revoke all on function public.connection_store_derived(uuid, text, text)     from public, anon, authenticated;
revoke all on function public.connection_purge(uuid)                         from public, anon, authenticated;
revoke all on function public.emit_integration_event(uuid, text, text, text, text, jsonb, text) from public, anon, authenticated;

grant execute on function public.connection_create(uuid, text, text, smallint) to authenticated;
grant execute on function public.connection_store_secret(uuid, text)           to authenticated;
grant execute on function public.connection_assign_node(uuid, uuid)            to cj_worker;
grant execute on function public.connection_read_secret(uuid, text)            to cj_worker;
grant execute on function public.connection_store_derived(uuid, text, text)    to cj_worker;
grant execute on function public.connection_purge(uuid)                        to cj_worker;
grant execute on function public.emit_integration_event(uuid, text, text, text, text, jsonb, text) to cj_worker;
