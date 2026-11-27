-- Phase 3 / S1a — foundations for BYOK secret custody.
--  * close the forgeable audit_log insert path
--  * redaction helper, updated_at trigger, platform_admins
--  * worker group role (no login) and default-privilege hardening
-- Design: docs/05-phase3-byok-cj-plan.md, docs/06-phase3-review-and-sessions.md

-- ───────────────────────────── generic helpers ─────────────────────────────
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- Removes anything that looks like a credential, token, signature or IP address from free text.
-- Used on every message/meta value written to integration_events / audit_log and by error handlers.
create or replace function public.redact_text(t text) returns text
language plpgsql immutable set search_path = pg_catalog as $$
declare r text := t;
begin
  if r is null then return null; end if;
  -- CJ API keys look like  CJUserNum@api@<long token>
  r := regexp_replace(r, '[A-Za-z0-9._-]+@api@[A-Za-z0-9._-]+', '[redacted-key]', 'g');
  -- JWT-shaped strings (supabase keys, access tokens)
  r := regexp_replace(r, 'eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*', '[redacted-jwt]', 'g');
  r := regexp_replace(r, '(Bearer|bearer|BEARER)[[:space:]]+[A-Za-z0-9._~+/=-]+', 'Bearer [redacted]', 'g');
  r := regexp_replace(r, 'sb_secret_[A-Za-z0-9_-]+', '[redacted]', 'g');
  r := regexp_replace(r, 'sk-ant-[A-Za-z0-9_-]+', '[redacted]', 'g');
  -- IPv4 (CJ error text echoes the caller's IP: "one ip limit 3 users, Your Ip is 1.2.3.4")
  r := regexp_replace(r, '([0-9]{1,3}\.){3}[0-9]{1,3}', '[ip]', 'g');
  -- IPv6: require >= 5 hex groups so clock times such as 12:30:45 are left alone
  r := regexp_replace(r, '([0-9a-fA-F]{1,4}:){4,7}[0-9a-fA-F]{1,4}', '[ip]', 'g');
  -- key=value / "key": "value" pairs whose key name looks sensitive
  r := regexp_replace(r, '(\m(api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|authorization|openid|password|sign)"?[[:space:]]*[:=][[:space:]]*"?)[^[:space:]",}]+', '\1[redacted]', 'gi');
  return r;
end $$;

-- ───────────────────────────── platform staff ─────────────────────────────
-- Staff are rows in a table (never a JWT claim a user could mint). No client grants.
create table public.platform_admins (
  user_id uuid primary key references auth.users on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;
revoke all on public.platform_admins from anon, authenticated, public;

create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid())
$$;
revoke all on function public.is_platform_admin() from public, anon;
grant execute on function public.is_platform_admin() to authenticated;

-- ───────────────────────────── audit_log: no more forgeable inserts ─────────────────────────────
-- Phase 2 let any *member* insert arbitrary action/meta rows. Writes now go through audit_write().
drop policy if exists audit_insert on public.audit_log;
revoke insert, update, delete on public.audit_log from authenticated, anon;
revoke usage, select, update on sequence public.audit_log_id_seq from authenticated, anon;

create or replace function public.audit_write(p_workspace uuid, p_action text, p_target text default null, p_meta jsonb default '{}'::jsonb)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  clean jsonb := '{}'::jsonb;
  k text; v jsonb;
  allowed text[] := array['count','role','reason','from','to','name','provider','status','email_domain'];
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then
    raise exception 'insufficient privilege' using errcode = '42501';
  end if;
  if p_action is null or p_action !~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$' or char_length(p_action) > 60 then
    raise exception 'invalid action' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_meta, '{}'::jsonb)) = 'object' then
    for k, v in select * from jsonb_each(coalesce(p_meta, '{}'::jsonb)) loop
      if k = any(allowed) and jsonb_typeof(v) in ('string','number','boolean') then
        clean := clean || jsonb_build_object(k, case when jsonb_typeof(v) = 'string' then to_jsonb(left(public.redact_text(v #>> '{}'), 200)) else v end);
      end if;
    end loop;
  end if;
  -- the actor is ALWAYS the caller; it is not a parameter
  insert into public.audit_log (workspace_id, actor, action, target, meta)
  values (p_workspace, auth.uid(), p_action, left(public.redact_text(p_target), 200), clean);
end $$;
revoke all on function public.audit_write(uuid, text, text, jsonb) from public, anon;
grant execute on function public.audit_write(uuid, text, text, jsonb) to authenticated;

-- ───────────────────────────── worker role + default privileges ─────────────────────────────
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'cj_worker') then
    create role cj_worker nologin;   -- group role; per-node LOGIN roles join it (created out-of-band, never in a migration)
  end if;
end $$;
grant usage on schema public to cj_worker;

-- New objects created by the migration owner must NOT be reachable by the Data API roles by default.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;
-- PostgreSQL grants EXECUTE to PUBLIC on every new function by default; that default is global (not per-schema),
-- so it must be revoked without IN SCHEMA. Every function in this project grants EXECUTE explicitly.
alter default privileges for role postgres revoke execute on functions from public;
