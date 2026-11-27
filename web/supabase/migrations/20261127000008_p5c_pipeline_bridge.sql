-- Phase 3 / S5c: the bridge from the CJ catalog to the pipeline.
--
-- A pipeline item is only a POINTER to a catalog product: nothing is copied, so a scheduled refresh or a change alert shows up
-- the next time the pipeline is loaded. Products need loaded details and must be available when they are added.
-- No worker change, no CJ call, no points.
--
-- live_picks (Phase 2: the browser pushed free-form "cj-live" JSON) stops accepting writes. Its rows are kept, unused.
begin;

create table public.pipeline_items (
  workspace_id uuid not null,
  cj_pid text not null check (cj_pid ~ '^[A-Za-z0-9_-]{1,64}$'),
  added_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, cj_pid),
  foreign key (workspace_id, cj_pid) references public.catalog_products (workspace_id, cj_pid) on delete cascade
);
alter table public.pipeline_items enable row level security;
revoke all on public.pipeline_items from anon, authenticated, public;
grant select on public.pipeline_items to authenticated;
create policy pipeline_items_read on public.pipeline_items for select to authenticated using (public.is_member(workspace_id));

-- Add (p_on = true) or remove products. Member+. All or nothing. Returns how many items the workspace's pipeline now holds.
create or replace function public.pipeline_set(p_workspace uuid, p_pids text[], p_on boolean)
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare pids text[]; current int; adding int;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not public.is_member(p_workspace, 'member') then raise exception 'insufficient privilege' using errcode = '42501'; end if;
  if p_on is null or p_pids is null or cardinality(p_pids) = 0 or cardinality(p_pids) > 200 then raise exception 'invalid params' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_pids) p where p is null or p !~ '^[A-Za-z0-9_-]{1,64}$') then raise exception 'invalid params' using errcode = '22023'; end if;
  select array_agg(distinct p) into pids from unnest(p_pids) p;
  perform 1 from public.workspaces where id = p_workspace for update;                                              -- serialises the cap check
  if p_on then
    if exists (select 1 from unnest(pids) p where not exists (select 1 from public.catalog_products cp where cp.workspace_id = p_workspace and cp.cj_pid = p)) then
      raise exception 'invalid params' using errcode = '22023';
    end if;
    -- only products that are NOT already in the pipeline have to qualify (re-adding one that later went offline changes nothing)
    select coalesce(array_agg(p), '{}') into pids from unnest(pids) p
     where not exists (select 1 from public.pipeline_items i where i.workspace_id = p_workspace and i.cj_pid = p);
    if exists (select 1 from public.catalog_products where workspace_id = p_workspace and cj_pid = any(pids) and hydrated_at is null) then
      raise exception 'details_required' using errcode = '55000';
    end if;
    if exists (select 1 from public.catalog_products where workspace_id = p_workspace and cj_pid = any(pids) and availability <> 'active') then
      raise exception 'product_unavailable' using errcode = '55000';
    end if;
    select count(*) into current from public.pipeline_items where workspace_id = p_workspace;
    adding := cardinality(pids);
    if current + adding > 200 then raise exception 'pipeline_full' using errcode = '54000'; end if;
    insert into public.pipeline_items (workspace_id, cj_pid, added_by) select p_workspace, p, auth.uid() from unnest(pids) p;
  else
    delete from public.pipeline_items where workspace_id = p_workspace and cj_pid = any(pids);
  end if;
  select count(*)::int into current from public.pipeline_items where workspace_id = p_workspace;
  return current;
end $$;

-- One row per pipeline product with its variants and stock folded in, so the Data API's row limit cannot silently cut a product's
-- variants off. SECURITY INVOKER: the caller's own row-level security decides what is visible.
create or replace function public.pipeline_products(p_workspace uuid)
returns table (
  cj_pid text, sku text, title text, category_path text, description_text text, weight_g numeric, package_weight_g numeric,
  image_urls text[], supplier_name text, listed_count int, delivery_min smallint, delivery_max smallint, availability text,
  currency text, hydrated_at timestamptz, added_at timestamptz, variants jsonb)
language sql stable security invoker set search_path = public, pg_temp as $$
  select p.cj_pid, p.sku, p.title, p.category_path, p.description_text, p.weight_g, p.package_weight_g,
         p.image_urls, p.supplier_name, p.listed_count, p.delivery_min, p.delivery_max, p.availability,
         p.currency, p.hydrated_at, i.created_at,
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'vid', v.cj_vid, 'sku', v.sku, 'key', v.variant_key, 'price', v.sell_price, 'weightG', v.weight_g,
                    'lengthMm', v.length_mm, 'widthMm', v.width_mm, 'heightMm', v.height_mm,
                    'stock', coalesce((select jsonb_object_agg(n.country_code, n.total_inventory) from public.catalog_inventory n
                                        where n.workspace_id = v.workspace_id and n.cj_vid = v.cj_vid), '{}'::jsonb))
                  order by v.cj_vid)
             from public.catalog_variants v
            where v.workspace_id = p.workspace_id and v.cj_pid = p.cj_pid), '[]'::jsonb)
    from public.pipeline_items i
    join public.catalog_products p on p.workspace_id = i.workspace_id and p.cj_pid = i.cj_pid
   where i.workspace_id = p_workspace
   order by i.created_at, p.cj_pid
   limit 200
$$;

revoke all on function public.pipeline_set(uuid, text[], boolean) from public, anon;
revoke all on function public.pipeline_products(uuid)             from public, anon;
grant execute on function public.pipeline_set(uuid, text[], boolean) to authenticated;
grant execute on function public.pipeline_products(uuid)             to authenticated;

-- No client may write free-form product data any more. (Rows stay; nothing reads them.)
revoke insert, update, delete, truncate, references, trigger on public.live_picks from authenticated;

commit;
