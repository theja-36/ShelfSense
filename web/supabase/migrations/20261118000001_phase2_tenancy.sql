-- Arcatic Inventory — Phase 2: identity, workspaces, per-workspace product state.
-- Product catalog normalisation (products/snapshots/observations) arrives with the CJ sync in Phase 3;
-- until then product ids are opaque text keys (demo catalog ids 'p001', live picks 'cj-<pid>').

create extension if not exists pgcrypto;

-- ───────────────────────────── helpers ─────────────────────────────
create or replace function public.role_rank(r text) returns int
language sql immutable as $$
  select case r when 'viewer' then 1 when 'member' then 2 when 'admin' then 3 when 'owner' then 4 else 0 end
$$;

-- ───────────────────────────── tables ─────────────────────────────
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text,
  created_at timestamptz not null default now()
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 80),
  plan text not null default 'free' check (plan in ('free','starter','pro','studio')),
  store_domain text check (store_domain is null or char_length(store_domain) <= 253),
  target_region text not null default 'US' check (target_region in ('US','UK','EU')),
  onboarded boolean not null default false,
  created_by uuid references auth.users,
  created_at timestamptz not null default now()
);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  role text not null check (role in ('owner','admin','member','viewer')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index workspace_members_user_idx on public.workspace_members (user_id);

create table public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces on delete cascade,
  email text not null check (position('@' in email) > 1),
  role text not null default 'member' check (role in ('admin','member','viewer')),
  token text not null unique default encode(gen_random_bytes(24), 'hex'),
  invited_by uuid references auth.users,
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);
create index workspace_invites_ws_idx on public.workspace_invites (workspace_id);

create table public.workspace_settings (
  workspace_id uuid primary key references public.workspaces on delete cascade,
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object' and pg_column_size(settings) < 20000),
  updated_by uuid references auth.users,
  updated_at timestamptz not null default now()
);

create table public.workspace_products (
  workspace_id uuid not null references public.workspaces on delete cascade,
  product_id text not null check (char_length(product_id) between 1 and 80),
  approved boolean not null default false,
  approved_by uuid references auth.users,
  approved_at timestamptz,
  notes text check (notes is null or char_length(notes) <= 4000),
  primary key (workspace_id, product_id)
);

create table public.enrichments (
  workspace_id uuid not null references public.workspaces on delete cascade,
  product_id text not null check (char_length(product_id) between 1 and 80),
  data jsonb not null check (pg_column_size(data) < 100000),
  source text not null check (source in ('claude','template')),
  model text,
  created_by uuid references auth.users,
  created_at timestamptz not null default now(),
  primary key (workspace_id, product_id)
);

create table public.live_picks (
  workspace_id uuid not null references public.workspaces on delete cascade,
  product_id text not null check (char_length(product_id) between 1 and 80),
  data jsonb not null check (pg_column_size(data) < 100000),
  created_at timestamptz not null default now(),
  primary key (workspace_id, product_id)
);

create table public.audit_log (
  id bigserial primary key,
  workspace_id uuid not null references public.workspaces on delete cascade,
  actor uuid references auth.users,
  action text not null,
  target text,
  meta jsonb,
  at timestamptz not null default now()
);
create index audit_log_ws_idx on public.audit_log (workspace_id, at desc);

-- ───────────────────────────── membership check ─────────────────────────────
-- SECURITY DEFINER so policies can consult workspace_members without recursing into its own RLS.
create or replace function public.is_member(ws uuid, min_role text default 'viewer') returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.workspace_members m
    where m.workspace_id = ws and m.user_id = auth.uid()
      and public.role_rank(m.role) >= public.role_rank(min_role))
$$;

create or replace function public.shares_workspace(other uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.workspace_members a
    join public.workspace_members b on a.workspace_id = b.workspace_id
    where a.user_id = auth.uid() and b.user_id = other)
$$;

