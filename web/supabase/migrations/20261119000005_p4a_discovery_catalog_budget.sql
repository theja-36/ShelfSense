-- Phase 3 / S4 — discovery sync, summary-only catalog, minimal CJ-points budget.
-- Invariants:
--   * Same custody model as S2/S3: browsers READ (RLS, member+) and ENQUEUE through SECURITY DEFINER functions that re-check the role
--     from auth.uid(); workers have NO table grants and act only through fenced functions (running job + matching lease token + own node).
--   * Everything that decides COST (maxPages, pageSize, per-run cap) is validated/clamped in SQL; the client's values are never trusted.
--   * Budget: ONE atomic check-and-increment under a row lock (reserve), settle/refund/expire keep  used + reserved  exact;
--     the append-only ledger always sums to  used + reserved  per (workspace, pool, UTC day). Pool 'cj' only (the 'ai' pool is S6/S8).
--   * Catalog: per workspace, summary fields only (no raw JSON dump, no variants/inventory/description; those arrive in S5).
--     CJ text is untrusted: control characters stripped, lengths capped in SQL, image URLs must be https.
--   * A page of results is committed ATOMICALLY (rows + page item + job progress), so a crash/resume can neither lose nor double-count it.
-- Design: docs/05-phase3-byok-cj-plan.md §3.7, §3.8, §6, §8 ; docs/06-phase3-review-and-sessions.md §4 (S4)

-- ───────────────────────────── sync_jobs: new kind + client-safe progress columns ─────────────────────────────
alter table public.sync_jobs drop constraint sync_jobs_kind_check;
alter table public.sync_jobs add constraint sync_jobs_kind_check check (kind in ('validate','token_refresh','discovery'));
alter table public.sync_jobs
  add column title text check (title is null or char_length(title) <= 120),
  add column pages_planned smallint check (pages_planned is null or pages_planned between 0 and 1000),
  add column points_used int not null default 0 check (points_used >= 0);
grant select (title, pages_planned, points_used) on public.sync_jobs to authenticated;

-- ───────────────────────────── sync_job_items: one row per page of a discovery run ─────────────────────────────
create table public.sync_job_items (
  id bigserial primary key,
  job_id uuid not null references public.sync_jobs on delete cascade,
  workspace_id uuid not null,
  connection_id uuid not null,
  item_key text not null check (item_key ~ '^page:[0-9]{1,4}$'),
  status text not null default 'pending' check (status in ('pending','running','succeeded','failed','dead','retried')),
  attempts smallint not null default 0 check (attempts >= 0),
  last_error_code text check (last_error_code is null or last_error_code ~ '^[A-Za-z0-9_.-]{1,40}$'),
  last_error text check (last_error is null or char_length(last_error) <= 300),
  points_used int not null default 0 check (points_used >= 0),
  seen_count int not null default 0 check (seen_count >= 0),
  new_count int not null default 0 check (new_count >= 0),
  changed_count int not null default 0 check (changed_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (job_id, item_key),
  foreign key (connection_id, workspace_id) references public.connections (id, workspace_id) on delete cascade
);
create index sync_job_items_ws_idx on public.sync_job_items (workspace_id, status, updated_at desc);
create trigger sync_job_items_updated_at before update on public.sync_job_items for each row execute function public.set_updated_at();
alter table public.sync_job_items enable row level security;
revoke all on public.sync_job_items from anon, authenticated, public;
grant select on public.sync_job_items to authenticated;
create policy sync_job_items_read on public.sync_job_items for select to authenticated using (public.is_member(workspace_id));
revoke all on sequence public.sync_job_items_id_seq from anon, authenticated, public;

-- ───────────────────────────── catalog_products: summary rows from listV2 ─────────────────────────────
create table public.catalog_products (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  connection_id uuid not null,
  cj_pid text not null check (cj_pid ~ '^[A-Za-z0-9_-]{1,64}$'),
  sku text check (sku is null or char_length(sku) <= 64),
  spu text check (spu is null or char_length(spu) <= 64),
  title text not null check (char_length(title) between 1 and 300),
  category_id text check (category_id is null or char_length(category_id) <= 64),
  category_path text check (category_path is null or char_length(category_path) <= 300),
  main_image text check (main_image is null or (char_length(main_image) <= 500 and main_image ~ '^https://[^[:space:]]+$')),
  sell_price_min numeric(10,2) check (sell_price_min is null or sell_price_min >= 0),
  sell_price_max numeric(10,2) check (sell_price_max is null or sell_price_max >= 0),
  now_price numeric(10,2) check (now_price is null or now_price >= 0),
  discount_rate numeric(5,2) check (discount_rate is null or discount_rate between 0 and 100),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  supplier_name text check (supplier_name is null or char_length(supplier_name) <= 120),
  listed_count int check (listed_count is null or listed_count >= 0),
  delivery_cycle text check (delivery_cycle is null or char_length(delivery_cycle) <= 20),
  delivery_min smallint check (delivery_min is null or delivery_min between 0 and 999),
  delivery_max smallint check (delivery_max is null or delivery_max between 0 and 999),
  is_video boolean,
  cj_status text check (cj_status is null or char_length(cj_status) <= 8),
  availability text not null default 'active' check (availability in ('active','offline','unavailable','archived')),
  detail_level text not null default 'summary' check (detail_level in ('summary','full')),
  list_synced_at timestamptz not null default now(),
  raw_hash text not null check (raw_hash ~ '^[0-9a-f]{64}$'),
  first_seen_job uuid,
  last_seen_job uuid,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, cj_pid),
  foreign key (connection_id, workspace_id) references public.connections (id, workspace_id) on delete cascade
);
create index catalog_products_recent_idx on public.catalog_products (workspace_id, list_synced_at desc);
create trigger catalog_products_updated_at before update on public.catalog_products for each row execute function public.set_updated_at();
alter table public.catalog_products enable row level security;
revoke all on public.catalog_products from anon, authenticated, public;
grant select on public.catalog_products to authenticated;
create policy catalog_products_read on public.catalog_products for select to authenticated using (public.is_member(workspace_id));

