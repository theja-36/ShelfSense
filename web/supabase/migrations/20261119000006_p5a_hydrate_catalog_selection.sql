-- Phase 3 / S5a — hydrate (product detail + variants + inventory), catalog selection. Mock CJ only.
-- Same custody model as S2–S4: browsers READ (RLS, member+) and START work through SECURITY DEFINER functions that re-check the role
-- from auth.uid(); workers have NO table grants and act only through fenced functions (running job + matching lease token + own node).
-- Invariants:
--   * A hydrate run names at most 25 products, every one of which must already be in THIS workspace's catalog (no arbitrary ids).
--     Cost = 10 points per product, reserved/settled one product at a time through the S4 budget (pool 'cj').
--   * A worker can only commit/fail products that are named in its own job's params.
--   * One product is committed ATOMICALLY (product detail + variants + inventory + item + progress in one transaction), so a crash/resume
--     can neither lose nor double-count it. Unchanged detail (same content hash) is not rewritten.
--   * CJ text is untrusted: control characters stripped, HTML reduced to plain text, lengths and counts capped IN SQL, image URLs https-only.
--     The description is stored as PLAIN TEXT and must never be rendered as HTML.
--   * Selections are a per-workspace shortlist, written only through functions (member+).
-- Design: docs/05-phase3-byok-cj-plan.md §3.8, §6 ; docs/06-phase3-review-and-sessions.md §9.17

-- ───────────────────────────── job kind + item keys ─────────────────────────────
alter table public.sync_jobs drop constraint sync_jobs_kind_check;
alter table public.sync_jobs add constraint sync_jobs_kind_check check (kind in ('validate','token_refresh','discovery','hydrate'));
alter table public.sync_job_items drop constraint sync_job_items_item_key_check;
alter table public.sync_job_items add constraint sync_job_items_item_key_check check (item_key ~ '^(page:[0-9]{1,4}|pid:[A-Za-z0-9_-]{1,64})$');

-- ───────────────────────────── catalog_products: detail columns ─────────────────────────────
alter table public.catalog_products
  add column description_text text check (description_text is null or char_length(description_text) <= 4000),
  add column weight_g numeric(12,2) check (weight_g is null or weight_g >= 0),
  add column package_weight_g numeric(12,2) check (package_weight_g is null or package_weight_g >= 0),
  add column image_urls text[] check (image_urls is null or cardinality(image_urls) <= 20),
  add column hydrated_at timestamptz,
  add column detail_hash text check (detail_hash is null or detail_hash ~ '^[0-9a-f]{64}$'),
  add column hydrated_job uuid;
create index catalog_products_price_idx on public.catalog_products (workspace_id, sell_price_min);

-- ───────────────────────────── variants + inventory ─────────────────────────────
create table public.catalog_variants (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  cj_pid text not null,
  cj_vid text not null check (cj_vid ~ '^[A-Za-z0-9_-]{1,64}$'),
  sku text check (sku is null or char_length(sku) <= 64),
  variant_key text check (variant_key is null or char_length(variant_key) <= 200),
  sell_price numeric(10,2) check (sell_price is null or sell_price >= 0),
  weight_g numeric(12,2) check (weight_g is null or weight_g >= 0),
  length_mm numeric(10,2) check (length_mm is null or length_mm >= 0),
  width_mm numeric(10,2) check (width_mm is null or width_mm >= 0),
  height_mm numeric(10,2) check (height_mm is null or height_mm >= 0),
  fetched_at timestamptz not null default now(),
  unique (workspace_id, cj_vid),
  foreign key (workspace_id, cj_pid) references public.catalog_products (workspace_id, cj_pid) on delete cascade
);
create index catalog_variants_pid_idx on public.catalog_variants (workspace_id, cj_pid);

create table public.catalog_inventory (
  workspace_id uuid not null,
  cj_vid text not null,
  country_code text not null check (country_code ~ '^[A-Z]{2}$'),
  total_inventory int check (total_inventory is null or total_inventory >= 0),
  cj_inventory int check (cj_inventory is null or cj_inventory >= 0),
  factory_inventory int check (factory_inventory is null or factory_inventory >= 0),
  fetched_at timestamptz not null default now(),
  primary key (workspace_id, cj_vid, country_code),
  foreign key (workspace_id, cj_vid) references public.catalog_variants (workspace_id, cj_vid) on delete cascade
);

