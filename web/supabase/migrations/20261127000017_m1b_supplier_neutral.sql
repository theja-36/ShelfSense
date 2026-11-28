-- Milestone 1B: supplier-neutral data.
--
--  * `providers` replaces the fixed list of two providers (and the 'cj' points pool).
--  * Catalog, variant, inventory, selection, tracking, pipeline, alert, saved search and AI draft records name a supplier
--    (`provider`) and ITS product id (`supplier_product_id`) instead of cj_… columns. Ids are only unique per supplier.
--  * Stock records where it came from and when; 'not_provided' means unknown (never zero).
--  * The engine's group role `cj_worker` becomes `sync_worker`; login roles keep their names and memberships.
--  * Names and messages that meant "any supplier" no longer say CJ.
-- Existing rows all belong to CJ and are carried over. Rollback: supabase/rollbacks/20261127_m1b_supplier_neutral_down.sql.
--
-- Generated from the live definitions of the previous migrations, then applied as written here.
begin;

-- ---------------------------------------------------------------- supplier registry
create table public.providers (
  key              text primary key check (key ~ '^[a-z][a-z0-9_]{1,19}$'),                 -- no '-': app ids are <key>-<product>
  kind             text not null check (kind in ('supplier','ai')),
  name             text not null check (char_length(name) between 1 and 40),
  secret_pattern   text check (char_length(secret_pattern) <= 100),                          -- a key must match this
  secret_forbidden text check (char_length(secret_forbidden) <= 100),                        -- and must not match this
  change_alerts    boolean not null default false,                                           -- can report changed products
  page_cost        integer check (page_cost between 1 and 1000),                             -- points: one search page
  product_cost     integer check (product_cost between 1 and 1000),                          -- points: one product's details
  daily_points     integer check (daily_points between 1 and 100000000),                     -- when the supplier reports no total
  reserve_floor    integer check (reserve_floor >= 0),                                       -- points always left for other tools
  qps_by_level     smallint[] not null default '{1}' check (cardinality(qps_by_level) between 1 and 10),
  check (kind <> 'supplier' or (page_cost is not null and product_cost is not null and daily_points is not null and reserve_floor is not null))
);
comment on table public.providers is 'Which outside services a workspace can connect. A supplier is added by a migration together with its engine adapter.';
alter table public.providers enable row level security;
create policy providers_read on public.providers for select to authenticated using (true);
revoke all on public.providers from public, anon, authenticated;
grant select on public.providers to authenticated;

insert into public.providers (key, kind, name, secret_forbidden, change_alerts, page_cost, product_cost, daily_points, reserve_floor, qps_by_level)
values ('cj', 'supplier', 'CJ', '^sk-ant-', true, 50, 10, 50000, 5000, '{1,2,4,6,6}');
insert into public.providers (key, kind, name, secret_pattern, secret_forbidden)
values ('anthropic', 'ai', 'Anthropic', '^sk-ant-', '^sk-ant-(admin|oat)');

-- ---------------------------------------------------------------- connections
alter table public.connections drop constraint connections_provider_check;
alter table public.connections add constraint connections_provider_fkey foreign key (provider) references public.providers(key);
alter table public.connections rename column cj_level to account_level;
alter table public.connections rename constraint connections_cj_level_check to connections_account_level_check;
alter table public.connections add constraint connections_id_workspace_provider_key unique (id, workspace_id, provider);

-- ---------------------------------------------------------------- catalog
alter table public.catalog_variants   drop constraint catalog_variants_workspace_id_cj_pid_fkey;
alter table public.catalog_inventory  drop constraint catalog_inventory_workspace_id_cj_vid_fkey;
alter table public.catalog_selections drop constraint catalog_selections_workspace_id_cj_pid_fkey;
alter table public.catalog_tracked    drop constraint catalog_tracked_workspace_id_cj_pid_fkey;
alter table public.pipeline_items     drop constraint pipeline_items_workspace_id_cj_pid_fkey;
alter table public.ai_drafts          drop constraint ai_drafts_workspace_id_cj_pid_fkey;

alter table public.catalog_products rename column cj_pid to supplier_product_id;
alter table public.catalog_products rename column cj_status to supplier_status;
alter table public.catalog_products rename constraint catalog_products_cj_pid_check to catalog_products_supplier_product_id_check;
alter table public.catalog_products rename constraint catalog_products_cj_status_check to catalog_products_supplier_status_check;
alter table public.catalog_products add column provider text;
alter table public.catalog_products disable trigger catalog_products_updated_at;           -- carrying data over is not a change
update public.catalog_products p set provider = c.provider from public.connections c where c.id = p.connection_id;
alter table public.catalog_products enable trigger catalog_products_updated_at;
alter table public.catalog_products alter column provider set not null;
alter table public.catalog_products drop constraint catalog_products_workspace_id_cj_pid_key;
alter table public.catalog_products add constraint catalog_products_supplier_key unique (workspace_id, provider, supplier_product_id);
alter table public.catalog_products drop constraint catalog_products_connection_id_workspace_id_fkey;
alter table public.catalog_products add constraint catalog_products_connection_fkey
  foreign key (connection_id, workspace_id, provider) references public.connections (id, workspace_id, provider) on delete cascade;

alter table public.catalog_variants rename column cj_pid to supplier_product_id;
alter table public.catalog_variants rename column cj_vid to supplier_variant_id;
alter table public.catalog_variants rename constraint catalog_variants_cj_vid_check to catalog_variants_supplier_variant_id_check;
alter table public.catalog_variants add column provider text;
alter table public.catalog_variants add column stock_source text check (stock_source in ('product_details','stock_lookup','not_provided'));
alter table public.catalog_variants add column stock_checked_at timestamptz;
update public.catalog_variants v set provider = p.provider
  from public.catalog_products p where p.workspace_id = v.workspace_id and p.supplier_product_id = v.supplier_product_id;
alter table public.catalog_variants alter column provider set not null;
alter table public.catalog_variants drop constraint catalog_variants_workspace_id_cj_vid_key;
alter table public.catalog_variants add constraint catalog_variants_supplier_key unique (workspace_id, provider, supplier_variant_id);
alter table public.catalog_variants add constraint catalog_variants_product_fkey
  foreign key (workspace_id, provider, supplier_product_id) references public.catalog_products (workspace_id, provider, supplier_product_id) on delete cascade;
drop index public.catalog_variants_pid_idx;
create index catalog_variants_pid_idx on public.catalog_variants (workspace_id, provider, supplier_product_id);

alter table public.catalog_inventory rename column cj_vid to supplier_variant_id;
alter table public.catalog_inventory rename column cj_inventory to supplier_inventory;
alter table public.catalog_inventory rename constraint catalog_inventory_cj_inventory_check to catalog_inventory_supplier_inventory_check;
alter table public.catalog_inventory add column provider text;
update public.catalog_inventory i set provider = v.provider
  from public.catalog_variants v where v.workspace_id = i.workspace_id and v.supplier_variant_id = i.supplier_variant_id;
alter table public.catalog_inventory alter column provider set not null;
alter table public.catalog_inventory drop constraint catalog_inventory_pkey;
alter table public.catalog_inventory add constraint catalog_inventory_pkey primary key (workspace_id, provider, supplier_variant_id, country_code);
alter table public.catalog_inventory add constraint catalog_inventory_variant_fkey
  foreign key (workspace_id, provider, supplier_variant_id) references public.catalog_variants (workspace_id, provider, supplier_variant_id) on delete cascade;
update public.catalog_variants v
   set stock_checked_at = v.fetched_at,
       stock_source = case when exists (select 1 from public.catalog_inventory n where n.workspace_id = v.workspace_id and n.provider = v.provider
                                          and n.supplier_variant_id = v.supplier_variant_id and n.total_inventory is not null)
                           then 'product_details' else 'not_provided' end;