-- ───────────────────────────── budget tables (pool 'cj') ─────────────────────────────
create table public.budget_usage (
  workspace_id uuid not null references public.workspaces on delete cascade,
  pool text not null check (pool in ('cj')),
  period_key text not null check (period_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),     -- UTC day: CJ resets points at 00:00 UTC
  used int not null default 0 check (used >= 0),
  reserved int not null default 0 check (reserved >= 0),
  limit_snapshot int not null check (limit_snapshot >= 0),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, pool, period_key)
);
create table public.budget_reservations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces on delete cascade,
  pool text not null check (pool in ('cj')),
  period_key text not null,
  amount int not null check (amount > 0),
  status text not null default 'held' check (status in ('held','settled','released','expired')),
  settled_amount int check (settled_amount is null or settled_amount >= 0),
  job_id uuid references public.sync_jobs on delete set null,
  ref text check (ref is null or char_length(ref) <= 60),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  foreign key (workspace_id, pool, period_key) references public.budget_usage (workspace_id, pool, period_key) on delete cascade
);
create index budget_reservations_open_idx on public.budget_reservations (expires_at) where status = 'held';
create table public.budget_ledger (
  id bigserial primary key,
  workspace_id uuid not null references public.workspaces on delete cascade,
  pool text not null check (pool in ('cj')),
  period_key text not null,
  kind text not null check (kind in ('reserve','settle','refund','expire')),
  delta int not null,                                   -- change to (used + reserved): reserve +n, settle actual-n (≤ 0), refund -n, expire 0
  reservation_id uuid,
  job_id uuid,
  meta jsonb not null default '{}'::jsonb check (pg_column_size(meta) < 512),
  created_at timestamptz not null default now()
);
create index budget_ledger_ws_idx on public.budget_ledger (workspace_id, pool, period_key, id);
-- Append-only. The one exception: an FK cascade (workspace deletion) runs the trigger at depth > 1.
create or replace function public.budget_ledger_immutable() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old; end if;
  raise exception 'budget_ledger is append-only' using errcode = '42501';
end $$;
create trigger budget_ledger_no_update before update on public.budget_ledger for each row execute function public.budget_ledger_immutable();
create trigger budget_ledger_no_delete before delete on public.budget_ledger for each row execute function public.budget_ledger_immutable();

alter table public.budget_usage enable row level security;
alter table public.budget_reservations enable row level security;
alter table public.budget_ledger enable row level security;
revoke all on public.budget_usage, public.budget_reservations, public.budget_ledger from anon, authenticated, public;
revoke all on sequence public.budget_ledger_id_seq from anon, authenticated, public;
grant select on public.budget_usage, public.budget_ledger to authenticated;           -- reservations stay private
create policy budget_usage_read  on public.budget_usage  for select to authenticated using (public.is_member(workspace_id));
create policy budget_ledger_read on public.budget_ledger for select to authenticated using (public.is_member(workspace_id));

-- ───────────────────────────── internal helpers ─────────────────────────────
create or replace function public._budget_period_key() returns text
language sql stable set search_path = pg_catalog as $$ select to_char(now() at time zone 'utc', 'YYYY-MM-DD') $$;

create or replace function public._budget_resets_at() returns timestamptz
language sql stable set search_path = pg_catalog as $$ select (date_trunc('day', now() at time zone 'utc') + interval '1 day') at time zone 'utc' $$;

-- Our share of the user's CJ points for one UTC day: total (default 50,000 until CJ tells us) × governor percentage.
create or replace function public._budget_limit(p_total int, p_pct smallint) returns int
language sql immutable set search_path = pg_catalog as $$ select floor(coalesce(p_total, 50000)::numeric * coalesce(p_pct, 60) / 100)::int $$;