-- ───────────────────────────── RPCs (the only way to create tenants / join) ─────────────────────────────
create or replace function public.create_workspace(p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare ws uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  insert into public.workspaces (name, created_by) values (trim(p_name), auth.uid()) returning id into ws;
  insert into public.workspace_members (workspace_id, user_id, role) values (ws, auth.uid(), 'owner');
  insert into public.workspace_settings (workspace_id, updated_by) values (ws, auth.uid());
  insert into public.audit_log (workspace_id, actor, action) values (ws, auth.uid(), 'workspace.created');
  return ws;
end $$;

create or replace function public.accept_invite(p_token text) returns uuid
language plpgsql security definer set search_path = public as $$
declare inv public.workspace_invites; me text;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select email into me from auth.users where id = auth.uid();
  select * into inv from public.workspace_invites where token = p_token for update;
  if not found or inv.accepted_at is not null or inv.expires_at < now() then
    raise exception 'invite is invalid or expired' using errcode = 'P0001';
  end if;
  if lower(inv.email) <> lower(me) then
    raise exception 'this invite was sent to a different email address' using errcode = 'P0001';
  end if;
  insert into public.workspace_members (workspace_id, user_id, role) values (inv.workspace_id, auth.uid(), inv.role)
    on conflict (workspace_id, user_id) do nothing;
  update public.workspace_invites set accepted_at = now() where id = inv.id;
  insert into public.audit_log (workspace_id, actor, action, target) values (inv.workspace_id, auth.uid(), 'invite.accepted', inv.email);
  return inv.workspace_id;
end $$;

-- profile row for every new auth user
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name) values (new.id, split_part(new.email, '@', 1)) on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- ───────────────────────────── RLS ─────────────────────────────
alter table public.profiles            enable row level security;
alter table public.workspaces          enable row level security;
alter table public.workspace_members   enable row level security;
alter table public.workspace_invites   enable row level security;
alter table public.workspace_settings  enable row level security;
alter table public.workspace_products  enable row level security;
alter table public.enrichments         enable row level security;
alter table public.live_picks          enable row level security;
alter table public.audit_log           enable row level security;

-- profiles: yourself + people you share a workspace with (team list)
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.shares_workspace(id));
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- workspaces: no INSERT policy on purpose — use create_workspace()
create policy ws_select on public.workspaces for select to authenticated using (public.is_member(id));
create policy ws_update on public.workspaces for update to authenticated
  using (public.is_member(id, 'admin')) with check (public.is_member(id, 'admin'));
create policy ws_delete on public.workspaces for delete to authenticated using (public.is_member(id, 'owner'));

-- members: admins manage non-owner rows; anyone may leave (except the owner)
create policy mem_select on public.workspace_members for select to authenticated using (public.is_member(workspace_id));
create policy mem_insert on public.workspace_members for insert to authenticated
  with check (public.is_member(workspace_id, 'admin') and role <> 'owner');
create policy mem_update on public.workspace_members for update to authenticated
  using (public.is_member(workspace_id, 'admin') and role <> 'owner')
  with check (public.is_member(workspace_id, 'admin') and role <> 'owner');
create policy mem_delete on public.workspace_members for delete to authenticated
  using ((public.is_member(workspace_id, 'admin') or user_id = auth.uid()) and role <> 'owner');

-- invites: admins only (accepting goes through accept_invite())
create policy inv_select on public.workspace_invites for select to authenticated using (public.is_member(workspace_id, 'admin'));
create policy inv_insert on public.workspace_invites for insert to authenticated
  with check (public.is_member(workspace_id, 'admin') and invited_by = auth.uid());
create policy inv_delete on public.workspace_invites for delete to authenticated using (public.is_member(workspace_id, 'admin'));

-- per-workspace state: viewers read, members write
create policy set_select on public.workspace_settings for select to authenticated using (public.is_member(workspace_id));
create policy set_update on public.workspace_settings for update to authenticated
  using (public.is_member(workspace_id, 'member')) with check (public.is_member(workspace_id, 'member'));

create policy wp_select on public.workspace_products for select to authenticated using (public.is_member(workspace_id));
create policy wp_insert on public.workspace_products for insert to authenticated with check (public.is_member(workspace_id, 'member'));
create policy wp_update on public.workspace_products for update to authenticated
  using (public.is_member(workspace_id, 'member')) with check (public.is_member(workspace_id, 'member'));
create policy wp_delete on public.workspace_products for delete to authenticated using (public.is_member(workspace_id, 'member'));

create policy enr_select on public.enrichments for select to authenticated using (public.is_member(workspace_id));
create policy enr_insert on public.enrichments for insert to authenticated with check (public.is_member(workspace_id, 'member'));
create policy enr_update on public.enrichments for update to authenticated
  using (public.is_member(workspace_id, 'member')) with check (public.is_member(workspace_id, 'member'));

create policy lp_select on public.live_picks for select to authenticated using (public.is_member(workspace_id));
create policy lp_insert on public.live_picks for insert to authenticated with check (public.is_member(workspace_id, 'member'));
create policy lp_delete on public.live_picks for delete to authenticated using (public.is_member(workspace_id, 'member'));

create policy audit_select on public.audit_log for select to authenticated using (public.is_member(workspace_id, 'admin'));
create policy audit_insert on public.audit_log for insert to authenticated
  with check (public.is_member(workspace_id, 'member') and actor = auth.uid());

-- ───────────────────────────── grants ─────────────────────────────
revoke all on all tables in schema public from anon;
revoke all on all functions in schema public from anon, public;
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function public.is_member(uuid, text), public.shares_workspace(uuid),
  public.create_workspace(text), public.accept_invite(text), public.role_rank(text) to authenticated;
-- The invite token is a credential: never expose it to PostgREST selects of other roles.
revoke update on public.workspace_invites from authenticated;