-- ---------------------------------------------------------------- records that point at a catalog product
do $$
declare t text;
begin
  foreach t in array array['catalog_selections','catalog_tracked','pipeline_items','ai_drafts'] loop
    execute format('alter table public.%I rename column cj_pid to supplier_product_id', t);
    execute format('alter table public.%I add column provider text', t);
    execute format('update public.%I x set provider = p.provider from public.catalog_products p
                     where p.workspace_id = x.workspace_id and p.supplier_product_id = x.supplier_product_id', t);
    execute format('alter table public.%I alter column provider set not null', t);
    execute format('alter table public.%I drop constraint %I', t, t || '_pkey');
    execute format('alter table public.%I add constraint %I primary key (workspace_id, provider, supplier_product_id)', t, t || '_pkey');
    execute format('alter table public.%I add constraint %I foreign key (workspace_id, provider, supplier_product_id)
                     references public.catalog_products (workspace_id, provider, supplier_product_id) on delete cascade', t, t || '_product_fkey');
  end loop;
end $$;
alter table public.catalog_tracked rename constraint catalog_tracked_cj_pid_check to catalog_tracked_supplier_product_id_check;
alter table public.pipeline_items rename constraint pipeline_items_cj_pid_check to pipeline_items_supplier_product_id_check;

alter table public.webhook_hints rename column cj_pid to supplier_product_id;
alter table public.webhook_hints add column provider text;
update public.webhook_hints h set provider = c.provider from public.connections c where c.id = h.connection_id;
alter table public.webhook_hints alter column provider set not null;
alter table public.webhook_hints drop constraint webhook_hints_pkey;
alter table public.webhook_hints add constraint webhook_hints_pkey primary key (workspace_id, provider, supplier_product_id);
alter table public.webhook_hints drop constraint webhook_hints_connection_id_workspace_id_fkey;
alter table public.webhook_hints add constraint webhook_hints_connection_fkey
  foreign key (connection_id, workspace_id, provider) references public.connections (id, workspace_id, provider) on delete cascade;

-- ai_requests: `provider` is the supplier of the PRODUCT being written about (the AI connection is connection_id)
alter table public.ai_requests rename column cj_pid to supplier_product_id;
alter table public.ai_requests rename constraint ai_requests_cj_pid_check to ai_requests_supplier_product_id_check;
alter table public.ai_requests add column provider text references public.providers(key);
update public.ai_requests set provider = 'cj';
alter table public.ai_requests alter column provider set not null;
drop index public.ai_requests_one_open;
create unique index ai_requests_one_open on public.ai_requests (workspace_id, provider, supplier_product_id) where status in ('reserved','sent');
comment on column public.ai_requests.provider is 'Supplier of the product, not the AI service.';

alter table public.saved_searches add column provider text references public.providers(key);
alter table public.saved_searches disable trigger saved_searches_updated_at;
update public.saved_searches set provider = 'cj';
update public.saved_searches set paused_reason = 'supplier_' || substring(paused_reason from 4) where paused_reason in ('cj_unavailable','cj_unknown');
alter table public.saved_searches enable trigger saved_searches_updated_at;
alter table public.saved_searches alter column provider set not null;

-- ---------------------------------------------------------------- points budget: one pool per supplier
alter table public.budget_usage          drop constraint budget_usage_pool_check;
alter table public.budget_reservations   drop constraint budget_reservations_pool_check;
alter table public.budget_ledger         drop constraint budget_ledger_pool_check;
alter table public.budget_overrides      drop constraint budget_overrides_pool_check;
alter table public.workspace_budget_caps drop constraint workspace_budget_caps_pool_check;
alter table public.budget_overrides      alter column pool drop default;
alter table public.workspace_budget_caps alter column pool drop default;
alter table public.budget_usage          add constraint budget_usage_pool_fkey          foreign key (pool) references public.providers(key);
alter table public.budget_reservations   add constraint budget_reservations_pool_fkey   foreign key (pool) references public.providers(key);
alter table public.budget_ledger         add constraint budget_ledger_pool_fkey         foreign key (pool) references public.providers(key);
alter table public.budget_overrides      add constraint budget_overrides_pool_fkey      foreign key (pool) references public.providers(key);
alter table public.workspace_budget_caps add constraint workspace_budget_caps_pool_fkey foreign key (pool) references public.providers(key);

-- ---------------------------------------------------------------- stored names that said CJ
update public.sync_jobs set error_code = 'supplier_' || substring(error_code from 4) where error_code in ('cj_unavailable','cj_unknown');
update public.sync_job_items set last_error_code = 'supplier_' || substring(last_error_code from 4) where last_error_code in ('cj_unavailable','cj_unknown');
update public.connections set refresh_wait_reason = 'supplier_unavailable' where refresh_wait_reason = 'cj_unavailable';
update public.connections set refresh_paused_reason = 'supplier_' || substring(refresh_paused_reason from 4) where refresh_paused_reason in ('cj_unavailable','cj_unknown');
-- the engine's own codes for "the supplier said no" / "could not be read"
update public.sync_jobs set error_code = 'supplier_' || substring(error_code from 4) where error_code in ('cj_rejected','cj_rejected_webhook','cj_unreadable');
update public.sync_job_items set last_error_code = 'supplier_' || substring(last_error_code from 4) where last_error_code in ('cj_rejected','cj_rejected_webhook','cj_unreadable');
update public.connections set refresh_wait_reason = 'supplier_' || substring(refresh_wait_reason from 4) where refresh_wait_reason in ('cj_rejected','cj_rejected_webhook','cj_unreadable');
update public.connections set refresh_paused_reason = 'supplier_' || substring(refresh_paused_reason from 4) where refresh_paused_reason in ('cj_rejected','cj_rejected_webhook','cj_unreadable');
alter table public.saved_searches disable trigger saved_searches_updated_at;
update public.saved_searches set paused_reason = 'supplier_' || substring(paused_reason from 4) where paused_reason in ('cj_rejected','cj_unreadable');
alter table public.saved_searches enable trigger saved_searches_updated_at;
update public.sync_jobs set params = (params - 'cj_pid') || jsonb_build_object('provider', 'cj', 'product_id', params -> 'cj_pid')
 where kind = 'ai_copy' and params ? 'cj_pid';

alter role cj_worker rename to sync_worker;


-- ---------------------------------------------------------------- helpers the functions below use
create function public._provider_name(p_key text) returns text language sql stable security definer set search_path = public, pg_temp
  as $$ select name from public.providers where key = p_key $$;
create function public._is_supplier(p_key text) returns boolean language sql stable security definer set search_path = public, pg_temp
  as $$ select exists (select 1 from public.providers where key = p_key and kind = 'supplier') $$;
create function public._connection_provider(p_connection uuid) returns text language sql stable security definer set search_path = public, pg_temp
  as $$ select provider from public.connections where id = p_connection $$;
create function public._page_cost(p_key text) returns integer language sql stable security definer set search_path = public, pg_temp
  as $$ select page_cost from public.providers where key = p_key $$;
create function public._product_cost(p_key text) returns integer language sql stable security definer set search_path = public, pg_temp
  as $$ select product_cost from public.providers where key = p_key $$;
revoke all on function public._provider_name(text), public._is_supplier(text), public._connection_provider(uuid), public._page_cost(text), public._product_cost(text)
  from public, anon, authenticated, service_role;


-- ---------------------------------------------------------------- functions

drop function public._budget_limit(integer, smallint);

CREATE FUNCTION public._budget_limit(p_provider text, p_total integer, p_pct smallint)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select floor(coalesce(p_total, (select daily_points from public.providers where key = p_provider))::numeric * coalesce(p_pct, 60) / 100)::int
$function$;

revoke all on function public._budget_limit(text, integer, smallint) from public, anon, authenticated, service_role;

drop function public._budget_reserve_points(integer);

CREATE FUNCTION public._budget_reserve_points(p_provider text, p_total integer)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select greatest(coalesce(pr.reserve_floor, 0), ceil(coalesce(p_total, pr.daily_points)::numeric * 0.2)::int)
    from public.providers pr where pr.key = p_provider
$function$;

revoke all on function public._budget_reserve_points(text, integer) from public, anon, authenticated, service_role;

drop function public._budget_ceiling(uuid, smallint);

CREATE FUNCTION public._budget_ceiling(p_workspace uuid, p_provider text, p_base smallint)
 RETURNS smallint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce((select pct from public.budget_overrides where workspace_id = p_workspace and pool = p_provider and expires_at > now()), p_base, 60::smallint)
$function$;

revoke all on function public._budget_ceiling(uuid, text, smallint) from public, anon, authenticated, service_role;

drop function public._budget_share(uuid, smallint);

CREATE FUNCTION public._budget_share(p_workspace uuid, p_provider text, p_base smallint)
 RETURNS smallint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select least(public._budget_ceiling(p_workspace, p_provider, p_base),                                    -- least() ignores a missing cap
               (select cap_pct from public.workspace_budget_caps where workspace_id = p_workspace and pool = p_provider))
$function$;

revoke all on function public._budget_share(uuid, text, smallint) from public, anon, authenticated, service_role;

drop function public._budget_limit_for(uuid, integer, smallint);

CREATE FUNCTION public._budget_limit_for(p_workspace uuid, p_provider text, p_total integer, p_base smallint)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select public._budget_limit(p_provider, p_total, public._budget_share(p_workspace, p_provider, p_base))
$function$;

revoke all on function public._budget_limit_for(uuid, text, integer, smallint) from public, anon, authenticated, service_role;

drop function public._budget_floor_room(uuid);

CREATE FUNCTION public._budget_floor_room(p_workspace uuid, p_provider text)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select c.points_remaining - public._budget_reserve_points(p_provider, c.points_total)
         - coalesce((select sum(r.settled_amount) from public.budget_reservations r
                      where r.workspace_id = p_workspace and r.pool = p_provider and r.period_key = public._budget_period_key()
                        and r.status in ('settled','expired') and r.closed_at > c.points_seen_at), 0)::int
    from public.connections c
   where c.workspace_id = p_workspace and c.provider = p_provider and c.status <> 'disconnected'
     and c.points_remaining is not null
     and c.points_seen_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
   limit 1
$function$;

revoke all on function public._budget_floor_room(uuid, text) from public, anon, authenticated, service_role;

drop function public._budget_remaining(uuid, integer, smallint);

CREATE FUNCTION public._budget_remaining(p_workspace uuid, p_provider text, p_total integer, p_pct smallint)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select greatest(least(
           public._budget_limit_for(p_workspace, p_provider, p_total, p_pct) - coalesce(u.used, 0) - coalesce(u.reserved, 0),
           public._budget_floor_room(p_workspace, p_provider) - coalesce(u.reserved, 0)), 0)                -- least() ignores "no report today"
    from (select 1) one
    left join public.budget_usage u on u.workspace_id = p_workspace and u.pool = p_provider and u.period_key = public._budget_period_key()
$function$;

revoke all on function public._budget_remaining(uuid, text, integer, smallint) from public, anon, authenticated, service_role;

drop function public._ai_copy_facts(uuid, text);

CREATE FUNCTION public._ai_copy_facts(p_workspace uuid, p_provider text, p_pid text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select jsonb_build_object(
    'title', left(btrim(regexp_replace(p.title, '\s+', ' ', 'g')), 300),
    'category', left(coalesce(p.category_path, ''), 200),
    'options', coalesce((
        select jsonb_agg(o.label order by o.first_vid)
          from (select left(btrim(regexp_replace(v.variant_key, '\s+', ' ', 'g')), 60) as label, min(v.supplier_variant_id) as first_vid
                  from public.catalog_variants v
                 where v.workspace_id = p.workspace_id and v.provider = p.provider and v.supplier_product_id = p.supplier_product_id and btrim(coalesce(v.variant_key, '')) <> ''
                 group by 1 order by 2 limit 30) o), '[]'::jsonb),
    'weightGrams', round(coalesce(
        nullif(greatest(p.weight_g, 0), 0),
        (select max(v.weight_g) from public.catalog_variants v where v.workspace_id = p.workspace_id and v.provider = p.provider and v.supplier_product_id = p.supplier_product_id and v.weight_g > 0))),
    'sizeCm', (select jsonb_build_array(trim_scale(v.length_mm / 10), trim_scale(v.width_mm / 10), trim_scale(v.height_mm / 10))
                 from public.catalog_variants v
                where v.workspace_id = p.workspace_id and v.provider = p.provider and v.supplier_product_id = p.supplier_product_id and v.length_mm > 0 and v.width_mm > 0 and v.height_mm > 0
                order by v.supplier_variant_id limit 1))
    from public.catalog_products p
   where p.workspace_id = p_workspace and p.provider = p_provider and p.supplier_product_id = p_pid and p.hydrated_at is not null
$function$;

revoke all on function public._ai_copy_facts(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public._ai_copy_facts(uuid, text, text) to authenticated;

drop function public._open_failures(uuid);

CREATE FUNCTION public._open_failures(p_workspace uuid)
 RETURNS TABLE(item_id bigint, job_id uuid, job_kind text, item_key text, code text, failed_at timestamp with time zone, search_id uuid, base_params jsonb, job_title text, ident text, provider text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with latest as (
    select distinct on (x.ident) x.*
      from (select i.id, i.job_id, i.item_key, i.status, i.last_error_code, i.created_at, j.kind, j.status as job_status, j.search_id, j.title,
                   j.params - 'pages' as base, c.provider,
                   case when i.item_key like 'page:%' then i.item_key || '|' || md5((j.params - 'pages')::text) else i.item_key end || '|' || c.provider as ident
              from public.sync_job_items i
              join public.sync_jobs j on j.id = i.job_id
              join public.connections c on c.id = j.connection_id
             where i.workspace_id = p_workspace and i.status in ('failed','dead','retried','dismissed')) x
     order by x.ident, x.id desc
  )
  select l.id, l.job_id, l.kind, l.item_key, l.last_error_code, l.created_at, l.search_id, l.base, l.title, l.ident, l.provider
    from latest l
   where l.status <> 'dismissed' and l.job_status not in ('queued','running')
     and case when l.item_key like 'pid:%' then
           not exists (select 1 from public.sync_job_items s join public.connections sc on sc.id = s.connection_id
                        where s.workspace_id = p_workspace and sc.provider = l.provider and s.item_key = l.item_key and s.status = 'succeeded' and s.id > l.id)
           and not exists (select 1 from public.catalog_products p where p.workspace_id = p_workspace and p.provider = l.provider
                              and p.supplier_product_id = substring(l.item_key from 5) and p.hydrated_at > l.created_at)
           and not exists (select 1 from public.sync_jobs q join public.connections qc on qc.id = q.connection_id
                            where q.workspace_id = p_workspace and qc.provider = l.provider and q.status in ('queued','running')
                              and q.kind in ('hydrate','refresh','webhook_refresh') and (q.params -> 'pids') ? substring(l.item_key from 5))
         else
           -- the same page of the same search succeeded later, or a later complete run of that search reached the end without it
           not exists (select 1 from public.sync_job_items s join public.sync_jobs r on r.id = s.job_id join public.connections rc on rc.id = r.connection_id
                        where s.workspace_id = p_workspace and rc.provider = l.provider and s.status = 'succeeded' and s.id > l.id and r.kind in ('discovery','saved_search')
                          and (r.params - 'pages') = l.base
                          and (s.item_key = l.item_key or (r.status = 'succeeded' and not r.params ? 'pages')))
           and not exists (select 1 from public.sync_jobs q join public.connections qc on qc.id = q.connection_id
                            where q.workspace_id = p_workspace and qc.provider = l.provider and q.status in ('queued','running')
                              and q.kind in ('discovery','saved_search') and (q.params - 'pages') = l.base
                              and (not q.params ? 'pages' or (q.params -> 'pages') @> to_jsonb(substring(l.item_key from 6)::int)))
         end
$function$;

revoke all on function public._open_failures(uuid) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._webhook_reset(p_workspace uuid, p_connection uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare prov text := public._connection_provider(p_connection);
begin
  delete from public.catalog_tracked where workspace_id = p_workspace and provider = prov and not active;
  update public.catalog_tracked set subscribed = false, subscribed_at = null, subscribe_attempted_at = null where workspace_id = p_workspace and provider = prov;
  delete from public.webhook_inbox where connection_id = p_connection;
  delete from public.webhook_hints where connection_id = p_connection;
end $function$;

CREATE OR REPLACE FUNCTION public._caller_node()
 RETURNS worker_nodes
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare me text := public._calling_role(); n public.worker_nodes;
begin
  if not pg_has_role(me, 'sync_worker', 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into n from public.worker_nodes where db_role = me;
  if not found then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  return n;
end $function$;

CREATE OR REPLACE FUNCTION public.ai_copy_begin(p_job uuid, p_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); r public.ai_requests; facts jsonb;
begin
  if j.kind <> 'ai_copy' then raise exception 'wrong_provider' using errcode = '42501'; end if;
  select * into r from public.ai_requests where job_id = j.id for update;
  if not found then return jsonb_build_object('state', 'gone'); end if;
  if r.status = 'sent' then return jsonb_build_object('state', 'already_sent'); end if;
  if r.status <> 'reserved' then return jsonb_build_object('state', 'gone'); end if;
  if not exists (select 1 from public.pipeline_items where workspace_id = r.workspace_id and provider = r.provider and supplier_product_id = r.supplier_product_id) then
    return jsonb_build_object('state', 'gone');
  end if;
  facts := public._ai_copy_facts(r.workspace_id, r.provider, r.supplier_product_id);
  if facts is null then return jsonb_build_object('state', 'gone'); end if;
  update public.ai_requests set status = 'sent', sent_at = now(), facts_hash = md5(facts::text) where id = r.id;
  return jsonb_build_object('state', 'go', 'facts', facts);
end $function$;

drop function public.ai_copy_drafts(uuid);

CREATE FUNCTION public.ai_copy_drafts(p_workspace uuid)
 RETURNS TABLE(provider text, supplier_product_id text, request_id uuid, content jsonb, flags jsonb, model text, in_exports boolean, stale boolean, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select d.provider, d.supplier_product_id, d.request_id, d.content, d.flags, d.model, d.in_exports,
         d.facts_hash is distinct from md5(public._ai_copy_facts(d.workspace_id, d.provider, d.supplier_product_id)::text), d.created_at
    from public.ai_drafts d
    join public.pipeline_items i on i.workspace_id = d.workspace_id and i.provider = d.provider and i.supplier_product_id = d.supplier_product_id
   where d.workspace_id = p_workspace
$function$;

revoke all on function public.ai_copy_drafts(uuid) from public, anon, authenticated, service_role;
grant execute on function public.ai_copy_drafts(uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.ai_copy_finish(p_job uuid, p_token uuid, p_outcome text, p_input_tokens integer, p_output_tokens integer, p_model text, p_content jsonb, p_flags jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs; r public.ai_requests; kept boolean := false; tin int; tout int; mdl text;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null or j.kind <> 'ai_copy' then return false; end if;
  select * into r from public.ai_requests where job_id = j.id and status = 'sent' for update;
  if not found then return false; end if;
  tin := least(greatest(coalesce(p_input_tokens, 0), 0), 10000000);
  tout := least(greatest(coalesce(p_output_tokens, 0), 0), 10000000);
  mdl := left(coalesce(p_model, ''), 80);
  if p_content is not null and not j.cancel_requested
     and exists (select 1 from public.pipeline_items where workspace_id = r.workspace_id and provider = r.provider and supplier_product_id = r.supplier_product_id) then
    insert into public.ai_drafts (workspace_id, provider, supplier_product_id, request_id, content, flags, model, facts_hash)
    values (r.workspace_id, r.provider, r.supplier_product_id, r.id, p_content, coalesce(p_flags, '[]'::jsonb), mdl, r.facts_hash)
    on conflict (workspace_id, provider, supplier_product_id) do update
      set request_id = excluded.request_id, content = excluded.content, flags = excluded.flags, model = excluded.model,
          facts_hash = excluded.facts_hash, in_exports = false, accepted_by = null, accepted_at = null, created_at = now();
    kept := true;
  end if;
  update public.ai_requests
     set status = case when kept then 'done' else 'failed' end,
         input_tokens = tin, output_tokens = tout, model = mdl, charged_micro = tin * 2::bigint + tout * 10::bigint,
         outcome = case when p_outcome ~ '^[A-Za-z0-9_.-]{1,40}$' then p_outcome else 'error' end,
         finished_at = now()
   where id = r.id;
  if kept then
    perform public._job_event(j, 'copy_written', 'info', 'workspace', 'Claude wrote a listing draft', jsonb_build_object('pid', r.supplier_product_id));
  end if;
  return true;
end $function$;

drop function public.ai_copy_request(uuid, text);

CREATE FUNCTION public.ai_copy_request(p_workspace uuid, p_provider text, p_pid text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare rid uuid; jid uuid; cid uuid; spent bigint;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  -- one request at a time per workspace, so two tabs cannot both fit under the limit
  perform pg_advisory_xact_lock(hashtextextended('ai_copy:' || p_workspace::text, 0));

  select id into rid from public.ai_requests where workspace_id = p_workspace and provider = p_provider and supplier_product_id = p_pid and status in ('reserved','sent');
  if found then return rid; end if;                                                  -- already being written: nothing new to pay for

  if not exists (select 1 from public.pipeline_items i join public.catalog_products p on p.workspace_id = i.workspace_id and p.provider = i.provider and p.supplier_product_id = i.supplier_product_id
                  where i.workspace_id = p_workspace and i.provider = p_provider and i.supplier_product_id = p_pid and p.hydrated_at is not null and p.availability = 'active') then
    raise exception 'product_unavailable' using errcode = '55000';
  end if;
  select id into cid from public.connections
   where workspace_id = p_workspace and provider = 'anthropic' and status = 'active' order by connected_at desc nulls last limit 1;
  if cid is null then raise exception 'ai_not_connected' using errcode = '55000'; end if;

  if (select count(*) from public.ai_requests where workspace_id = p_workspace and status <> 'cancelled'
         and created_at > now() - interval '1 hour') >= public._ai_hour_cap() then
    raise exception 'ai_hour_cap' using errcode = '54000';
  end if;
  select coalesce(sum(case when status in ('reserved','sent') then reserved_micro else charged_micro end), 0) into spent
    from public.ai_requests where workspace_id = p_workspace and created_at >= public._ai_month_start();
  if spent + public._ai_reserve_micro() > public._ai_limit_cents(p_workspace)::bigint * 10000 then
    raise exception 'ai_month_limit' using errcode = '54000';
  end if;

  insert into public.ai_requests (workspace_id, connection_id, provider, supplier_product_id, requested_by, reserved_micro)
  values (p_workspace, cid, p_provider, p_pid, auth.uid(), public._ai_reserve_micro()) returning id into rid;
  -- one attempt: the engine never sends the same request twice
  insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, max_attempts, requested_by, idempotency_key)
  values (p_workspace, cid, 'ai_copy', 'user', 20, jsonb_build_object('provider', p_provider, 'product_id', p_pid), 1, auth.uid(), 'ai:' || rid) returning id into jid;
  update public.ai_requests set job_id = jid where id = rid;
  return rid;
end $function$;

revoke all on function public.ai_copy_request(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.ai_copy_request(uuid, text, text) to authenticated;

drop function public.ai_draft_use(uuid, text, uuid, boolean);

CREATE FUNCTION public.ai_draft_use(p_workspace uuid, p_provider text, p_pid text, p_request uuid, p_use boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare d public.ai_drafts;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into d from public.ai_drafts where workspace_id = p_workspace and provider = p_provider and supplier_product_id = p_pid for update;
  -- the person approves the text they saw, not whatever replaced it since
  if not found or d.request_id is distinct from p_request then raise exception 'draft_changed' using errcode = '55000'; end if;
  if coalesce(p_use, false) then
    if jsonb_array_length(d.flags) > 0 then raise exception 'draft_flagged' using errcode = '55000'; end if;
    if d.facts_hash is distinct from md5(public._ai_copy_facts(p_workspace, p_provider, p_pid)::text) then
      raise exception 'draft_stale' using errcode = '55000';
    end if;
    update public.ai_drafts set in_exports = true, accepted_by = auth.uid(), accepted_at = now() where workspace_id = p_workspace and provider = p_provider and supplier_product_id = p_pid;
  else
    update public.ai_drafts set in_exports = false, accepted_by = null, accepted_at = null where workspace_id = p_workspace and provider = p_provider and supplier_product_id = p_pid;
  end if;
end $function$;

revoke all on function public.ai_draft_use(uuid, text, text, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.ai_draft_use(uuid, text, text, uuid, boolean) to authenticated;

drop function public.budget_breakdown(uuid);

CREATE FUNCTION public.budget_breakdown(p_workspace uuid, p_provider text)
 RETURNS TABLE(period_key text, kind text, points integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select l.period_key, coalesce(j.kind, 'other'), sum(l.delta)::int
    from public.budget_ledger l
    left join public.sync_jobs j on j.id = l.job_id
   where l.workspace_id = p_workspace and l.pool = p_provider and l.kind in ('reserve','settle','refund')
     and l.period_key >= to_char((now() at time zone 'utc') - interval '29 days', 'YYYY-MM-DD')
   group by 1, 2
  having sum(l.delta) <> 0
   order by 1 desc, 3 desc
$function$;

revoke all on function public.budget_breakdown(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.budget_breakdown(uuid, text) to authenticated;

drop function public.budget_override(uuid, integer, text, timestamp with time zone);

CREATE FUNCTION public.budget_override(p_workspace uuid, p_provider text, p_pct integer, p_reason text DEFAULT NULL::text, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.connections; pk text := public._budget_period_key(); why text := btrim(coalesce(p_reason, ''));
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_platform_admin() then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if not public._is_supplier(p_provider) then raise exception 'invalid override' using errcode = '22023'; end if;
  perform 1 from public.workspaces where id = p_workspace for no key update;
  if not found then raise exception 'no such workspace' using errcode = '22023'; end if;
  if p_pct is null then
    delete from public.budget_overrides where workspace_id = p_workspace and pool = p_provider;
    if not found then return; end if;
  else
    if p_pct not between 61 and 80 then raise exception 'invalid override' using errcode = '22023'; end if;
    if char_length(why) not between 5 and 200 then raise exception 'a reason is required' using errcode = '22023'; end if;
    if p_expires_at is null or p_expires_at <= now() or p_expires_at > now() + interval '90 days' then
      raise exception 'an expiry within 90 days is required' using errcode = '22023';
    end if;
    insert into public.budget_overrides (workspace_id, pool, pct, reason, set_by, expires_at) values (p_workspace, p_provider, p_pct, why, auth.uid(), p_expires_at)
      on conflict (workspace_id, pool) do update set pct = excluded.pct, reason = excluded.reason, set_by = excluded.set_by, expires_at = excluded.expires_at, created_at = now();
  end if;
  select * into c from public.connections where workspace_id = p_workspace and provider = p_provider and status <> 'disconnected' limit 1;
  if c.id is not null then
    update public.budget_usage set limit_snapshot = public._budget_limit_for(p_workspace, p_provider, c.points_total, c.max_daily_points_pct), updated_at = now()
     where workspace_id = p_workspace and pool = p_provider and period_key = pk;
  end if;
  -- the reason stays out of the ledger and the member-visible events
  insert into public.budget_ledger (workspace_id, pool, period_key, kind, delta, meta)
  values (p_workspace, p_provider, pk, 'override', 0, jsonb_build_object('pct', p_pct, 'until', p_expires_at, 'by', auth.uid()));
  perform public._emit_event(p_workspace, c.id, auth.uid(), 'budget_override', 'warn', 'admin',
                             case when p_pct is null then 'Staff override of the ' || public._provider_name(p_provider) || ' points share withdrawn' else 'Staff raised the ' || public._provider_name(p_provider) || ' points share to ' || p_pct || ' %' end,
                             case when p_pct is null then '{}'::jsonb else jsonb_build_object('reason', why) end, null);
end $function$;

revoke all on function public.budget_override(uuid, text, integer, text, timestamp with time zone) from public, anon, authenticated, service_role;
grant execute on function public.budget_override(uuid, text, integer, text, timestamp with time zone) to authenticated;

drop function public.budget_receipts(uuid, integer);

CREATE FUNCTION public.budget_receipts(p_workspace uuid, p_provider text, p_limit integer DEFAULT 100)
 RETURNS TABLE(entry_id bigint, at timestamp with time zone, period_key text, job_id uuid, job_kind text, points integer, held integer, status text, pct integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with g as (
    select max(l.id) as entry_id, min(l.created_at) as at, min(l.period_key) as period_key, (array_agg(l.job_id order by l.id))[1] as job_id,
           sum(l.delta)::int as points, coalesce(sum(l.delta) filter (where l.kind = 'reserve'), 0)::int as held,
           case when bool_or(l.kind = 'cap') then 'cap' when bool_or(l.kind = 'override') then 'override'
                when bool_or(l.kind = 'refund') then 'returned' when bool_or(l.kind = 'settle') then 'charged'
                when bool_or(l.kind = 'expire') then 'assumed' else 'held' end as status,
           max((l.meta ->> 'pct')::int) filter (where l.kind in ('cap','override')) as pct
      from public.budget_ledger l
     where l.workspace_id = p_workspace and l.pool = p_provider
       and l.period_key >= to_char((now() at time zone 'utc') - interval '29 days', 'YYYY-MM-DD')
     group by coalesce(l.reservation_id::text, 'e' || l.id::text))
  select g.entry_id, g.at, g.period_key, g.job_id, j.kind, g.points, g.held, g.status, g.pct
    from g left join public.sync_jobs j on j.id = g.job_id
   order by g.entry_id desc
   limit least(greatest(coalesce(p_limit, 100), 1), 200)
$function$;

revoke all on function public.budget_receipts(uuid, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.budget_receipts(uuid, text, integer) to authenticated;

drop function public.budget_set_cap(uuid, integer);

CREATE FUNCTION public.budget_set_cap(p_workspace uuid, p_provider text, p_pct integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare old smallint; c public.connections; pk text := public._budget_period_key();
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_pct is not null and p_pct not between 10 and 60 then raise exception 'invalid cap' using errcode = '22023'; end if;
  if not public._is_supplier(p_provider) then raise exception 'invalid cap' using errcode = '22023'; end if;
  perform 1 from public.workspaces where id = p_workspace for no key update;        -- one limit change at a time per workspace
  select cap_pct into old from public.workspace_budget_caps where workspace_id = p_workspace and pool = p_provider;
  if old is not distinct from p_pct::smallint then return; end if;                  -- nothing to change, nothing to log
  if p_pct is null then
    delete from public.workspace_budget_caps where workspace_id = p_workspace and pool = p_provider;
  else
    insert into public.workspace_budget_caps (workspace_id, pool, cap_pct, set_by) values (p_workspace, p_provider, p_pct, auth.uid())
      on conflict (workspace_id, pool) do update set cap_pct = excluded.cap_pct, set_by = excluded.set_by, set_at = now();
  end if;
  select * into c from public.connections where workspace_id = p_workspace and provider = p_provider and status <> 'disconnected' limit 1;
  if c.id is not null then                                                          -- waits for a reservation in progress
    update public.budget_usage set limit_snapshot = public._budget_limit_for(p_workspace, p_provider, c.points_total, c.max_daily_points_pct), updated_at = now()
     where workspace_id = p_workspace and pool = p_provider and period_key = pk;
  end if;
  insert into public.budget_ledger (workspace_id, pool, period_key, kind, delta, meta)
  values (p_workspace, p_provider, pk, 'cap', 0, jsonb_build_object('pct', p_pct, 'by', auth.uid()));
  perform public._emit_event(p_workspace, c.id, auth.uid(), 'budget_cap_set', 'info', 'workspace',
                             case when p_pct is null then 'Own ' || public._provider_name(p_provider) || ' points cap removed' else 'Own ' || public._provider_name(p_provider) || ' points cap set to ' || p_pct || ' %' end, '{}'::jsonb, null);
end $function$;

revoke all on function public.budget_set_cap(uuid, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.budget_set_cap(uuid, text, integer) to authenticated;

drop function public.budget_status(uuid);

CREATE FUNCTION public.budget_status(p_workspace uuid, p_provider text)
 RETURNS TABLE(period_key text, used integer, reserved integer, "limit" integer, remaining integer, resets_at timestamp with time zone, share_pct smallint, ceiling_pct smallint, cap_pct smallint, override_until timestamp with time zone, supplier_total integer, supplier_remaining integer, supplier_used_today integer, supplier_seen_at timestamp with time zone, reserve_points integer, floor_room integer, state text, blocked_by text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare u public.budget_usage; c public.connections; pk text := public._budget_period_key(); base smallint; room int; share_left int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace) then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into u from public.budget_usage b where b.workspace_id = p_workspace and b.pool = p_provider and b.period_key = pk;
  select * into c from public.connections x where x.workspace_id = p_workspace and x.provider = p_provider and x.status <> 'disconnected' limit 1;
  base := coalesce(c.max_daily_points_pct, 60);
  period_key := pk; used := coalesce(u.used, 0); reserved := coalesce(u.reserved, 0); resets_at := public._budget_resets_at();
  ceiling_pct := public._budget_ceiling(p_workspace, p_provider, base);
  share_pct := public._budget_share(p_workspace, p_provider, base);
  select w.cap_pct into cap_pct from public.workspace_budget_caps w where w.workspace_id = p_workspace and w.pool = p_provider;
  select o.expires_at into override_until from public.budget_overrides o where o.workspace_id = p_workspace and o.pool = p_provider and o.expires_at > now();
  if c.id is null then
    "limit" := coalesce(u.limit_snapshot, 0); remaining := 0; state := 'none';
    return next; return;
  end if;
  "limit" := public._budget_limit(p_provider, c.points_total, share_pct);
  supplier_total := c.points_total; supplier_remaining := c.points_remaining; supplier_used_today := c.points_used_today; supplier_seen_at := c.points_seen_at;
  reserve_points := public._budget_reserve_points(p_provider, c.points_total);
  room := public._budget_floor_room(p_workspace, p_provider);
  share_left := greatest("limit" - used - reserved, 0);
  floor_room := case when room is null then null else greatest(room - reserved, 0) end;
  remaining := least(share_left, floor_room);                                  -- least() ignores a null floor_room
  state := case when remaining < public._product_cost(p_provider) then 'blocked'                             -- 10 = the cheapest paid call
                when remaining < public._page_cost(p_provider) or (used + reserved)::bigint * 100 >= "limit"::bigint * 80 then 'warning'
                else 'ok' end;
  blocked_by := case when remaining >= public._page_cost(p_provider) then null when floor_room is not null and floor_room < share_left then 'reserve' else 'share' end;
  return next;
end $function$;

revoke all on function public.budget_status(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.budget_status(uuid, text) to authenticated;

drop function public.catalog_selection_set(uuid, text, boolean);

CREATE FUNCTION public.catalog_selection_set(p_workspace uuid, p_provider text, p_pid text, p_selected boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_provider is null or p_pid is null or p_pid !~ '^[A-Za-z0-9_-]{1,64}$' or p_selected is null then raise exception 'invalid params' using errcode = '22023'; end if;
  if p_selected then
    if not exists (select 1 from public.catalog_products where workspace_id = p_workspace and provider = p_provider and supplier_product_id = p_pid) then raise exception 'invalid params' using errcode = '22023'; end if;
    perform 1 from public.workspaces where id = p_workspace for update;                                           -- serialises the cap check
    if not exists (select 1 from public.catalog_selections where workspace_id = p_workspace and provider = p_provider and supplier_product_id = p_pid)
       and (select count(*) from public.catalog_selections where workspace_id = p_workspace) >= 200 then
      raise exception 'selection_full' using errcode = '54000';
    end if;
    insert into public.catalog_selections (workspace_id, provider, supplier_product_id, selected_by) values (p_workspace, p_provider, p_pid, auth.uid()) on conflict do nothing;
  else
    delete from public.catalog_selections where workspace_id = p_workspace and provider = p_provider and supplier_product_id = p_pid;
  end if;
  return p_selected;
end $function$;

revoke all on function public.catalog_selection_set(uuid, text, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.catalog_selection_set(uuid, text, text, boolean) to authenticated;

drop function public.catalog_track_set(uuid, text[], boolean);

CREATE FUNCTION public.catalog_track_set(p_workspace uuid, p_provider text, p_pids text[], p_tracked boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare pids text[]; current int; adding int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_provider is null or p_tracked is null or p_pids is null or cardinality(p_pids) = 0 or cardinality(p_pids) > 100 then raise exception 'invalid params' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_pids) p where p is null or p !~ '^[A-Za-z0-9_-]{1,64}$') then raise exception 'invalid params' using errcode = '22023'; end if;
  select array_agg(distinct p) into pids from unnest(p_pids) p;
  perform 1 from public.workspaces where id = p_workspace for update;                                              -- serialises the cap check
  if p_tracked then
    if exists (select 1 from unnest(pids) p where not exists (select 1 from public.catalog_products cp where cp.workspace_id = p_workspace and cp.provider = p_provider and cp.supplier_product_id = p)) then
      raise exception 'invalid params' using errcode = '22023';
    end if;
    select count(*) into current from public.catalog_tracked where workspace_id = p_workspace and active;
    select count(*) into adding from unnest(pids) p
     where not exists (select 1 from public.catalog_tracked t where t.workspace_id = p_workspace and t.provider = p_provider and t.supplier_product_id = p and t.active);
    if current + adding > 200 then raise exception 'tracking_full' using errcode = '54000'; end if;
    insert into public.catalog_tracked (workspace_id, provider, supplier_product_id, tracked_by)
    select p_workspace, p_provider, p, auth.uid() from unnest(pids) p
    on conflict (workspace_id, provider, supplier_product_id) do update set active = true, tracked_by = excluded.tracked_by, refresh_attempted_at = null;
  else
    delete from public.catalog_tracked where workspace_id = p_workspace and provider = p_provider and supplier_product_id = any(pids) and not subscribed;
    update public.catalog_tracked set active = false where workspace_id = p_workspace and provider = p_provider and supplier_product_id = any(pids) and subscribed;
    delete from public.webhook_hints where workspace_id = p_workspace and provider = p_provider and supplier_product_id = any(pids);
  end if;
  select count(*)::int into current from public.catalog_tracked where workspace_id = p_workspace and active;
  return current;
end $function$;

revoke all on function public.catalog_track_set(uuid, text, text[], boolean) from public, anon, authenticated, service_role;
grant execute on function public.catalog_track_set(uuid, text, text[], boolean) to authenticated;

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
    select sj.id, sj.connection_id, sj.workspace_id, sj.kind, sj.params, sj."cursor", sj.attempts, c.provider, pr.kind as provider_kind
      from public.sync_jobs sj
      join public.connections c on c.id = sj.connection_id
      join public.connection_private p on p.connection_id = sj.connection_id
      join public.providers pr on pr.key = c.provider
     where sj.status = 'queued' and sj.run_after <= now()
       and c.status not in ('pending','suspended','invalid_credentials','disconnecting','disconnected')
       and (p.worker_node_id = n.id
            or (p.worker_node_id is null and n.status = 'online'
                and ((pr.kind = 'ai' and sj.kind in ('validate','ai_copy'))
                     or (sj.kind = 'validate' and n.assigned_accounts < n.capacity_accounts))))
     order by sj.priority, sj.run_after, sj.created_at
       for update of sj skip locked
     limit 20
  loop
    -- serialise claimers per connection; if somebody else is mid-claim for this connection, move on
    select * into cp from public.connection_private where connection_id = j.connection_id for update skip locked;
    if not found then continue; end if;
    if exists (select 1 from public.sync_jobs r where r.connection_id = j.connection_id and r.status = 'running') then continue; end if;

    if cp.worker_node_id is null then
      if n.status <> 'online' then continue; end if;
      if j.provider_kind = 'supplier' then
        if j.kind <> 'validate' then continue; end if;
        update public.worker_nodes set assigned_accounts = assigned_accounts + 1
         where id = n.id and assigned_accounts < capacity_accounts;                  -- atomic capacity check
        if not found then continue; end if;
        update public.connection_private set worker_node_id = n.id where connection_id = j.connection_id;
      elsif j.kind not in ('validate','ai_copy') then
        continue;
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
                        j.params || jsonb_build_object('_provider', j.provider),
                        j."cursor", j.attempts, lease;
    return;
  end loop;
  return;                                                                             -- nothing eligible
end $function$;

CREATE OR REPLACE FUNCTION public.connection_assign_node(p_connection uuid, p_node uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare me text := public._calling_role(); n public.worker_nodes; cur uuid;
begin
  if not pg_has_role(me, 'sync_worker', 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into n from public.worker_nodes where id = p_node and db_role = me;       -- a node can only assign to itself
  if not found then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if not exists (select 1 from public.connections where id = p_connection and public._is_supplier(provider)) then
    raise exception 'wrong_provider' using errcode = '42501';
  end if;
  select worker_node_id into cur from public.connection_private where connection_id = p_connection for update;
  if cur = p_node then return; end if;
  if cur is not null then raise exception 'already assigned' using errcode = '55000'; end if;
  update public.worker_nodes set assigned_accounts = assigned_accounts + 1 where id = p_node and assigned_accounts < capacity_accounts;   -- atomic capacity check
  if not found then raise exception 'node_full' using errcode = '53400'; end if;
  update public.connection_private set worker_node_id = p_node where connection_id = p_connection;
end $function$;

drop function public.connection_connect(uuid, text, text, smallint, text);

CREATE FUNCTION public.connection_connect(p_workspace uuid, p_provider text, p_label text, p_account_level smallint, p_secret text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare cid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if not exists (select 1 from public.providers where key = p_provider) then raise exception 'provider not available' using errcode = '22023'; end if;
  cid := public.connection_create(p_workspace, p_provider, p_label, case when public._is_supplier(p_provider) then p_account_level else 1::smallint end);
  perform public.connection_store_secret(cid, p_secret);
  return cid;
end
$function$;

revoke all on function public.connection_connect(uuid, text, text, smallint, text) from public, anon, authenticated, service_role;
grant execute on function public.connection_connect(uuid, text, text, smallint, text) to authenticated;

drop function public.connection_create(uuid, text, text, smallint);

CREATE FUNCTION public.connection_create(p_workspace uuid, p_provider text, p_label text, p_account_level smallint DEFAULT 1)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare cid uuid; pr public.providers; lvl smallint := coalesce(p_account_level, 1);
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'admin') then
    raise exception 'insufficient privilege' using errcode = '42501';
  end if;
  select * into pr from public.providers where key = p_provider;
  if not found then raise exception 'invalid provider' using errcode = '22023'; end if;
  if p_label is null or char_length(trim(p_label)) not between 1 and 60 then raise exception 'invalid label' using errcode = '22023'; end if;
  begin
    insert into public.connections (workspace_id, provider, label, account_level, qps_limit, connected_by)
    values (p_workspace, p_provider, trim(p_label), lvl,
            coalesce(pr.qps_by_level[lvl], pr.qps_by_level[cardinality(pr.qps_by_level)]), auth.uid())
    returning id into cid;
  exception when unique_violation then
    raise exception 'connection_conflict' using errcode = '23505';   -- generic: never says where/why
  end;
  insert into public.connection_private (connection_id, workspace_id) values (cid, p_workspace);
  perform public._emit_event(p_workspace, cid, auth.uid(), 'connect_requested', 'info', 'admin', 'Connection created', jsonb_build_object('provider', p_provider), null);
  return cid;
end
$function$;

revoke all on function public.connection_create(uuid, text, text, smallint) from public, anon, authenticated, service_role;
grant execute on function public.connection_create(uuid, text, text, smallint) to authenticated;

CREATE OR REPLACE FUNCTION public.connection_purge(p_connection uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare me text := public._calling_role(); c public.connections; node uuid;
begin
  if not pg_has_role(me, 'sync_worker', 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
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
end $function$;

CREATE OR REPLACE FUNCTION public.connection_read_secret(p_connection uuid, p_kind text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare me text := public._calling_role(); s text; c public.connections;
begin
  if not pg_has_role(me, 'sync_worker', 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select cn.* into c from public.connections cn
    join public.connection_private p on p.connection_id = cn.id
    join public.worker_nodes n on n.id = p.worker_node_id
   where cn.id = p_connection and n.db_role = me and public._is_supplier(cn.provider);             -- node-bound
  if not found then raise exception 'not_assigned' using errcode = '42501'; end if;
  select d.decrypted_secret into s
    from public.connection_secrets cs join vault.decrypted_secrets d on d.id = cs.vault_secret_id
   where cs.connection_id = p_connection and cs.kind = p_kind;
  if s is null then raise exception 'no_secret' using errcode = 'P0002'; end if;
  perform public._emit_event(c.workspace_id, c.id, null, 'secret_read', 'info', 'admin', 'Credential read by sync engine', jsonb_build_object('kind', p_kind, 'node', me), null);
  return s;
end $function$;

CREATE OR REPLACE FUNCTION public.connection_reopen(p_job uuid, p_token uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  update public.connections c set status = 'active', status_code = null, status_message = null, last_success_at = now()
   where c.id = j.connection_id and c.status = 'waiting_capacity' and c.last_validated_at is not null
     and exists (select 1 from public.connection_secrets s where s.connection_id = c.id and s.kind = 'api_key'
                    and c.last_validated_at >= coalesce(s.rotated_at, s.created_at));
  if found then
    perform public._job_event(j, 'connection_recovered', 'info', 'workspace', public._provider_name(public._connection_provider(j.connection_id)) || ' allowed access again', jsonb_build_object('status', 'active'));
    return true;
  end if;
  return exists (select 1 from public.connections where id = j.connection_id and status = 'active');
end $function$;

CREATE OR REPLACE FUNCTION public.connection_secrets_webhook_off()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare ws uuid; prov text;
begin
  -- on a cascading delete the connection row is already gone: the update matches nothing and nothing else happens
  update public.connections set webhook_state = 'off' where id = old.connection_id and webhook_state <> 'off' returning workspace_id, provider into ws, prov;
  if ws is not null then
    perform public._webhook_reset(ws, old.connection_id);
    perform public._emit_event(ws, old.connection_id, null, 'webhook_disabled', 'warn', 'workspace',
                               public._provider_name(prov) || ' change alerts turned off here because the stored key was replaced or removed',
                               jsonb_build_object('reason', 'key_changed'), null);
  end if;
  return old;
end $function$;

CREATE OR REPLACE FUNCTION public.connection_set_fingerprint(p_job uuid, p_token uuid, p_fingerprint text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$' then raise exception 'invalid fingerprint' using errcode = '22023'; end if;
  begin
    update public.connection_private set account_fingerprint = p_fingerprint where connection_id = j.connection_id;
  exception when unique_violation then
    update public.connections set status = 'error', status_code = 'connection_conflict', last_error_at = now(),
           status_message = 'This ' || public._provider_name(public._connection_provider(j.connection_id)) || ' account cannot be connected to this workspace.'
     where id = j.connection_id and status not in ('disconnecting','disconnected');
    perform public._job_event(j, 'connection_conflict', 'error', 'workspace', 'This ' || public._provider_name(public._connection_provider(j.connection_id)) || ' account cannot be connected to this workspace.', jsonb_build_object('code', 'connection_conflict'));
    return false;
  end;
  return true;
end $function$;

CREATE OR REPLACE FUNCTION public.connection_set_refresh(p_connection uuid, p_hours smallint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.connections;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into c from public.connections where id = p_connection for update;
  if not found or not public.is_member(c.workspace_id, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if not public._is_supplier(c.provider) then raise exception 'invalid params' using errcode = '22023'; end if;
  if p_hours is not null and p_hours not in (6,12,24,48,168) then raise exception 'invalid params' using errcode = '22023'; end if;
  if c.status in ('disconnected','disconnecting') or (p_hours is not null and c.status <> 'active') then
    raise exception 'connection_not_active' using errcode = '55000';
  end if;
  update public.connections set refresh_every_hours = p_hours, refresh_failures = 0, refresh_paused_reason = null,
         refresh_wait_until = null, refresh_wait_count = 0, refresh_wait_reason = null where id = c.id;
  if p_hours is null then
    update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = c.id and kind = 'refresh' and status = 'queued';
  end if;
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'refresh_schedule_set', 'info', 'workspace',
                             case when p_hours is null then 'Automatic updates turned off' else 'Automatic updates scheduled' end,
                             jsonb_build_object('count', coalesce(p_hours, 0)), null);
end $function$;

CREATE OR REPLACE FUNCTION public.connection_set_webhooks(p_connection uuid, p_enabled boolean)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.connections; st text; nm text;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into c from public.connections where id = p_connection for update;
  if not found or not public.is_member(c.workspace_id, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if not exists (select 1 from public.providers pr where pr.key = c.provider and pr.change_alerts) or p_enabled is null then raise exception 'invalid params' using errcode = '22023'; end if;
  nm := public._provider_name(c.provider);
  if c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;

  if p_enabled then
    if c.webhook_state in ('pending','on') then return c.webhook_state; end if;
    if not exists (select 1 from public.connection_secrets where connection_id = c.id and kind = 'webhook_key') then
      raise exception 'no_secret' using errcode = '55000';
    end if;
    if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = 'webhook_sync' and trigger = 'user' and created_at > now() - interval '10 seconds') then
      raise exception 'too_soon' using errcode = '54000';
    end if;
    st := 'pending';
  else
    if c.webhook_state in ('off','disabling') then return c.webhook_state; end if;
    -- nothing was registered with the supplier yet and nobody is registering right now: nothing to undo there
    if c.webhook_state = 'closed' or (c.webhook_state = 'pending'
        and not exists (select 1 from public.sync_jobs where connection_id = c.id and kind = 'webhook_sync' and status = 'running')) then
      st := 'off';
    else
      st := 'disabling';
    end if;
  end if;

  update public.connections set webhook_state = st where id = c.id;
  if st = 'off' then
    update public.sync_jobs set status = 'cancelled', finished_at = now() where connection_id = c.id and kind = 'webhook_sync' and status = 'queued';
    perform public._webhook_reset(c.workspace_id, c.id);
  else
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, title, requested_by)
    values (c.workspace_id, c.id, 'webhook_sync', 'user', 40, nm || ' change alerts', auth.uid())
    on conflict do nothing;
  end if;
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), case when p_enabled then 'webhook_enable_requested' else 'webhook_disable_requested' end,
                             'info', 'workspace', case when p_enabled then nm || ' change alerts requested' else nm || ' change alerts being turned off' end,
                             jsonb_build_object('to', st), null);
  return st;
end $function$;

CREATE OR REPLACE FUNCTION public.connection_store_derived(p_connection uuid, p_kind text, p_secret text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare me text := public._calling_role(); c public.connections; old_id uuid; new_id uuid; ver int;
begin
  if not pg_has_role(me, 'sync_worker', 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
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
end $function$;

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
  if exists (select 1 from public.providers pr where pr.key = c.provider
              and ((pr.secret_pattern is not null and p_secret !~ pr.secret_pattern)
                or (pr.secret_forbidden is not null and p_secret ~* pr.secret_forbidden))) then
    raise exception 'wrong_key_type' using errcode = '22023';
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
end $function$;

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
  if public._is_supplier(new.provider) then
    perform public._webhook_reset(new.workspace_id, new.id);
    update public.saved_searches set every_hours = null, next_run_at = null, failures = 0, paused_reason = null, skipped_at = null
     where workspace_id = new.workspace_id and provider = new.provider;
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.discovery_commit_page(p_job uuid, p_token uuid, p_page integer, p_pages_planned integer, p_points integer, p_rows jsonb)
 RETURNS TABLE(inserted integer, updated integer, unchanged integer, rejected integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  j public.sync_jobs := public._job_for_state(p_job, p_token);
  e jsonb; pid text; ttl text; sku text; spu text; cat text; catpath text; img text; pmin numeric; pmax numeric; npr numeric; disc numeric; sup text;
  prov text; lc int; dc text; dm text[]; dmin smallint; dmax smallint; vid boolean; st text; h text; was_insert boolean;
begin
  if j.kind not in ('discovery','saved_search') then raise exception 'invalid job kind' using errcode = '22023'; end if;
  if p_page is null or p_page not between 1 and 1000 then raise exception 'invalid page' using errcode = '22023'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 100 then raise exception 'invalid rows' using errcode = '22023'; end if;
  if not exists (select 1 from public.connections where id = j.connection_id and status = 'active') then raise exception 'connection_unavailable' using errcode = 'LEASE'; end if;
  prov := public._connection_provider(j.connection_id);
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
      st   := left(nullif(btrim(coalesce(e ->> 'status', '')), ''), 8);
      dc   := left(nullif(btrim(coalesce(e ->> 'deliveryCycle', '')), ''), 20);
      dm   := regexp_match(coalesce(dc, ''), '^\s*(\d{1,3})\s*(?:-\s*(\d{1,3}))?\s*$');
      dmin := case when dm is null then null else dm[1]::smallint end;
      dmax := case when dm is null then null else coalesce(dm[2], dm[1])::smallint end;
      -- identity of the CONTENT (not of the job or the time): unchanged rows are not rewritten
      h := encode(sha256(convert_to(concat_ws(E'\x1f', ttl, sku, spu, cat, catpath, sup, coalesce(img, ''), coalesce(pmin::text, ''), coalesce(pmax::text, ''),
                                              coalesce(npr::text, ''), coalesce(disc::text, ''), coalesce(lc::text, ''), coalesce(dc, ''), coalesce(vid::text, ''), coalesce(st, '')), 'utf8')), 'hex');
      was_insert := null;
      insert into public.catalog_products as cp (workspace_id, connection_id, provider, supplier_product_id, sku, spu, title, category_id, category_path, main_image, sell_price_min, sell_price_max,
                                                 now_price, discount_rate, supplier_name, listed_count, delivery_cycle, delivery_min, delivery_max, is_video, supplier_status,
                                                 raw_hash, first_seen_job, last_seen_job)
      values (j.workspace_id, j.connection_id, prov, pid, nullif(sku, ''), nullif(spu, ''), ttl, nullif(cat, ''), nullif(catpath, ''), img, pmin, pmax, npr, disc, nullif(sup, ''), lc,
              dc, dmin, dmax, vid, st, h, j.id, j.id)
      on conflict (workspace_id, provider, supplier_product_id) do update
        set connection_id = excluded.connection_id, sku = excluded.sku, spu = excluded.spu, title = excluded.title, category_id = excluded.category_id,
            category_path = excluded.category_path, main_image = excluded.main_image, sell_price_min = excluded.sell_price_min, sell_price_max = excluded.sell_price_max,
            now_price = excluded.now_price, discount_rate = excluded.discount_rate, supplier_name = excluded.supplier_name, listed_count = excluded.listed_count,
            delivery_cycle = excluded.delivery_cycle, delivery_min = excluded.delivery_min, delivery_max = excluded.delivery_max, is_video = excluded.is_video,
            supplier_status = excluded.supplier_status, raw_hash = excluded.raw_hash, last_seen_job = excluded.last_seen_job, list_synced_at = now(),
            availability = 'active', archived_at = null
        where cp.raw_hash is distinct from excluded.raw_hash
      returning (xmax = 0) into was_insert;
      if not found then
        update public.catalog_products set list_synced_at = now(), last_seen_job = j.id, connection_id = j.connection_id
         where workspace_id = j.workspace_id and provider = prov and supplier_product_id = pid;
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
end $function$;

CREATE OR REPLACE FUNCTION public.dismiss_failed_items(p_workspace uuid, p_items bigint[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare idents text[];
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_items is null or cardinality(p_items) not between 1 and 500 then raise exception 'invalid params' using errcode = '22023'; end if;
  select array_agg(f.ident) into idents from public._open_failures(p_workspace) f where f.item_id = any(p_items);
  if idents is null then return 0; end if;
  update public.sync_job_items i set status = 'dismissed'
    from public.sync_jobs j join public.connections cn on cn.id = j.connection_id
   where j.id = i.job_id and i.workspace_id = p_workspace and i.status in ('failed','dead','retried')
     and (case when i.item_key like 'page:%' then i.item_key || '|' || md5((j.params - 'pages')::text) else i.item_key end || '|' || cn.provider) = any(idents);
  perform public._emit_event(p_workspace, null, auth.uid(), 'failed_items_dismissed', 'info', 'workspace', 'Failed items dismissed',
                             jsonb_build_object('count', cardinality(idents)), null);
  return cardinality(idents);
end $function$;

CREATE OR REPLACE FUNCTION public.emit_integration_event(p_connection uuid, p_kind text, p_severity text, p_visibility text, p_message text, p_meta jsonb DEFAULT '{}'::jsonb, p_request_id text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare me text := public._calling_role(); c public.connections;
begin
  if not pg_has_role(me, 'sync_worker', 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select cn.* into c from public.connections cn
    join public.connection_private p on p.connection_id = cn.id
    join public.worker_nodes n on n.id = p.worker_node_id
   where cn.id = p_connection and n.db_role = me;
  if not found then raise exception 'not_assigned' using errcode = '42501'; end if;
  perform public._emit_event(c.workspace_id, c.id, null, p_kind, p_severity, p_visibility, p_message, p_meta, p_request_id);
end $function$;

CREATE OR REPLACE FUNCTION public.enqueue_discovery(p_connection uuid, p_params jsonb, p_idempotency_key text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.connections; prm jsonb; existing uuid; jid uuid; ttl text;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into c from public.connections where id = p_connection for update;                  -- serialises concurrent enqueues
  if not found or not public.is_member(c.workspace_id, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if not public._is_supplier(c.provider) or c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;
  prm := public._discovery_params(p_params);
  if p_idempotency_key is not null and char_length(p_idempotency_key) > 120 then raise exception 'invalid params' using errcode = '22023'; end if;

  select id into existing from public.sync_jobs where connection_id = c.id and kind = 'discovery' and status in ('queued','running') order by created_at limit 1;
  if existing is not null then return existing; end if;                                          -- a double click is one run

  if public._budget_remaining(c.workspace_id, c.provider, c.points_total, c.max_daily_points_pct) < public._page_cost(c.provider) then
    raise exception 'budget_exceeded' using errcode = '53400';
  end if;

  ttl := left(case when prm ? 'keyWord' then 'Search: ' || (prm ->> 'keyWord') else 'Browse ' || public._provider_name(c.provider) || ' listings' end, 120);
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
end $function$;

CREATE OR REPLACE FUNCTION public.enqueue_due_refreshes()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare n public.worker_nodes := public._caller_node(); c record; pids text[]; room int; jid uuid; added int := 0;
begin
  for c in
    select cn.* from public.connections cn join public.connection_private p on p.connection_id = cn.id
     where p.worker_node_id = n.id and public._is_supplier(cn.provider) and cn.status = 'active' and cn.refresh_every_hours is not null
       and (cn.refresh_wait_until is null or cn.refresh_wait_until <= now())
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'refresh' and x.status in ('queued','running'))
  loop
    room := least(public._budget_remaining(c.workspace_id, c.provider, c.points_total, c.max_daily_points_pct) / public._product_cost(c.provider), 25);
    if room < 1 then continue; end if;
    select array_agg(d.supplier_product_id) into pids from (
      select t.supplier_product_id from public.catalog_tracked t
        join public.catalog_products cp on cp.workspace_id = t.workspace_id and cp.provider = t.provider and cp.supplier_product_id = t.supplier_product_id
       where t.workspace_id = c.workspace_id and t.provider = c.provider and t.active and cp.availability <> 'unavailable'
         and (cp.hydrated_at is null or cp.hydrated_at <= now() - make_interval(hours => c.refresh_every_hours))
         and (t.refresh_attempted_at is null or t.refresh_attempted_at <= now() - make_interval(hours => c.refresh_every_hours))
       order by cp.hydrated_at nulls first, t.supplier_product_id
       limit room) d;
    if pids is null then continue; end if;
    jid := null;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned)
    values (c.workspace_id, c.id, 'refresh', 'schedule', 150, jsonb_build_object('pids', to_jsonb(pids)),
            'Scheduled update: ' || cardinality(pids) || case when cardinality(pids) = 1 then ' product' else ' products' end, cardinality(pids))
    on conflict do nothing returning id into jid;
    if jid is null then continue; end if;
    update public.catalog_tracked set refresh_attempted_at = now() where workspace_id = c.workspace_id and provider = c.provider and supplier_product_id = any(pids);
    added := added + 1;
  end loop;
  return added;
end $function$;

CREATE OR REPLACE FUNCTION public.enqueue_due_saved_searches()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  n public.worker_nodes := public._caller_node();
  c record; s public.saved_searches; spent int; avail int; cost int; jid uuid; added int := 0;
  today timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
begin
  for c in
    select cn.* from public.connections cn join public.connection_private p on p.connection_id = cn.id
     where p.worker_node_id = n.id and public._is_supplier(cn.provider) and cn.status = 'active'
       and (cn.refresh_wait_until is null or cn.refresh_wait_until <= now())
       and exists (select 1 from public.saved_searches x where x.workspace_id = cn.workspace_id and x.provider = cn.provider and x.every_hours is not null and x.next_run_at <= now())
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'saved_search' and x.status in ('queued','running'))
  loop
    select coalesce(sum(points_used), 0)::int into spent from public.sync_jobs
     where workspace_id = c.workspace_id and kind = 'saved_search' and created_at >= today
       and connection_id in (select x.id from public.connections x where x.workspace_id = c.workspace_id and x.provider = c.provider);
    avail := least(public._budget_limit_for(c.workspace_id, c.provider, c.points_total, c.max_daily_points_pct) * 30 / 100 - spent,
                   public._budget_remaining(c.workspace_id, c.provider, c.points_total, c.max_daily_points_pct));
    for s in
      select * from public.saved_searches where workspace_id = c.workspace_id and provider = c.provider and every_hours is not null and next_run_at <= now()
       order by next_run_at, created_at, id for update skip locked
    loop
      cost := (s.params ->> 'maxPages')::int * public._page_cost(c.provider);
      if cost > avail then
        if s.skipped_at is null or s.skipped_at < today then
          update public.saved_searches set skipped_at = now() where id = s.id;
          perform public._emit_event(c.workspace_id, c.id, null, 'saved_search_skipped', 'warn', 'workspace',
                                     'A scheduled search is waiting for ' || public._provider_name(c.provider) || ' points', jsonb_build_object('points', cost), null);
        end if;
        continue;
      end if;
      jid := null;
      insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, search_id)
      values (c.workspace_id, c.id, 'saved_search', 'schedule', 150, s.params, left('Scheduled search: ' || s.name, 120), (s.params ->> 'maxPages')::int, s.id)
      on conflict do nothing returning id into jid;
      if jid is null then exit; end if;
      update public.saved_searches set last_run_at = now(), next_run_at = now() + make_interval(hours => s.every_hours), skipped_at = null where id = s.id;
      added := added + 1;
      exit;                                                                                       -- one at a time per connection
    end loop;
  end loop;
  return added;
end $function$;

CREATE OR REPLACE FUNCTION public.enqueue_due_webhook_refreshes(p_window_seconds integer DEFAULT 600)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  n public.worker_nodes := public._caller_node();
  win int := least(greatest(coalesce(p_window_seconds, 600), 0), 3600);
  c record; pids text[]; spent int; avail int; room int; jid uuid; added int := 0;
begin
  delete from public.webhook_inbox where received_at < now() - interval '24 hours';
  delete from public.webhook_hints h where h.first_seen_at < now() - interval '24 hours'
     or not exists (select 1 from public.catalog_tracked t where t.workspace_id = h.workspace_id and t.provider = h.provider and t.supplier_product_id = h.supplier_product_id and t.active);
  for c in
    select cn.* from public.connections cn join public.connection_private p on p.connection_id = cn.id
     where p.worker_node_id = n.id and cn.status = 'active' and cn.webhook_state = 'on'
       and (cn.refresh_wait_until is null or cn.refresh_wait_until <= now())
       and exists (select 1 from public.webhook_hints h where h.connection_id = cn.id and h.first_seen_at <= now() - make_interval(secs => win))
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'webhook_refresh' and x.status in ('queued','running'))
  loop
    select coalesce(sum(points_used), 0)::int into spent from public.sync_jobs
     where workspace_id = c.workspace_id and kind = 'webhook_refresh'
       and connection_id in (select x.id from public.connections x where x.workspace_id = c.workspace_id and x.provider = c.provider)
       and created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc');
    avail := least(public._budget_limit_for(c.workspace_id, c.provider, c.points_total, c.max_daily_points_pct) * 30 / 100 - spent,
                   public._budget_remaining(c.workspace_id, c.provider, c.points_total, c.max_daily_points_pct));
    room := least(avail / public._product_cost(c.provider), 25);
    if room < 1 then continue; end if;
    select array_agg(d.supplier_product_id) into pids from (
      select h.supplier_product_id from public.webhook_hints h where h.connection_id = c.id order by h.first_seen_at, h.supplier_product_id limit room) d;
    if pids is null then continue; end if;
    jid := null;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned)
    values (c.workspace_id, c.id, 'webhook_refresh', 'system', 120, jsonb_build_object('pids', to_jsonb(pids)),
            public._provider_name(c.provider) || ' reported changes: ' || cardinality(pids) || case when cardinality(pids) = 1 then ' product' else ' products' end, cardinality(pids))
    on conflict do nothing returning id into jid;
    if jid is null then continue; end if;
    delete from public.webhook_hints where workspace_id = c.workspace_id and provider = c.provider and supplier_product_id = any(pids);
    added := added + 1;
  end loop;
  return added;
end $function$;

CREATE OR REPLACE FUNCTION public.enqueue_due_webhook_syncs()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare n public.worker_nodes := public._caller_node(); c record; diff boolean; jid uuid; added int := 0;
begin
  for c in
    select cn.* from public.connections cn join public.connection_private p on p.connection_id = cn.id
     where p.worker_node_id = n.id and cn.status = 'active' and cn.webhook_state in ('pending','on','disabling')
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'webhook_sync' and x.status in ('queued','running'))
       and not exists (select 1 from public.sync_jobs x where x.connection_id = cn.id and x.kind = 'webhook_sync' and x.status = 'failed'
                         and x.finished_at > now() - interval '15 minutes')
  loop
    if c.webhook_state = 'on' then
      diff := exists (select 1 from public.catalog_tracked t where t.workspace_id = c.workspace_id and t.provider = c.provider
                        and ((t.active and (not t.subscribed or t.subscribed_at < now() - interval '25 days')
                              and (t.subscribe_attempted_at is null or t.subscribe_attempted_at < now() - interval '24 hours'))
                          or (not t.active and t.subscribed)));
      if not diff then continue; end if;
    end if;
    if c.webhook_state <> 'pending' and public._budget_remaining(c.workspace_id, c.provider, c.points_total, c.max_daily_points_pct) < public._product_cost(c.provider)
       and exists (select 1 from public.catalog_tracked t where t.workspace_id = c.workspace_id and t.provider = c.provider) then continue; end if;
    jid := null;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, title)
    values (c.workspace_id, c.id, 'webhook_sync', 'system', 40, public._provider_name(c.provider) || ' change alerts')
    on conflict do nothing returning id into jid;
    if jid is not null then added := added + 1; end if;
  end loop;
  return added;
end $function$;

CREATE OR REPLACE FUNCTION public.enqueue_hydrate(p_connection uuid, p_pids text[])
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare c public.connections; pids text[]; n int; jid uuid; ttl text; unknown int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into c from public.connections where id = p_connection for update;
  if not found or not public.is_member(c.workspace_id, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if not public._is_supplier(c.provider) or c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;
  if p_pids is null or cardinality(p_pids) = 0 or cardinality(p_pids) > 100 then raise exception 'invalid params' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_pids) p where p is null or p !~ '^[A-Za-z0-9_-]{1,64}$') then raise exception 'invalid params' using errcode = '22023'; end if;
  select array_agg(p order by p) into pids from (select distinct p from unnest(p_pids) p) d;
  n := cardinality(pids);
  if n > 25 then raise exception 'invalid params' using errcode = '22023'; end if;                          -- one paid call per product
  select count(*) into unknown from unnest(pids) p
   where not exists (select 1 from public.catalog_products cp where cp.workspace_id = c.workspace_id and cp.provider = c.provider and cp.supplier_product_id = p);
  if unknown > 0 then raise exception 'invalid params' using errcode = '22023'; end if;                      -- only products of THIS catalog
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = 'hydrate' and status in ('queued','running')) then
    raise exception 'sync_busy' using errcode = '55000';
  end if;
  if public._budget_remaining(c.workspace_id, c.provider, c.points_total, c.max_daily_points_pct) < public._product_cost(c.provider) then
    raise exception 'budget_exceeded' using errcode = '53400';
  end if;
  if n = 1 then
    select 'Details: ' || left(title, 100) into ttl from public.catalog_products where workspace_id = c.workspace_id and provider = c.provider and supplier_product_id = pids[1];
  else
    ttl := 'Details for ' || n || ' products';
  end if;
  insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by)
  values (c.workspace_id, c.id, 'hydrate', 'user', 100, jsonb_build_object('pids', to_jsonb(pids)), left(ttl, 120), n, auth.uid())
  returning id into jid;
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Product details requested',
                             jsonb_build_object('kind', 'hydrate', 'count', n), null);
  return jid;
end $function$;

CREATE OR REPLACE FUNCTION public.failed_items(p_workspace uuid, p_limit integer DEFAULT 200)
 RETURNS TABLE(item_id bigint, job_id uuid, job_kind text, item_key text, code text, failed_at timestamp with time zone, label text, group_key text, group_label text, total bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace) then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  return query
    select f.item_id, f.job_id, f.job_kind, f.item_key, f.code, f.failed_at,
           case when f.item_key like 'pid:%' then coalesce(p.title, substring(f.item_key from 5)) else 'Page ' || substring(f.item_key from 6) end,
           case when f.item_key like 'pid:%' then 'products:' || f.provider else 'search:' || f.provider || ':' || md5(f.base_params::text) end,
           case when f.item_key like 'pid:%' then 'Products'
                else coalesce('Saved search: ' || s.name, regexp_replace(coalesce(f.job_title, 'Search'), '^(Retry: |Scheduled search: |Saved search: )+', '')) end,
           count(*) over ()
      from public._open_failures(p_workspace) f
      left join public.catalog_products p on f.item_key like 'pid:%' and p.workspace_id = p_workspace and p.provider = f.provider and p.supplier_product_id = substring(f.item_key from 5)
      left join public.saved_searches s on s.id = f.search_id
     order by f.item_id desc
     limit least(greatest(coalesce(p_limit, 200), 1), 500);
end $function$;

CREATE OR REPLACE FUNCTION public.hydrate_commit_product(p_job uuid, p_token uuid, p_pid text, p_points integer, p_detail jsonb)
 RETURNS TABLE(outcome text, variants integer, inventories integer, rejected integer, truncated integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  j public.sync_jobs := public._job_for_state(p_job, p_token);
  cp public.catalog_products; prov text; h text; pts int := least(greatest(coalesce(p_points, 0), 0), 1000);
  v jsonb; inv jsonb; vid text; country text; keep text[] := '{}'; idx int := 0; nin int; imgs text[]; was_full boolean;
begin
  if j.kind not in ('hydrate','refresh','webhook_refresh') then raise exception 'invalid job kind' using errcode = '22023'; end if;
  if p_pid is null or p_pid !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'invalid product' using errcode = '22023'; end if;
  if not (j.params -> 'pids') ? p_pid then raise exception 'invalid product' using errcode = '22023'; end if;     -- only what THIS run named
  if p_detail is null or jsonb_typeof(p_detail) <> 'object' or pg_column_size(p_detail) > 524288 then raise exception 'invalid detail' using errcode = '22023'; end if;
  if not exists (select 1 from public.connections where id = j.connection_id and status = 'active') then raise exception 'connection_unavailable' using errcode = 'LEASE'; end if;
  prov := public._connection_provider(j.connection_id);
  variants := 0; inventories := 0; rejected := 0; truncated := 0;

  select * into cp from public.catalog_products where workspace_id = j.workspace_id and provider = prov and supplier_product_id = p_pid for update;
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
    update public.catalog_variants set stock_checked_at = now() where workspace_id = j.workspace_id and provider = prov and supplier_product_id = p_pid;
    select count(*)::int into variants from public.catalog_variants where workspace_id = j.workspace_id and provider = prov and supplier_product_id = p_pid;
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
        insert into public.catalog_variants as cv (workspace_id, provider, supplier_product_id, supplier_variant_id, sku, variant_key, sell_price, weight_g, length_mm, width_mm, height_mm)
        values (j.workspace_id, prov, p_pid, vid,
                nullif(public._clean_text(case when jsonb_typeof(v -> 'sku') = 'string' then v ->> 'sku' end, 64), ''),
                nullif(public._clean_text(case when jsonb_typeof(v -> 'key') = 'string' then v ->> 'key' end, 200), ''),
                public._num_or_null(v -> 'sellPrice', 1000000), public._num_or_null(v -> 'weightG', 10000000),
                public._num_or_null(v -> 'lengthMm', 100000), public._num_or_null(v -> 'widthMm', 100000), public._num_or_null(v -> 'heightMm', 100000))
        on conflict (workspace_id, provider, supplier_variant_id) do update
          set supplier_product_id = excluded.supplier_product_id, sku = excluded.sku, variant_key = excluded.variant_key, sell_price = excluded.sell_price, weight_g = excluded.weight_g,
              length_mm = excluded.length_mm, width_mm = excluded.width_mm, height_mm = excluded.height_mm, fetched_at = now();
        keep := keep || vid;
        delete from public.catalog_inventory where workspace_id = j.workspace_id and provider = prov and supplier_variant_id = vid;
        nin := 0;
        for inv in select value from jsonb_array_elements(case when jsonb_typeof(v -> 'inventories') = 'array' then v -> 'inventories' else '[]'::jsonb end) loop
          nin := nin + 1;
          if nin > 50 then continue; end if;
          if jsonb_typeof(inv) <> 'object' then continue; end if;
          country := upper(case when jsonb_typeof(inv -> 'country') = 'string' then inv ->> 'country' end);
          if country is null or country !~ '^[A-Z]{2}$' then continue; end if;
          insert into public.catalog_inventory (workspace_id, provider, supplier_variant_id, country_code, total_inventory, supplier_inventory, factory_inventory)
          values (j.workspace_id, prov, vid, country, public._num_or_null(inv -> 'total', 2000000000)::int, public._num_or_null(inv -> 'supplier', 2000000000)::int,
                  public._num_or_null(inv -> 'factory', 2000000000)::int)
          on conflict (workspace_id, provider, supplier_variant_id, country_code) do update
            set total_inventory = excluded.total_inventory, supplier_inventory = excluded.supplier_inventory, factory_inventory = excluded.factory_inventory, fetched_at = now();
          inventories := inventories + 1;
        end loop;
        -- stock is "known" only when the supplier gave at least one quantity; otherwise it is recorded as not provided, never as zero
        update public.catalog_variants
           set stock_checked_at = now(),
               stock_source = case when exists (select 1 from public.catalog_inventory n where n.workspace_id = j.workspace_id and n.provider = prov
                                                  and n.supplier_variant_id = vid and n.total_inventory is not null)
                                   then 'product_details' else 'not_provided' end
         where workspace_id = j.workspace_id and provider = prov and supplier_variant_id = vid;
        variants := variants + 1;
      exception when others then
        rejected := rejected + 1;                                                   -- one bad variant never sinks the product
      end;
    end loop;
    -- variants the supplier no longer lists are removed, but only when every listed variant was understood (otherwise keep stale rather than lose data)
    if rejected = 0 and truncated = 0 then
      delete from public.catalog_variants where workspace_id = j.workspace_id and provider = prov and supplier_product_id = p_pid and not (supplier_variant_id = any(keep));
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
end $function$;

CREATE OR REPLACE FUNCTION public.hydrate_fail_item(p_job uuid, p_token uuid, p_pid text, p_code text, p_message text, p_points integer, p_terminal boolean DEFAULT false)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); code text; msg text; att smallint; st text; pts int := least(greatest(coalesce(p_points, 0), 0), 1000);
begin
  if j.kind not in ('hydrate','refresh','webhook_refresh') then raise exception 'invalid job kind' using errcode = '22023'; end if;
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
      update public.catalog_products set availability = 'unavailable' where workspace_id = j.workspace_id and provider = public._connection_provider(j.connection_id) and supplier_product_id = p_pid;
    end if;
    perform public._job_event(j, 'item_dead', 'warn', 'workspace', 'A product could not be fetched', jsonb_build_object('code', code, 'attempt', att));
  end if;
  return st;
end $function$;

drop function public.pipeline_products(uuid);

CREATE FUNCTION public.pipeline_products(p_workspace uuid)
 RETURNS TABLE(provider text, supplier_product_id text, sku text, title text, category_path text, description_text text, weight_g numeric, package_weight_g numeric, image_urls text[], supplier_name text, listed_count integer, delivery_min smallint, delivery_max smallint, availability text, currency text, hydrated_at timestamp with time zone, added_at timestamp with time zone, variants jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select p.provider, p.supplier_product_id, p.sku, p.title, p.category_path, p.description_text, p.weight_g, p.package_weight_g,
         p.image_urls, p.supplier_name, p.listed_count, p.delivery_min, p.delivery_max, p.availability,
         p.currency, p.hydrated_at, i.created_at,
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'vid', v.supplier_variant_id, 'sku', v.sku, 'key', v.variant_key, 'price', v.sell_price, 'weightG', v.weight_g,
                    'lengthMm', v.length_mm, 'widthMm', v.width_mm, 'heightMm', v.height_mm,
                    'stock', coalesce((select jsonb_object_agg(n.country_code, n.total_inventory) from public.catalog_inventory n
                                        where n.workspace_id = v.workspace_id and n.provider = v.provider and n.supplier_variant_id = v.supplier_variant_id), '{}'::jsonb),
                    'stockSource', v.stock_source, 'stockCheckedAt', v.stock_checked_at)
                  order by v.supplier_variant_id)
             from public.catalog_variants v
            where v.workspace_id = p.workspace_id and v.provider = p.provider and v.supplier_product_id = p.supplier_product_id), '[]'::jsonb)
    from public.pipeline_items i
    join public.catalog_products p on p.workspace_id = i.workspace_id and p.provider = i.provider and p.supplier_product_id = i.supplier_product_id
   where i.workspace_id = p_workspace
   order by i.created_at, p.provider, p.supplier_product_id
   limit 200
$function$;

revoke all on function public.pipeline_products(uuid) from public, anon, authenticated, service_role;
grant execute on function public.pipeline_products(uuid) to authenticated;

drop function public.pipeline_set(uuid, text[], boolean);

CREATE FUNCTION public.pipeline_set(p_workspace uuid, p_provider text, p_pids text[], p_on boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare pids text[]; current int; adding int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_provider is null or p_on is null or p_pids is null or cardinality(p_pids) = 0 or cardinality(p_pids) > 200 then raise exception 'invalid params' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_pids) p where p is null or p !~ '^[A-Za-z0-9_-]{1,64}$') then raise exception 'invalid params' using errcode = '22023'; end if;
  select array_agg(distinct p) into pids from unnest(p_pids) p;
  perform 1 from public.workspaces where id = p_workspace for update;                                              -- serialises the cap check
  if p_on then
    if exists (select 1 from unnest(pids) p where not exists (select 1 from public.catalog_products cp where cp.workspace_id = p_workspace and cp.provider = p_provider and cp.supplier_product_id = p)) then
      raise exception 'invalid params' using errcode = '22023';
    end if;
    -- only products that are NOT already in the pipeline have to qualify (re-adding one that later went offline changes nothing)
    select coalesce(array_agg(p), '{}') into pids from unnest(pids) p
     where not exists (select 1 from public.pipeline_items i where i.workspace_id = p_workspace and i.provider = p_provider and i.supplier_product_id = p);
    if exists (select 1 from public.catalog_products where workspace_id = p_workspace and provider = p_provider and supplier_product_id = any(pids) and hydrated_at is null) then
      raise exception 'details_required' using errcode = '55000';
    end if;
    if exists (select 1 from public.catalog_products where workspace_id = p_workspace and provider = p_provider and supplier_product_id = any(pids) and availability <> 'active') then
      raise exception 'product_unavailable' using errcode = '55000';
    end if;
    select count(*) into current from public.pipeline_items where workspace_id = p_workspace;
    adding := cardinality(pids);
    if current + adding > 200 then raise exception 'pipeline_full' using errcode = '54000'; end if;
    insert into public.pipeline_items (workspace_id, provider, supplier_product_id, added_by) select p_workspace, p_provider, p, auth.uid() from unnest(pids) p;
  else
    delete from public.pipeline_items where workspace_id = p_workspace and provider = p_provider and supplier_product_id = any(pids);
  end if;
  select count(*)::int into current from public.pipeline_items where workspace_id = p_workspace;
  return current;
end $function$;

revoke all on function public.pipeline_set(uuid, text, text[], boolean) from public, anon, authenticated, service_role;
grant execute on function public.pipeline_set(uuid, text, text[], boolean) to authenticated;

CREATE OR REPLACE FUNCTION public.request_retry_failed(p_job uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs; c public.connections; pages int[]; pids text[]; jid uuid; new_kind text; searching boolean;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into j from public.sync_jobs where id = p_job;
  if not found or j.kind not in ('discovery','saved_search','hydrate','refresh','webhook_refresh') or not public.is_member(j.workspace_id, 'member') then
    raise exception 'insufficient privilege' using errcode = '42501';
  end if;
  select * into c from public.connections where id = j.connection_id for update;
  if c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;
  searching := j.kind in ('discovery','saved_search');
  new_kind := case when searching then 'discovery' else 'hydrate' end;
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = new_kind and status in ('queued','running')) then
    raise exception 'sync_busy' using errcode = '55000';
  end if;
  if searching then
    select array_agg(substring(item_key from 6)::int order by substring(item_key from 6)::int) into pages
      from public.sync_job_items where job_id = j.id and status in ('failed','dead');
    if pages is null then raise exception 'nothing_to_retry' using errcode = '55000'; end if;
    if public._budget_remaining(c.workspace_id, c.provider, c.points_total, c.max_daily_points_pct) < public._page_cost(c.provider) then
      raise exception 'budget_exceeded' using errcode = '53400';
    end if;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by, search_id)
    values (c.workspace_id, c.id, 'discovery', 'user', 100, j.params || jsonb_build_object('pages', to_jsonb(pages)),
            left('Retry: ' || coalesce(j.title, 'discovery'), 120), cardinality(pages), auth.uid(), j.search_id)
    returning id into jid;
    perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Retry of failed pages requested',
                               jsonb_build_object('kind', 'discovery', 'count', cardinality(pages)), null);
  else
    select array_agg(substring(item_key from 5) order by substring(item_key from 5)) into pids
      from public.sync_job_items where job_id = j.id and status in ('failed','dead');
    if pids is null then raise exception 'nothing_to_retry' using errcode = '55000'; end if;
    if public._budget_remaining(c.workspace_id, c.provider, c.points_total, c.max_daily_points_pct) < public._product_cost(c.provider) then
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
end $function$;

CREATE OR REPLACE FUNCTION public.request_retry_items(p_workspace uuid, p_items bigint[])
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  c public.connections; products int; pages_n int; bases int; idents text[]; pids text[]; pages int[];
  base jsonb; ttl text; sid uuid; jid uuid; prov text; provs int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_items is null or cardinality(p_items) not between 1 and 200 then raise exception 'invalid params' using errcode = '22023'; end if;
  select count(distinct f.provider), min(f.provider) into provs, prov from public._open_failures(p_workspace) f where f.item_id = any(p_items);
  if prov is null then raise exception 'nothing_to_retry' using errcode = '55000'; end if;
  if provs > 1 then raise exception 'mixed_selection' using errcode = '22023'; end if;
  select * into c from public.connections where workspace_id = p_workspace and provider = prov and status <> 'disconnected' for update;
  if not found or c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;

  select count(*) filter (where f.item_key like 'pid:%'), count(*) filter (where f.item_key like 'page:%'),
         count(distinct f.base_params) filter (where f.item_key like 'page:%'), array_agg(f.ident),
         array_agg(substring(f.item_key from 5) order by f.item_key) filter (where f.item_key like 'pid:%'),
         array_agg(substring(f.item_key from 6)::int order by substring(f.item_key from 6)::int) filter (where f.item_key like 'page:%')
    into products, pages_n, bases, idents, pids, pages
    from public._open_failures(p_workspace) f where f.item_id = any(p_items);
  if idents is null then raise exception 'nothing_to_retry' using errcode = '55000'; end if;
  if (products > 0 and pages_n > 0) or bases > 1 then raise exception 'mixed_selection' using errcode = '22023'; end if;
  if products > 25 or pages_n > 20 then raise exception 'too_many' using errcode = '22023'; end if;
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = case when products > 0 then 'hydrate' else 'discovery' end
                and status in ('queued','running')) then
    raise exception 'sync_busy' using errcode = '55000';
  end if;
  if public._budget_remaining(c.workspace_id, c.provider, c.points_total, c.max_daily_points_pct) < (case when products > 0 then public._product_cost(c.provider) else public._page_cost(c.provider) end) then
    raise exception 'budget_exceeded' using errcode = '53400';
  end if;

  if products > 0 then
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by)
    values (c.workspace_id, c.id, 'hydrate', 'user', 100, jsonb_build_object('pids', to_jsonb(pids)),
            'Retry: ' || products || case when products = 1 then ' product' else ' products' end, products, auth.uid())
    returning id into jid;
  else
    select f.base_params, f.job_title, f.search_id into base, ttl, sid
      from public._open_failures(p_workspace) f where f.item_id = any(p_items) order by f.item_id desc limit 1;
    insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by, search_id)
    values (c.workspace_id, c.id, 'discovery', 'user', 100, base || jsonb_build_object('pages', to_jsonb(pages)),
            left('Retry: ' || regexp_replace(coalesce(ttl, 'Search'), '^(Retry: )+', ''), 120), pages_n, auth.uid(), sid)
    returning id into jid;
  end if;
  update public.sync_job_items i set status = 'retried'
    from public.sync_jobs j join public.connections cn on cn.id = j.connection_id
   where j.id = i.job_id and i.workspace_id = p_workspace and i.status in ('failed','dead')
     and (case when i.item_key like 'page:%' then i.item_key || '|' || md5((j.params - 'pages')::text) else i.item_key end || '|' || cn.provider) = any(idents);
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Retry of failed items requested',
                             jsonb_build_object('kind', case when products > 0 then 'hydrate' else 'discovery' end, 'count', coalesce(nullif(products, 0), pages_n)), null);
  return jid;
end $function$;

CREATE OR REPLACE FUNCTION public.reserve_budget(p_job uuid, p_token uuid, p_amount integer, p_ref text DEFAULT NULL::text)
 RETURNS TABLE(reservation_id uuid, remaining integer, resets_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  j public.sync_jobs := public._job_for_state(p_job, p_token); c public.connections; pk text := public._budget_period_key();
  lim int; room int; u public.budget_usage; rid uuid; left_now int; why text;
begin
  if p_amount is null or p_amount not between 1 and 1000 then raise exception 'invalid amount' using errcode = '22023'; end if;
  select * into c from public.connections where id = j.connection_id;
  if c.id is null or c.status in ('pending','disconnecting','disconnected') then raise exception 'connection_unavailable' using errcode = 'LEASE'; end if;
  -- take today's row lock FIRST; the limit is computed afterwards, so a cap change committed while we waited is seen
  insert into public.budget_usage (workspace_id, pool, period_key, limit_snapshot)
  values (j.workspace_id, c.provider, pk, public._budget_limit_for(j.workspace_id, c.provider, c.points_total, c.max_daily_points_pct))
    on conflict (workspace_id, pool, period_key) do update set updated_at = now();
  lim := public._budget_limit_for(j.workspace_id, c.provider, c.points_total, c.max_daily_points_pct);
  room := public._budget_floor_room(j.workspace_id, c.provider);
  update public.budget_usage set reserved = reserved + p_amount, limit_snapshot = lim, updated_at = now()
   where workspace_id = j.workspace_id and pool = c.provider and period_key = pk
     and used + reserved + p_amount <= lim and (room is null or reserved + p_amount <= room)
  returning * into u;
  if not found then
    update public.budget_usage set limit_snapshot = lim where workspace_id = j.workspace_id and pool = c.provider and period_key = pk returning * into u;
    why := case when u.used + u.reserved + p_amount > lim then 'daily_limit' else 'supplier_reserve' end;
    left_now := greatest(least(lim - u.used - u.reserved, room - u.reserved), 0);
    perform public._job_event(j, 'budget_blocked', 'warn', 'workspace',
                              case when why = 'daily_limit' then 'Daily ' || public._provider_name(c.provider) || ' points limit reached' else 'Stopped to keep ' || public._provider_name(c.provider) || ' points for your other tools' end,
                              jsonb_build_object('reason', why, 'points', left_now));
    reservation_id := null; remaining := left_now; resets_at := public._budget_resets_at();
    return next; return;
  end if;
  insert into public.budget_reservations (workspace_id, pool, period_key, amount, job_id, ref, expires_at)
  values (j.workspace_id, c.provider, pk, p_amount, j.id, left(p_ref, 60), now() + interval '15 minutes') returning id into rid;
  insert into public.budget_ledger (workspace_id, pool, period_key, kind, delta, reservation_id, job_id) values (j.workspace_id, c.provider, pk, 'reserve', p_amount, rid, j.id);
  left_now := greatest(least(u.limit_snapshot - u.used - u.reserved, room - u.reserved), 0);
  update public.budget_usage set warned_at = now()
   where workspace_id = j.workspace_id and pool = c.provider and period_key = pk and warned_at is null
     and limit_snapshot > 0 and (used + reserved)::bigint * 100 >= limit_snapshot::bigint * 80;
  if found then
    perform public._job_event(j, 'budget_warning', 'warn', 'workspace', '80 % of today’s ' || public._provider_name(c.provider) || ' points limit is in use', jsonb_build_object('points', left_now));
  end if;
  reservation_id := rid; remaining := left_now; resets_at := public._budget_resets_at();
  return next;
end $function$;

drop function public.saved_search_create(uuid, text, jsonb, smallint);

CREATE FUNCTION public.saved_search_create(p_workspace uuid, p_provider text, p_name text, p_params jsonb, p_every_hours smallint DEFAULT NULL::smallint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare nm text; prm jsonb; sid uuid; cid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if not public._is_supplier(p_provider) then raise exception 'invalid params' using errcode = '22023'; end if;
  nm := btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'));
  if char_length(nm) not between 1 and 60 then raise exception 'invalid name' using errcode = '22023'; end if;
  if p_every_hours is not null and p_every_hours not in (12,24,48,168) then raise exception 'invalid params' using errcode = '22023'; end if;
  prm := public._saved_search_params(p_params);
  perform 1 from public.workspaces where id = p_workspace for update;                             -- serialises the count below
  if (select count(*) from public.saved_searches where workspace_id = p_workspace) >= 5 then
    raise exception 'search_limit' using errcode = '54000';
  end if;
  select id into cid from public.connections where workspace_id = p_workspace and provider = p_provider and status = 'active';
  if p_every_hours is not null and cid is null then raise exception 'connection_not_active' using errcode = '55000'; end if;
  begin
    insert into public.saved_searches (workspace_id, provider, name, params, every_hours, next_run_at, created_by)
    values (p_workspace, p_provider, nm, prm, p_every_hours, case when p_every_hours is not null then now() end, auth.uid())
    returning id into sid;
  exception when unique_violation then
    raise exception 'name_taken' using errcode = '23505';
  end;
  perform public._emit_event(p_workspace, cid, auth.uid(), 'saved_search_created', 'info', 'workspace', 'Search saved',
                             jsonb_build_object('count', coalesce(p_every_hours, 0)), null);
  return sid;
end $function$;

revoke all on function public.saved_search_create(uuid, text, text, jsonb, smallint) from public, anon, authenticated, service_role;
grant execute on function public.saved_search_create(uuid, text, text, jsonb, smallint) to authenticated;

CREATE OR REPLACE FUNCTION public.saved_search_run(p_search uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare s public.saved_searches; c public.connections; jid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into s from public.saved_searches where id = p_search;
  if not found or not public.is_member(s.workspace_id, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  select * into c from public.connections where workspace_id = s.workspace_id and provider = s.provider and status <> 'disconnected' for update;
  if not found or c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = 'discovery' and status in ('queued','running')) then
    raise exception 'sync_busy' using errcode = '55000';
  end if;
  if public._budget_remaining(c.workspace_id, c.provider, c.points_total, c.max_daily_points_pct) < public._page_cost(c.provider) then
    raise exception 'budget_exceeded' using errcode = '53400';
  end if;
  insert into public.sync_jobs (workspace_id, connection_id, kind, trigger, priority, params, title, pages_planned, requested_by, search_id)
  values (c.workspace_id, c.id, 'discovery', 'user', 100, s.params, left('Saved search: ' || s.name, 120), (s.params ->> 'maxPages')::int, auth.uid(), s.id)
  returning id into jid;
  perform public._emit_event(c.workspace_id, c.id, auth.uid(), 'sync_requested', 'info', 'workspace', 'Saved search run requested',
                             jsonb_build_object('kind', 'discovery', 'count', (s.params ->> 'maxPages')::int), null);
  return jid;
end $function$;

CREATE OR REPLACE FUNCTION public.saved_search_set_schedule(p_search uuid, p_every_hours smallint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare s public.saved_searches; cid uuid;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into s from public.saved_searches where id = p_search for update;
  if not found or not public.is_member(s.workspace_id, 'admin') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_every_hours is not null and p_every_hours not in (12,24,48,168) then raise exception 'invalid params' using errcode = '22023'; end if;
  select id into cid from public.connections where workspace_id = s.workspace_id and provider = s.provider and status = 'active';
  if p_every_hours is not null and cid is null then raise exception 'connection_not_active' using errcode = '55000'; end if;
  if s.every_hours is not distinct from p_every_hours and s.paused_reason is null then return; end if;
  update public.saved_searches
     set every_hours = p_every_hours, next_run_at = case when p_every_hours is not null then now() end,
         failures = 0, paused_reason = null, skipped_at = null
   where id = s.id;
  if p_every_hours is null then
    update public.sync_jobs set status = 'cancelled', finished_at = now() where search_id = s.id and kind = 'saved_search' and status = 'queued';
  end if;
  perform public._emit_event(s.workspace_id, cid, auth.uid(), 'saved_search_scheduled', 'info', 'workspace',
                             case when p_every_hours is null then 'Search schedule turned off' else 'Search scheduled' end,
                             jsonb_build_object('count', coalesce(p_every_hours, 0)), null);
end $function$;

CREATE OR REPLACE FUNCTION public.sync_jobs_refresh_breaker()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare n smallint; waits smallint; until_at timestamptz;
begin
  if new.status in ('succeeded','partially_failed') then
    update public.connections
       set refresh_failures = case when new.kind = 'refresh' then 0 else refresh_failures end,
           refresh_wait_until = null, refresh_wait_count = 0, refresh_wait_reason = null
     where id = new.connection_id
       and (refresh_wait_count <> 0 or refresh_wait_until is not null or (new.kind = 'refresh' and refresh_failures <> 0));
    if new.kind = 'saved_search' then
      update public.saved_searches set failures = 0 where id = new.search_id and failures <> 0;
    end if;
  elsif new.status = 'failed' and coalesce(new.error_code, '') in ('supplier_unavailable','ip_limit','rate_limit','quota') then
    -- the supplier's side, not the user's settings: wait longer each time (30 min doubling to 6 h) and never switch anything off for it
    update public.connections
       set refresh_wait_count = least(refresh_wait_count + 1, 100),
           refresh_wait_until = now() + make_interval(mins => least(360, 30 * (2 ^ least(refresh_wait_count, 10))::int)),
           refresh_wait_reason = new.error_code
     where id = new.connection_id and status not in ('disconnecting','disconnected')
    returning refresh_wait_count, refresh_wait_until into waits, until_at;
    -- what this run did not do is due again as soon as the wait ends, not a whole interval later
    update public.catalog_tracked t set refresh_attempted_at = null
     where t.workspace_id = new.workspace_id and t.provider = public._connection_provider(new.connection_id) and (new.params -> 'pids') ? t.supplier_product_id
       and not exists (select 1 from public.sync_job_items i where i.job_id = new.id and i.item_key = 'pid:' || t.supplier_product_id and i.status = 'succeeded');
    if new.kind = 'saved_search' and until_at is not null then
      update public.saved_searches set next_run_at = until_at where id = new.search_id and every_hours is not null;
    end if;
    if waits = 1 then
      perform public._emit_event(new.workspace_id, new.connection_id, null, 'refresh_waiting', 'warn', 'workspace',
                                 case when new.kind = 'saved_search' then 'Scheduled searches are waiting for ' || public._provider_name(public._connection_provider(new.connection_id)) else 'Automatic updates are waiting for ' || public._provider_name(public._connection_provider(new.connection_id)) end,
                                 jsonb_build_object('code', new.error_code), null);
    end if;
  elsif new.status = 'failed' and new.kind = 'refresh' and coalesce(new.error_code, '') not in ('budget_exceeded','run_points_cap') then
    update public.connections set refresh_failures = least(refresh_failures + 1, 100)
     where id = new.connection_id and refresh_every_hours is not null
    returning refresh_failures into n;
    if n >= 5 then
      update public.connections set refresh_every_hours = null, refresh_failures = 0, refresh_paused_reason = left(coalesce(new.error_code, 'error'), 40)
       where id = new.connection_id;
      perform public._emit_event(new.workspace_id, new.connection_id, null, 'refresh_paused', 'error', 'workspace',
                                 'Automatic updates turned off after repeated failures', jsonb_build_object('code', new.error_code, 'count', n), null);
    end if;
  elsif new.status = 'failed' and new.kind = 'saved_search' and coalesce(new.error_code, '') not in ('budget_exceeded','run_points_cap','cancelled') then
    update public.saved_searches set failures = least(failures + 1, 100)
     where id = new.search_id and every_hours is not null
    returning failures into n;
    if n >= 5 then
      update public.saved_searches set every_hours = null, next_run_at = null, failures = 0, skipped_at = null,
             paused_reason = left(coalesce(new.error_code, 'error'), 40)
       where id = new.search_id;
      perform public._emit_event(new.workspace_id, new.connection_id, null, 'saved_search_paused', 'error', 'workspace',
                                 'A search schedule was turned off after repeated failures', jsonb_build_object('code', new.error_code, 'count', n), null);
    end if;
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.sync_jobs_token_watch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare n smallint;
begin
  if new.status = 'succeeded' then
    update public.connections set token_renewal_failures = 0 where id = new.connection_id and token_renewal_failures <> 0;
  elsif new.status = 'failed' and new.kind = 'token_refresh' then
    update public.connections set token_renewal_failures = least(token_renewal_failures + 1, 100)
     where id = new.connection_id and status not in ('disconnecting','disconnected')
    returning token_renewal_failures into n;
    if n = 3 then
      perform public._emit_event(new.workspace_id, new.connection_id, null, 'token_renewal_failing', 'error', 'workspace',
                                 'Renewing ' || public._provider_name(public._connection_provider(new.connection_id)) || ' access keeps failing', jsonb_build_object('code', new.error_code, 'count', n), null);
    end if;
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.webhook_inbox_resolve(p_id bigint, p_ok boolean, p_pids text[] DEFAULT '{}'::text[], p_vids text[] DEFAULT '{}'::text[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare n public.worker_nodes := public._caller_node(); i public.webhook_inbox; hinted int := 0; prov text;
begin
  select w.* into i from public.webhook_inbox w
    join public.connection_private p on p.connection_id = w.connection_id
   where w.id = p_id and w.status = 'pending' and p.worker_node_id = n.id for update of w;
  if not found then return 0; end if;
  prov := public._connection_provider(i.connection_id);
  if coalesce(cardinality(p_pids), 0) > 500 or coalesce(cardinality(p_vids), 0) > 500 then raise exception 'invalid params' using errcode = '22023'; end if;
  update public.webhook_inbox set status = case when coalesce(p_ok, false) then 'done' else 'rejected' end, body = null where id = i.id;
  if not coalesce(p_ok, false) then
    if not exists (select 1 from public.integration_events e where e.connection_id = i.connection_id and e.kind = 'webhook_rejected' and e.created_at > now() - interval '1 hour') then
      perform public._emit_event(i.workspace_id, i.connection_id, null, 'webhook_rejected', 'warn', 'admin', 'An incoming ' || public._provider_name(prov) || ' alert failed verification', '{}'::jsonb, null);
    end if;
    return 0;
  end if;
  insert into public.webhook_hints (workspace_id, provider, connection_id, supplier_product_id)
  select i.workspace_id, prov, i.connection_id, t.supplier_product_id from public.catalog_tracked t
   where t.workspace_id = i.workspace_id and t.provider = prov and t.active
     and (t.supplier_product_id = any(coalesce(p_pids, '{}'))
       or t.supplier_product_id in (select v.supplier_product_id from public.catalog_variants v where v.workspace_id = i.workspace_id and v.provider = prov and v.supplier_variant_id = any(coalesce(p_vids, '{}'))))
  on conflict (workspace_id, provider, supplier_product_id) do update set last_seen_at = now(), hits = webhook_hints.hits + 1, connection_id = excluded.connection_id;
  get diagnostics hinted = row_count;
  return hinted;
end $function$;

CREATE OR REPLACE FUNCTION public.webhook_sync_begin(p_job uuid, p_token uuid)
 RETURNS TABLE(conn_status text, webhook_state text, path_token text, to_subscribe text[], to_unsubscribe text[])
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if j.kind <> 'webhook_sync' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  select c.status, c.webhook_state, p.webhook_path_token into conn_status, webhook_state, path_token
    from public.connections c join public.connection_private p on p.connection_id = c.id where c.id = j.connection_id;
  to_subscribe := '{}'; to_unsubscribe := '{}';
  if webhook_state in ('pending','on') then
    select coalesce(array_agg(d.supplier_product_id), '{}') into to_subscribe from (
      select t.supplier_product_id from public.catalog_tracked t
       where t.workspace_id = j.workspace_id and t.provider = public._connection_provider(j.connection_id) and t.active and (not t.subscribed or t.subscribed_at < now() - interval '25 days')
         and (t.subscribe_attempted_at is null or t.subscribe_attempted_at < now() - interval '24 hours')
       order by t.supplier_product_id limit 100) d;
    select coalesce(array_agg(d.supplier_product_id), '{}') into to_unsubscribe from (
      select t.supplier_product_id from public.catalog_tracked t where t.workspace_id = j.workspace_id and t.provider = public._connection_provider(j.connection_id) and not t.active and t.subscribed order by t.supplier_product_id limit 100) d;
  elsif webhook_state = 'disabling' then
    select coalesce(array_agg(d.supplier_product_id), '{}') into to_unsubscribe from (
      select t.supplier_product_id from public.catalog_tracked t where t.workspace_id = j.workspace_id and t.provider = public._connection_provider(j.connection_id) and t.subscribed order by t.supplier_product_id limit 100) d;
  end if;
  return next;
end $function$;

CREATE OR REPLACE FUNCTION public.webhook_sync_disabled(p_job uuid, p_token uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if j.kind <> 'webhook_sync' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  update public.connections set webhook_state = 'off' where id = j.connection_id and webhook_state = 'disabling';
  if found then
    perform public._webhook_reset(j.workspace_id, j.connection_id);
    perform public._job_event(j, 'webhook_disabled', 'info', 'workspace', public._provider_name(public._connection_provider(j.connection_id)) || ' change alerts are off', jsonb_build_object('reason', 'user_request'));
  end if;
end $function$;

CREATE OR REPLACE FUNCTION public.webhook_sync_registered(p_job uuid, p_token uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); st text;
begin
  if j.kind <> 'webhook_sync' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  update public.connections set webhook_state = 'on' where id = j.connection_id and webhook_state = 'pending';
  if found then
    perform public._job_event(j, 'webhook_enabled', 'info', 'workspace', public._provider_name(public._connection_provider(j.connection_id)) || ' change alerts are on', jsonb_build_object('kind', j.kind));
  end if;
  select c.webhook_state into st from public.connections c where c.id = j.connection_id;
  return st;
end $function$;

CREATE OR REPLACE FUNCTION public.webhook_sync_subscribed(p_job uuid, p_token uuid, p_attempted text[], p_ok text[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs := public._job_for_state(p_job, p_token); refused int;
begin
  if j.kind <> 'webhook_sync' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  if p_attempted is null or cardinality(p_attempted) > 100 or coalesce(cardinality(p_ok), 0) > 100 then raise exception 'invalid params' using errcode = '22023'; end if;
  update public.catalog_tracked set subscribe_attempted_at = now() where workspace_id = j.workspace_id and provider = public._connection_provider(j.connection_id) and supplier_product_id = any(p_attempted);
  update public.catalog_tracked set subscribed = true, subscribed_at = now(), subscribe_attempted_at = null
   where workspace_id = j.workspace_id and provider = public._connection_provider(j.connection_id) and supplier_product_id = any(p_attempted) and supplier_product_id = any(coalesce(p_ok, '{}'));
  select count(*)::int into refused from unnest(p_attempted) a where not a = any(coalesce(p_ok, '{}'));
  if refused > 0 then
    perform public._job_event(j, 'subscribe_refused', 'warn', 'workspace', public._provider_name(public._connection_provider(j.connection_id)) || ' did not accept alerts for some products', jsonb_build_object('count', refused));
  end if;
end $function$;

CREATE OR REPLACE FUNCTION public.webhook_sync_unsubscribed(p_job uuid, p_token uuid, p_pids text[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if j.kind <> 'webhook_sync' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  if p_pids is null or cardinality(p_pids) > 100 then raise exception 'invalid params' using errcode = '22023'; end if;
  delete from public.catalog_tracked where workspace_id = j.workspace_id and provider = public._connection_provider(j.connection_id) and supplier_product_id = any(p_pids) and not active;
  update public.catalog_tracked set subscribed = false, subscribed_at = null, subscribe_attempted_at = null where workspace_id = j.workspace_id and provider = public._connection_provider(j.connection_id) and supplier_product_id = any(p_pids);
end $function$;

-- an alert message names its supplier, so the engine can hand it to the right adapter to verify and read
drop function public.webhook_inbox_pending(int);
create function public.webhook_inbox_pending(p_limit int default 100)
returns table (inbox_id bigint, conn_id uuid, provider text, signature text, raw_body text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare n public.worker_nodes := public._caller_node();
begin
  return query
    select i.id, i.connection_id, c.provider, i.sign, i.body from public.webhook_inbox i
      join public.connection_private p on p.connection_id = i.connection_id
      join public.connections c on c.id = i.connection_id
     where i.status = 'pending' and p.worker_node_id = n.id
     order by i.id limit least(greatest(coalesce(p_limit, 100), 1), 200);
end $$;
revoke all on function public.webhook_inbox_pending(int) from public, anon, authenticated;
grant execute on function public.webhook_inbox_pending(int) to sync_worker;

commit;