-- Strict, normalising validation of discovery parameters. The result is the ONLY thing stored; cost-defining values are clamped here.
create or replace function public._discovery_params(p jsonb) returns jsonb
language plpgsql immutable set search_path = pg_catalog, public as $$
declare out jsonb := '{}'::jsonb; v text; mn numeric; mx numeric; n numeric;
begin
  if p is null or jsonb_typeof(p) <> 'object' or pg_column_size(p) > 2048 then raise exception 'invalid params' using errcode = '22023'; end if;
  if p ? 'keyWord' and jsonb_typeof(p -> 'keyWord') <> 'null' then
    if jsonb_typeof(p -> 'keyWord') <> 'string' then raise exception 'invalid params' using errcode = '22023'; end if;
    v := btrim(regexp_replace(p ->> 'keyWord', '[[:cntrl:]]', ' ', 'g'));
    if char_length(v) > 80 then raise exception 'invalid params' using errcode = '22023'; end if;
    if v <> '' then out := out || jsonb_build_object('keyWord', v); end if;
  end if;
  if p ? 'categoryId' and jsonb_typeof(p -> 'categoryId') <> 'null' then
    if jsonb_typeof(p -> 'categoryId') <> 'string' or (p ->> 'categoryId') !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'invalid params' using errcode = '22023'; end if;
    out := out || jsonb_build_object('categoryId', p ->> 'categoryId');
  end if;
  if p ? 'countryCode' and jsonb_typeof(p -> 'countryCode') <> 'null' then
    if jsonb_typeof(p -> 'countryCode') <> 'string' or (p ->> 'countryCode') !~ '^[A-Za-z]{2}$' then raise exception 'invalid params' using errcode = '22023'; end if;
    out := out || jsonb_build_object('countryCode', upper(p ->> 'countryCode'));
  end if;
  if p ? 'minPrice' and jsonb_typeof(p -> 'minPrice') <> 'null' then
    if jsonb_typeof(p -> 'minPrice') <> 'number' then raise exception 'invalid params' using errcode = '22023'; end if;
    mn := (p ->> 'minPrice')::numeric;
    if mn < 0 or mn > 1000000 then raise exception 'invalid params' using errcode = '22023'; end if;
    out := out || jsonb_build_object('minPrice', mn);
  end if;
  if p ? 'maxPrice' and jsonb_typeof(p -> 'maxPrice') <> 'null' then
    if jsonb_typeof(p -> 'maxPrice') <> 'number' then raise exception 'invalid params' using errcode = '22023'; end if;
    mx := (p ->> 'maxPrice')::numeric;
    if mx < 0 or mx > 1000000 or (mn is not null and mx < mn) then raise exception 'invalid params' using errcode = '22023'; end if;
    out := out || jsonb_build_object('maxPrice', mx);
  end if;
  n := 0;
  if p ? 'orderBy' and jsonb_typeof(p -> 'orderBy') <> 'null' then
    if jsonb_typeof(p -> 'orderBy') <> 'number' then raise exception 'invalid params' using errcode = '22023'; end if;
    n := (p ->> 'orderBy')::numeric;
    if n <> trunc(n) or n < 0 or n > 4 then raise exception 'invalid params' using errcode = '22023'; end if;
  end if;
  out := out || jsonb_build_object('orderBy', n::int);
  n := 2;
  if p ? 'maxPages' and jsonb_typeof(p -> 'maxPages') <> 'null' then
    if jsonb_typeof(p -> 'maxPages') <> 'number' then raise exception 'invalid params' using errcode = '22023'; end if;
    n := (p ->> 'maxPages')::numeric;
    if n <> trunc(n) or n < 1 or n > 5 then raise exception 'invalid params' using errcode = '22023'; end if;      -- cost: 50 points per page
  end if;
  out := out || jsonb_build_object('maxPages', n::int);
  n := 100;
  if p ? 'pageSize' and jsonb_typeof(p -> 'pageSize') <> 'null' then
    if jsonb_typeof(p -> 'pageSize') <> 'number' then raise exception 'invalid params' using errcode = '22023'; end if;
    n := (p ->> 'pageSize')::numeric;
    if n not in (20, 50, 100) then raise exception 'invalid params' using errcode = '22023'; end if;
  end if;
  out := out || jsonb_build_object('pageSize', n::int);
  return out;
end $$;

-- Remaining budget for today, computed without taking locks (pre-checks only; the reservation is the authority).
create or replace function public._budget_remaining(p_workspace uuid, p_total int, p_pct smallint) returns int
language sql stable security definer set search_path = public, pg_temp as $$
  select greatest(coalesce((select limit_snapshot - used - reserved from public.budget_usage
                             where workspace_id = p_workspace and pool = 'cj' and period_key = public._budget_period_key()),
                           public._budget_limit(p_total, p_pct)), 0)
$$;