create table public.catalog_selections (
  workspace_id uuid not null,
  cj_pid text not null,
  selected_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, cj_pid),
  foreign key (workspace_id, cj_pid) references public.catalog_products (workspace_id, cj_pid) on delete cascade
);

alter table public.catalog_variants enable row level security;
alter table public.catalog_inventory enable row level security;
alter table public.catalog_selections enable row level security;
revoke all on public.catalog_variants, public.catalog_inventory, public.catalog_selections from anon, authenticated, public;
grant select on public.catalog_variants, public.catalog_inventory, public.catalog_selections to authenticated;
create policy catalog_variants_read   on public.catalog_variants   for select to authenticated using (public.is_member(workspace_id));
create policy catalog_inventory_read  on public.catalog_inventory  for select to authenticated using (public.is_member(workspace_id));
create policy catalog_selections_read on public.catalog_selections for select to authenticated using (public.is_member(workspace_id));

-- ───────────────────────────── text helpers (internal) ─────────────────────────────
create or replace function public._clean_text(t text, n int) returns text
language sql immutable set search_path = pg_catalog as $$
  select left(btrim(regexp_replace(coalesce(t, ''), '[[:cntrl:]]', ' ', 'g')), n)
$$;

-- HTML -> plain text: tags become spaces, four harmless entities are decoded, whitespace collapsed. (&lt; / &gt; stay encoded on purpose.)
create or replace function public._strip_html(t text, n int) returns text
language sql immutable set search_path = pg_catalog as $$
  select left(btrim(regexp_replace(
           replace(replace(replace(replace(
             regexp_replace(coalesce(t, ''), '<[^>]*>', ' ', 'g'),
           '&nbsp;', ' '), '&quot;', '"'), '&#39;', ''''), '&amp;', '&'),
         '[[:cntrl:][:space:]]+', ' ', 'g')), n)
$$;

create or replace function public._num_or_null(e jsonb, lim numeric default 1000000000) returns numeric
language sql immutable set search_path = pg_catalog as $$
  select case when jsonb_typeof(e) = 'number' and (e #>> '{}')::numeric between 0 and lim then (e #>> '{}')::numeric end
$$;

revoke all on function public._clean_text(text, int)       from public, anon, authenticated;
revoke all on function public._strip_html(text, int)       from public, anon, authenticated;
revoke all on function public._num_or_null(jsonb, numeric) from public, anon, authenticated;

-- ───────────────────────────── client-callable ─────────────────────────────
-- Starts a hydrate run for up to 25 products of this workspace's catalog. Member+. Only one hydrate run per connection at a time
-- (different product lists are never silently merged or dropped).
create or replace function public.enqueue_hydrate(p_connection uuid, p_pids text[])
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare c public.connections; pids text[]; n int; jid uuid; ttl text; unknown int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into c from public.connections where id = p_connection for update;
  if not found or not public.is_member(c.workspace_id, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if c.provider <> 'cj' or c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;
  if p_pids is null or cardinality(p_pids) = 0 or cardinality(p_pids) > 100 then raise exception 'invalid params' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_pids) p where p is null or p !~ '^[A-Za-z0-9_-]{1,64}$') then raise exception 'invalid params' using errcode = '22023'; end if;
  select array_agg(p order by p) into pids from (select distinct p from unnest(p_pids) p) d;
  n := cardinality(pids);
  if n > 25 then raise exception 'invalid params' using errcode = '22023'; end if;                          -- cost: 10 points per product
  select count(*) into unknown from unnest(pids) p
   where not exists (select 1 from public.catalog_products cp where cp.workspace_id = c.workspace_id and cp.cj_pid = p);
  if unknown > 0 then raise exception 'invalid params' using errcode = '22023'; end if;                      -- only products of THIS catalog
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = 'hydrate' and status in ('queued','running')) then
    raise exception 'sync_busy' using errcode = '55000';
  end if;
  if public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct) < 10 then
    raise exception 'budget_exceeded' using errcode = '53400';
  end if;
  if n = 1 then
    select 'Details: ' || left(title, 100) into ttl from public.catalog_products where workspace_id = c.workspace_id and cj_pid = pids[1];
  else
    ttl := 'Details for ' || n || ' products';
  end if;
  insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by)
  values (c.workspace_id, c.id, 'hydrate', 'user', 100, jsonb_build_object('pids', to_jsonb(pids)), left(ttl, 120), n, auth.uid())
  returning id into jid;
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Product details requested',
                             jsonb_build_object('kind', 'hydrate', 'count', n), null);
  return jid;
end $$;

-- Cancel: now also for hydrate runs.
create or replace function public.cancel_sync_job(p_job uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into j from public.sync_jobs where id = p_job for update;
  if not found or j.kind not in ('discovery','hydrate') or not public.is_member(j.workspace_id, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if j.status = 'queued' then
    update public.sync_jobs set status = 'cancelled', finished_at = now() where id = j.id;
  elsif j.status = 'running' then
    update public.sync_jobs set cancel_requested = true where id = j.id;
  else
    return j.status;
  end if;
  perform public._emit_event(j.workspace_id, j.connection_id, auth.uid(), 'sync_cancel_requested', 'info', 'workspace',
                             case j.kind when 'hydrate' then 'Product details cancelled' else 'Discovery cancelled' end,
                             jsonb_build_object('kind', j.kind), null);
  return case when j.status = 'queued' then 'cancelled' else 'cancelling' end;
end $$;

-- Retry: new run for exactly the failed/dead items of a discovery (pages) or hydrate (products) run.
create or replace function public.request_retry_failed(p_job uuid)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; c public.connections; pages int[]; pids text[]; jid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into j from public.sync_jobs where id = p_job;
  if not found or j.kind not in ('discovery','hydrate') or not public.is_member(j.workspace_id, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into c from public.connections where id = j.connection_id for update;
  if c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = j.kind and status in ('queued','running')) then
    raise exception 'sync_busy' using errcode = '55000';
  end if;
  if j.kind = 'discovery' then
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
    perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Retry of failed pages requested',
                               jsonb_build_object('kind', 'discovery', 'count', cardinality(pages)), null);
  else
    select array_agg(substring(item_key from 5) order by substring(item_key from 5)) into pids
      from public.sync_job_items where job_id = j.id and status in ('failed','dead');
    if pids is null then raise exception 'nothing_to_retry' using errcode = '55000'; end if;
    if public._budget_remaining(c.workspace_id, c.points_total, c.max_daily_points_pct) < 10 then
      raise exception 'budget_exceeded' using errcode = '53400';
    end if;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by)
    values (c.workspace_id, c.id, 'hydrate', 'user', 100, jsonb_build_object('pids', to_jsonb(pids)),
            left('Retry: ' || coalesce(j.title, 'details'), 120), cardinality(pids), auth.uid())
    returning id into jid;
    perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Retry of failed products requested',
                               jsonb_build_object('kind', 'hydrate', 'count', cardinality(pids)), null);
  end if;
  update public.sync_job_items set status = 'retried' where job_id = j.id and status in ('failed','dead');
  return jid;
end $$;

-- Selection (shortlist). Member+. Returns the new state of the product.
create or replace function public.catalog_selection_set(p_workspace uuid, p_pid text, p_selected boolean)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_pid is null or p_pid !~ '^[A-Za-z0-9_-]{1,64}$' or p_selected is null then raise exception 'invalid params' using errcode = '22023'; end if;
  if p_selected then
    if not exists (select 1 from public.catalog_products where workspace_id = p_workspace and cj_pid = p_pid) then raise exception 'invalid params' using errcode = '22023'; end if;
    perform 1 from public.workspaces where id = p_workspace for update;                                           -- serialises the cap check
    if not exists (select 1 from public.catalog_selections where workspace_id = p_workspace and cj_pid = p_pid)
       and (select count(*) from public.catalog_selections where workspace_id = p_workspace) >= 200 then
      raise exception 'selection_full' using errcode = '54000';
    end if;
    insert into public.catalog_selections (workspace_id, cj_pid, selected_by) values (p_workspace, p_pid, auth.uid()) on conflict do nothing;
  else
    delete from public.catalog_selections where workspace_id = p_workspace and cj_pid = p_pid;
  end if;
  return p_selected;
end $$;

create or replace function public.catalog_selection_clear(p_workspace uuid)
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  delete from public.catalog_selections where workspace_id = p_workspace;
  get diagnostics n = row_count;
  return n;
end $$;

-- ───────────────────────────── worker-callable: hydrate ─────────────────────────────
-- Start (or resume) a run: connection state + which products are already settled (succeeded or dead).
create or replace function public.hydrate_begin(p_job uuid, p_token uuid)
returns table (conn_status text, done_pids text[], points_used int)
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if j.kind <> 'hydrate' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  select status into conn_status from public.connections where id = j.connection_id;
  select coalesce(array_agg(substring(item_key from 5) order by substring(item_key from 5)), '{}') into done_pids
    from public.sync_job_items where job_id = j.id and status in ('succeeded','dead');
  points_used := j.points_used;
  perform public._job_event(j, 'sync_started', 'info', 'workspace', 'Product details started', jsonb_build_object('kind', 'hydrate', 'attempt', j.attempts));
  return next;
end $$;

-- Atomically: product detail + variants + inventory + item + progress. Unchanged content (same hash) is only touched, not rewritten.
-- outcome: 'hydrated' | 'unchanged' | 'missing' (the product is no longer in this catalog)
create or replace function public.hydrate_commit_product(p_job uuid, p_token uuid, p_pid text, p_points int, p_detail jsonb)
returns table (outcome text, variants int, inventories int, rejected int, truncated int)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  j public.sync_jobs := public._job_for_state(p_job, p_token);
  cp public.catalog_products; h text; pts int := least(greatest(coalesce(p_points, 0), 0), 1000);
  v jsonb; inv jsonb; vid text; country text; keep text[] := '{}'; idx int := 0; nin int; imgs text[]; was_full boolean;
begin
  if j.kind <> 'hydrate' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  if p_pid is null or p_pid !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'invalid product' using errcode = '22023'; end if;
  if not (j.params -> 'pids') ? p_pid then raise exception 'invalid product' using errcode = '22023'; end if;     -- only what THIS run named
  if p_detail is null or jsonb_typeof(p_detail) <> 'object' or pg_column_size(p_detail) > 524288 then raise exception 'invalid detail' using errcode = '22023'; end if;
  if not exists (select 1 from public.connections where id = j.connection_id and status = 'active') then raise exception 'connection_unavailable' using errcode = 'LEASE'; end if;
  variants := 0; inventories := 0; rejected := 0; truncated := 0;

  select * into cp from public.catalog_products where workspace_id = j.workspace_id and cj_pid = p_pid for update;
  if not found then
    insert into public.sync_job_items (job_id, workspace_id, connection_id, item_key, status, attempts, last_error_code, last_error, points_used)
    values (j.id, j.workspace_id, j.connection_id, 'pid:' || p_pid, 'dead', 1, 'not_in_catalog', 'This product is no longer in your catalog.', pts)
    on conflict (job_id, item_key) do update set status = 'dead', attempts = sync_job_items.attempts + 1, last_error_code = 'not_in_catalog',
        last_error = excluded.last_error, points_used = sync_job_items.points_used + excluded.points_used;
    update public.sync_jobs set points_used = points_used + pts where id = j.id;
    outcome := 'missing'; return next; return;
  end if;

  h := encode(sha256(convert_to(p_detail::text, 'utf8')), 'hex');                      -- jsonb text is canonical (sorted keys)
  was_full := cp.detail_level = 'full' and cp.detail_hash is not null;

  if was_full and cp.detail_hash = h then
    update public.catalog_products set hydrated_at = now(), hydrated_job = j.id where id = cp.id;
    select count(*)::int into variants from public.catalog_variants where workspace_id = j.workspace_id and cj_pid = p_pid;
    outcome := 'unchanged';
  else
    select coalesce(array_agg(u), '{}') into imgs
      from (select value as u from jsonb_array_elements_text(case when jsonb_typeof(p_detail -> 'images') = 'array' then p_detail -> 'images' else '[]'::jsonb end)
             where char_length(value) <= 500 and value ~ '^https://[^[:space:]]+$' limit 20) s;
    update public.catalog_products
       set description_text = nullif(public._strip_html(case when jsonb_typeof(p_detail -> 'description') = 'string' then p_detail ->> 'description' end, 4000), ''),
           weight_g = public._num_or_null(p_detail -> 'weightG', 10000000),
           package_weight_g = public._num_or_null(p_detail -> 'packageWeightG', 10000000),
           image_urls = case when cardinality(imgs) = 0 then null else imgs end,
           detail_level = 'full', hydrated_at = now(), detail_hash = h, hydrated_job = j.id
     where id = cp.id;

    for v in select value from jsonb_array_elements(case when jsonb_typeof(p_detail -> 'variants') = 'array' then p_detail -> 'variants' else '[]'::jsonb end) loop
      idx := idx + 1;
      if idx > 200 then truncated := truncated + 1; continue; end if;
      begin
        if jsonb_typeof(v) <> 'object' then rejected := rejected + 1; continue; end if;
        vid := v ->> 'vid';
        if vid is null or vid !~ '^[A-Za-z0-9_-]{1,64}$' then rejected := rejected + 1; continue; end if;
        insert into public.catalog_variants as cv (workspace_id, cj_pid, cj_vid, sku, variant_key, sell_price, weight_g, length_mm, width_mm, height_mm)
        values (j.workspace_id, p_pid, vid,
                nullif(public._clean_text(case when jsonb_typeof(v -> 'sku') = 'string' then v ->> 'sku' end, 64), ''),
                nullif(public._clean_text(case when jsonb_typeof(v -> 'key') = 'string' then v ->> 'key' end, 200), ''),
                public._num_or_null(v -> 'sellPrice', 1000000), public._num_or_null(v -> 'weightG', 10000000),
                public._num_or_null(v -> 'lengthMm', 100000), public._num_or_null(v -> 'widthMm', 100000), public._num_or_null(v -> 'heightMm', 100000))
        on conflict (workspace_id, cj_vid) do update
          set cj_pid = excluded.cj_pid, sku = excluded.sku, variant_key = excluded.variant_key, sell_price = excluded.sell_price, weight_g = excluded.weight_g,
              length_mm = excluded.length_mm, width_mm = excluded.width_mm, height_mm = excluded.height_mm, fetched_at = now();
        keep := keep || vid;
        delete from public.catalog_inventory where workspace_id = j.workspace_id and cj_vid = vid;
        nin := 0;
        for inv in select value from jsonb_array_elements(case when jsonb_typeof(v -> 'inventories') = 'array' then v -> 'inventories' else '[]'::jsonb end) loop
          nin := nin + 1;
          if nin > 50 then continue; end if;
          if jsonb_typeof(inv) <> 'object' then continue; end if;
          country := upper(case when jsonb_typeof(inv -> 'country') = 'string' then inv ->> 'country' end);
          if country is null or country !~ '^[A-Z]{2}$' then continue; end if;
          insert into public.catalog_inventory (workspace_id, cj_vid, country_code, total_inventory, cj_inventory, factory_inventory)
          values (j.workspace_id, vid, country, public._num_or_null(inv -> 'total', 2000000000)::int, public._num_or_null(inv -> 'cj', 2000000000)::int,
                  public._num_or_null(inv -> 'factory', 2000000000)::int)
          on conflict (workspace_id, cj_vid, country_code) do update
            set total_inventory = excluded.total_inventory, cj_inventory = excluded.cj_inventory, factory_inventory = excluded.factory_inventory, fetched_at = now();
          inventories := inventories + 1;
        end loop;
        variants := variants + 1;
      exception when others then
        rejected := rejected + 1;                                                   -- one bad variant never sinks the product
      end;
    end loop;
    -- variants CJ no longer lists are removed, but only when every listed variant was understood (otherwise keep stale rather than lose data)
    if rejected = 0 and truncated = 0 then
      delete from public.catalog_variants where workspace_id = j.workspace_id and cj_pid = p_pid and not (cj_vid = any(keep));
    end if;
    outcome := 'hydrated';
  end if;

  insert into public.sync_job_items (job_id, workspace_id, connection_id, item_key, status, attempts, points_used, seen_count, new_count, changed_count)
  values (j.id, j.workspace_id, j.connection_id, 'pid:' || p_pid, 'succeeded', 1, pts, variants,
          case when outcome = 'hydrated' and not was_full then 1 else 0 end, case when outcome = 'hydrated' and was_full then 1 else 0 end)
  on conflict (job_id, item_key) do update
    set status = 'succeeded', attempts = sync_job_items.attempts + 1, points_used = sync_job_items.points_used + excluded.points_used,
        seen_count = excluded.seen_count, new_count = excluded.new_count, changed_count = excluded.changed_count, last_error_code = null, last_error = null;
  update public.sync_jobs set points_used = points_used + pts where id = j.id;
  return next;
end $$;

-- A product that could not be hydrated: attempt counted; after 3 attempts (or at once if terminal) it is dead.
-- A terminal 'not_found' also marks the catalog product unavailable (CJ no longer has it).
create or replace function public.hydrate_fail_item(p_job uuid, p_token uuid, p_pid text, p_code text, p_message text, p_points int, p_terminal boolean default false)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); code text; msg text; att smallint; st text; pts int := least(greatest(coalesce(p_points, 0), 0), 1000);
begin
  if j.kind <> 'hydrate' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  if p_pid is null or p_pid !~ '^[A-Za-z0-9_-]{1,64}$' or not (j.params -> 'pids') ? p_pid then raise exception 'invalid product' using errcode = '22023'; end if;
  code := case when p_code ~ '^[A-Za-z0-9_.-]{1,40}$' then p_code else 'error' end;
  msg := left(public.redact_text(p_message), 300);
  insert into public.sync_job_items (job_id, workspace_id, connection_id, item_key, status, attempts, last_error_code, last_error, points_used)
  values (j.id, j.workspace_id, j.connection_id, 'pid:' || p_pid, 'failed', 1, code, msg, pts)
  on conflict (job_id, item_key) do update
    set attempts = sync_job_items.attempts + 1, last_error_code = excluded.last_error_code, last_error = excluded.last_error,
        points_used = sync_job_items.points_used + excluded.points_used
  returning attempts into att;
  st := case when coalesce(p_terminal, false) or att >= 3 then 'dead' else 'failed' end;
  update public.sync_job_items set status = st where job_id = j.id and item_key = 'pid:' || p_pid;
  update public.sync_jobs set points_used = points_used + pts where id = j.id;
  if st = 'dead' then
    if coalesce(p_terminal, false) and code = 'not_found' then
      update public.catalog_products set availability = 'unavailable' where workspace_id = j.workspace_id and cj_pid = p_pid;
    end if;
    perform public._job_event(j, 'item_dead', 'warn', 'workspace', 'A product could not be fetched', jsonb_build_object('code', code, 'attempt', att));
  end if;
  return st;
end $$;

-- complete_job learns hydrate: a hydrate run with failed/dead products also ends 'partially_failed'.
create or replace function public.complete_job(p_job uuid, p_token uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; final text;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then return false; end if;
  final := case when j.cancel_requested then 'cancelled'
                when j.kind in ('discovery','hydrate') and exists (select 1 from public.sync_job_items i where i.job_id = j.id and i.status in ('failed','dead')) then 'partially_failed'
                else 'succeeded' end;
  update public.sync_jobs
     set status = final, finished_at = now(), locked_by = null, locked_node = null, lease_token = null, locked_at = null,
         heartbeat_at = null, lease_expires_at = null, error_code = null, error_message = null
   where id = j.id;
  perform public._job_event(j, case final when 'succeeded' then 'job_succeeded' when 'partially_failed' then 'job_partial' else 'job_cancelled' end, 'info',
                            case when j.kind in ('discovery','hydrate') then 'workspace' else 'admin' end,
                            case final when 'succeeded' then 'Job completed'
                                       when 'partially_failed' then case when j.kind = 'discovery' then 'Job completed with failed pages' else 'Job completed with failed products' end
                                       else 'Job superseded' end,
                            jsonb_build_object('kind', j.kind, 'attempt', j.attempts));
  return true;
end $$;

-- ───────────────────────────── grants (explicit; default is none) ─────────────────────────────
revoke all on function public.enqueue_hydrate(uuid, text[])                  from public, anon;
revoke all on function public.cancel_sync_job(uuid)                          from public, anon;
revoke all on function public.request_retry_failed(uuid)                     from public, anon;
revoke all on function public.catalog_selection_set(uuid, text, boolean)     from public, anon;
revoke all on function public.catalog_selection_clear(uuid)                  from public, anon;
grant execute on function public.enqueue_hydrate(uuid, text[])               to authenticated;
grant execute on function public.cancel_sync_job(uuid)                       to authenticated;
grant execute on function public.request_retry_failed(uuid)                  to authenticated;
grant execute on function public.catalog_selection_set(uuid, text, boolean)  to authenticated;
grant execute on function public.catalog_selection_clear(uuid)               to authenticated;

revoke all on function public.hydrate_begin(uuid, uuid)                                       from public, anon, authenticated;
revoke all on function public.hydrate_commit_product(uuid, uuid, text, int, jsonb)            from public, anon, authenticated;
revoke all on function public.hydrate_fail_item(uuid, uuid, text, text, text, int, boolean)   from public, anon, authenticated;
grant execute on function public.hydrate_begin(uuid, uuid)                                     to cj_worker;
grant execute on function public.hydrate_commit_product(uuid, uuid, text, int, jsonb)          to cj_worker;
grant execute on function public.hydrate_fail_item(uuid, uuid, text, text, text, int, boolean) to cj_worker;
revoke all on function public.complete_job(uuid, uuid) from public, anon, authenticated;
grant execute on function public.complete_job(uuid, uuid) to cj_worker;