revoke all on function public._budget_period_key()                  from public, anon, authenticated;
revoke all on function public._budget_resets_at()                   from public, anon, authenticated;
revoke all on function public._budget_limit(int, smallint)          from public, anon, authenticated;
revoke all on function public._discovery_params(jsonb)              from public, anon, authenticated;
revoke all on function public._budget_remaining(uuid, int, smallint) from public, anon, authenticated;

-- ───────────────────────────── client-callable (authenticated; role re-checked from auth.uid()) ─────────────────────────────
-- Starts (or returns the already queued/running) discovery run. Needs role member+. The same 42501 answers "missing" and "forbidden".
create or replace function public.enqueue_discovery(p_connection uuid, p_params jsonb, p_idempotency_key text default null)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.connections; prm jsonb; existing uuid; jid uuid; ttl text;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into c from public.connections where id = p_connection for update;                  -- serialises concurrent enqueues
  if not found or not public.is_member(c.workspace_id, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if c.provider <> 'cj' or c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;
  prm := public._discovery_params(p_params);
  if p_idempotency_key is not null and char_length(p_idempotency_key) > 120 then raise exception 'invalid params' using errcode = '22023'; end if;

  select id into existing from public.sync_jobs where connection_id = c.id and kind = 'discovery' and status in ('queued','running') order by created_at limit 1;
  if existing is not null then return existing; end if;                                          -- a double click is one run

  if public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct) < 50 then
    raise exception 'budget_exceeded' using errcode = '53400';
  end if;

  ttl := left(case when prm ? 'keyWord' then 'Search: ' || (prm ->> 'keyWord') else 'Browse CJ listings' end, 120);
  begin
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by, idempotency_key)
    values (c.workspace_id, c.id, 'discovery', 'user', 100, prm, ttl, (prm ->> 'maxPages')::int, auth.uid(), p_idempotency_key)
    returning id into jid;
  exception when unique_violation then
    select id into jid from public.sync_jobs
     where connection_id = c.id and kind = 'discovery' and (idempotency_key = p_idempotency_key or status in ('queued','running')) order by created_at desc limit 1;
    if jid is null then raise; end if;
    return jid;
  end;
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Discovery requested',
                             jsonb_build_object('kind', 'discovery', 'count', (prm ->> 'maxPages')::int), null);
  return jid;
end $$;

-- Cancels a discovery run: queued -> cancelled now; running -> flagged (the worker stops at the next page; late writes are refused).
create or replace function public.cancel_sync_job(p_job uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into j from public.sync_jobs where id = p_job for update;
  if not found or j.kind <> 'discovery' or not public.is_member(j.workspace_id, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if j.status = 'queued' then
    update public.sync_jobs set status = 'cancelled', finished_at = now() where id = j.id;
  elsif j.status = 'running' then
    update public.sync_jobs set cancel_requested = true where id = j.id;
  else
    return j.status;
  end if;
  perform public._emit_event(j.workspace_id, j.connection_id, auth.uid(), 'sync_cancel_requested', 'info', 'workspace', 'Discovery cancelled',
                             jsonb_build_object('kind', 'discovery'), null);
  return case when j.status = 'queued' then 'cancelled' else 'cancelling' end;
end $$;

-- Re-queues exactly the pages that failed or died in a run as a NEW run (fresh attempts). The old items leave the "failed" list.
create or replace function public.request_retry_failed(p_job uuid)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; c public.connections; pages int[]; jid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into j from public.sync_jobs where id = p_job;
  if not found or j.kind <> 'discovery' or not public.is_member(j.workspace_id, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into c from public.connections where id = j.connection_id for update;
  if c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = 'discovery' and status in ('queued','running')) then
    raise exception 'sync_busy' using errcode = '55000';
  end if;
  select array_agg(substring(item_key from 6)::int order by substring(item_key from 6)::int) into pages
    from public.sync_job_items where job_id = j.id and status in ('failed','dead');
  if pages is null then raise exception 'nothing_to_retry' using errcode = '55000'; end if;
  if public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct) < 50 then
    raise exception 'budget_exceeded' using errcode = '53400';
  end if;
  insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by)
  values (c.workspace_id, c.id, 'discovery', 'user', 100, j.params || jsonb_build_object('pages', to_jsonb(pages)),
          left('Retry: ' || coalesce(j.title, 'discovery'), 120), cardinality(pages), auth.uid())
  returning id into jid;
  update public.sync_job_items set status = 'retried' where job_id = j.id and status in ('failed','dead');
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Retry of failed pages requested',
                             jsonb_build_object('kind', 'discovery', 'count', cardinality(pages)), null);
  return jid;
end $$;

-- Today's budget for the workspace (members can see it; nothing here is sensitive).
create or replace function public.budget_status(p_workspace uuid)
returns table (period_key text, used int, reserved int, "limit" int, remaining int, resets_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare u public.budget_usage; c public.connections; pk text := public._budget_period_key(); lim int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace) then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into u from public.budget_usage where workspace_id = p_workspace and pool = 'cj' and budget_usage.period_key = pk;
  if found then lim := u.limit_snapshot;
  else
    select * into c from public.connections where workspace_id = p_workspace and provider = 'cj' and status <> 'disconnected' limit 1;
    lim := case when c.id is null then 0 else public._budget_limit(c.points_total, c.max_daily_points_pct) end;
  end if;
  period_key := pk; used := coalesce(u.used, 0); reserved := coalesce(u.reserved, 0); "limit" := lim;
  remaining := greatest(lim - coalesce(u.used, 0) - coalesce(u.reserved, 0), 0); resets_at := public._budget_resets_at();
  return next;
end $$;

-- ───────────────────────────── worker-callable: budget ─────────────────────────────
-- reserve: the check and the increment are one conditional UPDATE under the usage row's lock, so concurrent reservers can never
-- jointly exceed the limit. Denied -> reservation_id is null (and a budget_blocked event is written).
create or replace function public.reserve_budget(p_job uuid, p_token uuid, p_amount int, p_ref text default null)
returns table (reservation_id uuid, remaining int, resets_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); c public.connections; pk text := public._budget_period_key(); lim int; u public.budget_usage; rid uuid;
begin
  if p_amount is null or p_amount not between 1 and 1000 then raise exception 'invalid amount' using errcode = '22023'; end if;
  select * into c from public.connections where id = j.connection_id;
  if c.id is null or c.status in ('pending','disconnecting','disconnected') then raise exception 'connection_unavailable' using errcode = 'LEASE'; end if;
  lim := public._budget_limit(c.points_total, c.max_daily_points_pct);
  insert into public.budget_usage (workspace_id, pool, period_key, limit_snapshot) values (j.workspace_id, 'cj', pk, lim)
    on conflict (workspace_id, pool, period_key) do update set limit_snapshot = excluded.limit_snapshot, updated_at = now();   -- takes the row lock
  update public.budget_usage set reserved = reserved + p_amount, updated_at = now()
   where workspace_id = j.workspace_id and pool = 'cj' and period_key = pk and used + reserved + p_amount <= limit_snapshot
  returning * into u;
  if not found then
    select * into u from public.budget_usage where workspace_id = j.workspace_id and pool = 'cj' and period_key = pk;
    perform public._job_event(j, 'budget_blocked', 'warn', 'workspace', 'Daily CJ points limit reached',
                              jsonb_build_object('reason', 'daily_limit', 'points', greatest(u.limit_snapshot - u.used - u.reserved, 0)));
    reservation_id := null; remaining := greatest(u.limit_snapshot - u.used - u.reserved, 0); resets_at := public._budget_resets_at();
    return next; return;
  end if;
  insert into public.budget_reservations (workspace_id, pool, period_key, amount, job_id, ref, expires_at)
  values (j.workspace_id, 'cj', pk, p_amount, j.id, left(p_ref, 60), now() + interval '15 minutes') returning id into rid;
  insert into public.budget_ledger (workspace_id, pool, period_key, kind, delta, reservation_id, job_id) values (j.workspace_id, 'cj', pk, 'reserve', p_amount, rid, j.id);
  reservation_id := rid; remaining := greatest(u.limit_snapshot - u.used - u.reserved, 0); resets_at := public._budget_resets_at();
  return next;
end $$;

-- settle: record what was really spent (never more than reserved; an overage is logged, not charged beyond the hold).
-- Fenced by the lease but allowed after cancellation: points that were really spent must still be recorded.
create or replace function public.settle_budget(p_job uuid, p_token uuid, p_reservation uuid, p_actual int)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; r public.budget_reservations; act int;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then return false; end if;
  select * into r from public.budget_reservations where id = p_reservation and job_id = j.id and status = 'held' for update;
  if not found then return false; end if;
  act := least(greatest(coalesce(p_actual, 0), 0), r.amount);
  update public.budget_usage set reserved = reserved - r.amount, used = used + act, updated_at = now()
   where workspace_id = r.workspace_id and pool = r.pool and period_key = r.period_key;
  update public.budget_reservations set status = 'settled', settled_amount = act, closed_at = now() where id = r.id;
  insert into public.budget_ledger (workspace_id, pool, period_key, kind, delta, reservation_id, job_id, meta)
  values (r.workspace_id, r.pool, r.period_key, 'settle', act - r.amount, r.id, j.id,
          case when coalesce(p_actual, 0) > r.amount then jsonb_build_object('overage', least(p_actual - r.amount, 1000000)) else '{}'::jsonb end);
  return true;
end $$;

-- release: nothing was spent (the call was rejected before being charged): give the hold back.
create or replace function public.release_reservation(p_job uuid, p_token uuid, p_reservation uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; r public.budget_reservations;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then return false; end if;
  select * into r from public.budget_reservations where id = p_reservation and job_id = j.id and status = 'held' for update;
  if not found then return false; end if;
  update public.budget_usage set reserved = reserved - r.amount, updated_at = now()
   where workspace_id = r.workspace_id and pool = r.pool and period_key = r.period_key;
  update public.budget_reservations set status = 'released', settled_amount = 0, closed_at = now() where id = r.id;
  insert into public.budget_ledger (workspace_id, pool, period_key, kind, delta, reservation_id, job_id) values (r.workspace_id, r.pool, r.period_key, 'refund', -r.amount, r.id, j.id);
  return true;
end $$;

-- A holder that vanished (crash) may or may not have made the call. Be conservative: an expired hold counts as SPENT, so a crash can
-- never lead to spending more than the limit. (Total used + reserved is unchanged, so the ledger delta is 0.)
create or replace function public.expire_budget_reservations()
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.budget_reservations; n int := 0;
begin
  perform public._caller_node();
  for r in select * from public.budget_reservations where status = 'held' and expires_at < now() order by expires_at for update skip locked limit 200 loop
    update public.budget_usage set reserved = reserved - r.amount, used = used + r.amount, updated_at = now()
     where workspace_id = r.workspace_id and pool = r.pool and period_key = r.period_key;
    update public.budget_reservations set status = 'expired', settled_amount = r.amount, closed_at = now() where id = r.id;
    insert into public.budget_ledger (workspace_id, pool, period_key, kind, delta, reservation_id, job_id) values (r.workspace_id, r.pool, r.period_key, 'expire', 0, r.id, r.job_id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ───────────────────────────── worker-callable: discovery ─────────────────────────────
-- Start (or resume) a run: reports the connection state and which pages are already settled (succeeded or dead).
create or replace function public.discovery_begin(p_job uuid, p_token uuid)
returns table (conn_status text, done_pages int[], points_used int)
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if j.kind <> 'discovery' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  select status into conn_status from public.connections where id = j.connection_id;
  select coalesce(array_agg(substring(item_key from 6)::int order by substring(item_key from 6)::int), '{}') into done_pages
    from public.sync_job_items where job_id = j.id and status in ('succeeded','dead');
  points_used := j.points_used;
  perform public._job_event(j, 'sync_started', 'info', 'workspace', 'Discovery started', jsonb_build_object('kind', 'discovery', 'attempt', j.attempts));
  return next;
end $$;

-- Atomically: upsert one page of summary rows, mark the page item succeeded, add the points, update progress.
create or replace function public.discovery_commit_page(p_job uuid, p_token uuid, p_page int, p_pages_planned int, p_points int, p_rows jsonb)
returns table (inserted int, updated int, unchanged int, rejected int)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  j public.sync_jobs := public._job_for_state(p_job, p_token);
  e jsonb; pid text; ttl text; sku text; spu text; cat text; catpath text; img text; pmin numeric; pmax numeric; npr numeric; disc numeric; sup text;
  lc int; dc text; dm text[]; dmin smallint; dmax smallint; vid boolean; st text; h text; was_insert boolean;
begin
  if j.kind <> 'discovery' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  if p_page is null or p_page not between 1 and 1000 then raise exception 'invalid page' using errcode = '22023'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 100 then raise exception 'invalid rows' using errcode = '22023'; end if;
  if not exists (select 1 from public.connections where id = j.connection_id and status = 'active') then raise exception 'connection_unavailable' using errcode = 'LEASE'; end if;
  inserted := 0; updated := 0; unchanged := 0; rejected := 0;

  for e in select value from jsonb_array_elements(p_rows) loop
    begin
      if jsonb_typeof(e) <> 'object' then rejected := rejected + 1; continue; end if;
      pid := e ->> 'pid';
      ttl := left(btrim(regexp_replace(coalesce(e ->> 'title', ''), '[[:cntrl:]]', ' ', 'g')), 300);
      if pid is null or pid !~ '^[A-Za-z0-9_-]{1,64}$' or ttl = '' then rejected := rejected + 1; continue; end if;
      sku := left(btrim(regexp_replace(coalesce(e ->> 'sku', ''), '[[:cntrl:]]', ' ', 'g')), 64);
      spu := left(btrim(regexp_replace(coalesce(e ->> 'spu', ''), '[[:cntrl:]]', ' ', 'g')), 64);
      cat := left(btrim(regexp_replace(coalesce(e ->> 'categoryId', ''), '[[:cntrl:]]', ' ', 'g')), 64);
      catpath := left(btrim(regexp_replace(coalesce(e ->> 'categoryPath', ''), '[[:cntrl:]]', ' ', 'g')), 300);
      sup := left(btrim(regexp_replace(coalesce(e ->> 'supplier', ''), '[[:cntrl:]]', ' ', 'g')), 120);
      img := case when char_length(coalesce(e ->> 'image', '')) <= 500 and (e ->> 'image') ~ '^https://[^[:space:]]+$' then e ->> 'image' end;
      pmin := nullif(btrim(coalesce(e ->> 'sellPriceMin', '')), '')::numeric;
      pmax := nullif(btrim(coalesce(e ->> 'sellPriceMax', '')), '')::numeric;
      npr  := nullif(btrim(coalesce(e ->> 'nowPrice', '')), '')::numeric;
      disc := nullif(btrim(coalesce(e ->> 'discountRate', '')), '')::numeric;
      lc   := nullif(btrim(coalesce(e ->> 'listedCount', '')), '')::numeric::int;
      vid  := case when jsonb_typeof(e -> 'isVideo') = 'boolean' then (e ->> 'isVideo')::boolean end;
      st   := left(nullif(btrim(coalesce(e ->> 'cjStatus', '')), ''), 8);
      dc   := left(nullif(btrim(coalesce(e ->> 'deliveryCycle', '')), ''), 20);
      dm   := regexp_match(coalesce(dc, ''), '^\s*(\d{1,3})\s*(?:-\s*(\d{1,3}))?\s*$');
      dmin := case when dm is null then null else dm[1]::smallint end;
      dmax := case when dm is null then null else coalesce(dm[2], dm[1])::smallint end;
      -- identity of the CONTENT (not of the job or the time): unchanged rows are not rewritten
      h := encode(sha256(convert_to(concat_ws(E'\x1f', ttl, sku, spu, cat, catpath, sup, coalesce(img, ''), coalesce(pmin::text, ''), coalesce(pmax::text, ''),
                                              coalesce(npr::text, ''), coalesce(disc::text, ''), coalesce(lc::text, ''), coalesce(dc, ''), coalesce(vid::text, ''), coalesce(st, '')), 'utf8')), 'hex');
      was_insert := null;
      insert into public.catalog_products as cp (workspace_id, connection_id, cj_pid, sku, spu, title, category_id, category_path, main_image, sell_price_min, sell_price_max,
                                                 now_price, discount_rate, supplier_name, listed_count, delivery_cycle, delivery_min, delivery_max, is_video, cj_status,
                                                 raw_hash, first_seen_job, last_seen_job)
      values (j.workspace_id, j.connection_id, pid, nullif(sku, ''), nullif(spu, ''), ttl, nullif(cat, ''), nullif(catpath, ''), img, pmin, pmax, npr, disc, nullif(sup, ''), lc,
              dc, dmin, dmax, vid, st, h, j.id, j.id)
      on conflict (workspace_id, cj_pid) do update
        set connection_id = excluded.connection_id, sku = excluded.sku, spu = excluded.spu, title = excluded.title, category_id = excluded.category_id,
            category_path = excluded.category_path, main_image = excluded.main_image, sell_price_min = excluded.sell_price_min, sell_price_max = excluded.sell_price_max,
            now_price = excluded.now_price, discount_rate = excluded.discount_rate, supplier_name = excluded.supplier_name, listed_count = excluded.listed_count,
            delivery_cycle = excluded.delivery_cycle, delivery_min = excluded.delivery_min, delivery_max = excluded.delivery_max, is_video = excluded.is_video,
            cj_status = excluded.cj_status, raw_hash = excluded.raw_hash, last_seen_job = excluded.last_seen_job, list_synced_at = now(),
            availability = 'active', archived_at = null
        where cp.raw_hash is distinct from excluded.raw_hash
      returning (xmax = 0) into was_insert;
      if not found then
        update public.catalog_products set list_synced_at = now(), last_seen_job = j.id, connection_id = j.connection_id
         where workspace_id = j.workspace_id and cj_pid = pid;
        unchanged := unchanged + 1;
      elsif was_insert then inserted := inserted + 1;
      else updated := updated + 1;
      end if;
    exception when others then
      rejected := rejected + 1;                                                    -- one bad row (bad number, constraint) never sinks the page
    end;
  end loop;

  insert into public.sync_job_items (job_id, workspace_id, connection_id, item_key, status, attempts, points_used, seen_count, new_count, changed_count)
  values (j.id, j.workspace_id, j.connection_id, 'page:' || p_page, 'succeeded', 1, least(greatest(coalesce(p_points, 0), 0), 1000), inserted + updated + unchanged, inserted, updated)
  on conflict (job_id, item_key) do update
    set status = 'succeeded', attempts = sync_job_items.attempts + 1, points_used = sync_job_items.points_used + excluded.points_used,
        seen_count = excluded.seen_count, new_count = excluded.new_count, changed_count = excluded.changed_count, last_error_code = null, last_error = null;
  update public.sync_jobs
     set points_used = points_used + least(greatest(coalesce(p_points, 0), 0), 1000),
         pages_planned = coalesce(least(greatest(p_pages_planned, 0), 1000), pages_planned)
   where id = j.id;
  return next;
end $$;

-- A page that could not be understood: attempt counted; after 3 attempts the page is dead (shown under "Failed items").
create or replace function public.discovery_fail_page(p_job uuid, p_token uuid, p_page int, p_code text, p_message text, p_points int)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); code text; msg text; att smallint; st text; pts int := least(greatest(coalesce(p_points, 0), 0), 1000);
begin
  if j.kind <> 'discovery' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  if p_page is null or p_page not between 1 and 1000 then raise exception 'invalid page' using errcode = '22023'; end if;
  code := case when p_code ~ '^[A-Za-z0-9_.-]{1,40}$' then p_code else 'error' end;
  msg := left(public.redact_text(p_message), 300);
  insert into public.sync_job_items (job_id, workspace_id, connection_id, item_key, status, attempts, last_error_code, last_error, points_used)
  values (j.id, j.workspace_id, j.connection_id, 'page:' || p_page, 'failed', 1, code, msg, pts)
  on conflict (job_id, item_key) do update
    set attempts = sync_job_items.attempts + 1, last_error_code = excluded.last_error_code, last_error = excluded.last_error,
        points_used = sync_job_items.points_used + excluded.points_used
  returning attempts into att;
  st := case when att >= 3 then 'dead' else 'failed' end;
  update public.sync_job_items set status = st where job_id = j.id and item_key = 'page:' || p_page;
  update public.sync_jobs set points_used = points_used + pts where id = j.id;
  if st = 'dead' then
    perform public._job_event(j, 'item_dead', 'warn', 'workspace', 'A page could not be read after 3 attempts', jsonb_build_object('code', code, 'attempt', att));
  end if;
  return st;
end $$;

-- complete_job (S2a) learns the new outcome: a discovery run with failed/dead pages ends 'partially_failed', not 'succeeded'.
create or replace function public.complete_job(p_job uuid, p_token uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; final text;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then return false; end if;
  final := case when j.cancel_requested then 'cancelled'
                when j.kind = 'discovery' and exists (select 1 from public.sync_job_items i where i.job_id = j.id and i.status in ('failed','dead')) then 'partially_failed'
                else 'succeeded' end;
  update public.sync_jobs
     set status = final, finished_at = now(), locked_by = null, locked_node = null, lease_token = null, locked_at = null,
         heartbeat_at = null, lease_expires_at = null, error_code = null, error_message = null
   where id = j.id;
  perform public._job_event(j, case final when 'succeeded' then 'job_succeeded' when 'partially_failed' then 'job_partial' else 'job_cancelled' end, 'info',
                            case when j.kind = 'discovery' then 'workspace' else 'admin' end,
                            case final when 'succeeded' then 'Job completed' when 'partially_failed' then 'Job completed with failed pages' else 'Job superseded' end,
                            jsonb_build_object('kind', j.kind, 'attempt', j.attempts));
  return true;
end $$;

-- ───────────────────────────── grants (explicit; default is none) ─────────────────────────────
revoke all on function public.enqueue_discovery(uuid, jsonb, text)           from public, anon;
revoke all on function public.cancel_sync_job(uuid)                          from public, anon;
revoke all on function public.request_retry_failed(uuid)                     from public, anon;
revoke all on function public.budget_status(uuid)                            from public, anon;
grant execute on function public.enqueue_discovery(uuid, jsonb, text)        to authenticated;
grant execute on function public.cancel_sync_job(uuid)                       to authenticated;
grant execute on function public.request_retry_failed(uuid)                  to authenticated;
grant execute on function public.budget_status(uuid)                         to authenticated;

revoke all on function public.reserve_budget(uuid, uuid, int, text)          from public, anon, authenticated;
revoke all on function public.settle_budget(uuid, uuid, uuid, int)           from public, anon, authenticated;
revoke all on function public.release_reservation(uuid, uuid, uuid)          from public, anon, authenticated;
revoke all on function public.expire_budget_reservations()                   from public, anon, authenticated;
revoke all on function public.discovery_begin(uuid, uuid)                    from public, anon, authenticated;
revoke all on function public.discovery_commit_page(uuid, uuid, int, int, int, jsonb) from public, anon, authenticated;
revoke all on function public.discovery_fail_page(uuid, uuid, int, text, text, int)   from public, anon, authenticated;
grant execute on function public.reserve_budget(uuid, uuid, int, text)       to cj_worker;
grant execute on function public.settle_budget(uuid, uuid, uuid, int)        to cj_worker;
grant execute on function public.release_reservation(uuid, uuid, uuid)       to cj_worker;
grant execute on function public.expire_budget_reservations()                to cj_worker;
grant execute on function public.discovery_begin(uuid, uuid)                 to cj_worker;
grant execute on function public.discovery_commit_page(uuid, uuid, int, int, int, jsonb) to cj_worker;
grant execute on function public.discovery_fail_page(uuid, uuid, int, text, text, int)   to cj_worker;
-- complete_job keeps its S2a ACL (CREATE OR REPLACE preserves it); re-asserted for clarity:
revoke all on function public.complete_job(uuid, uuid) from public, anon, authenticated;
grant execute on function public.complete_job(uuid, uuid) to cj_worker;
