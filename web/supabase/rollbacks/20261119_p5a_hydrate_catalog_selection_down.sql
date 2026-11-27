-- Rollback for 20261119000006_p5a_hydrate_catalog_selection.sql (local/dev use; DESTROYS variants, inventory, selections and hydrate history).
-- Run as the database owner. Restores the S4 cancel_sync_job / request_retry_failed / complete_job, the S4 job-kind and item-key CHECKs.
begin;

-- hydrate jobs cannot exist without the new kind: remove them (and their items) first; hydrate-only item keys go with them
delete from public.sync_jobs where kind = 'hydrate';

drop function if exists public.enqueue_hydrate(uuid, text[]);
drop function if exists public.catalog_selection_set(uuid, text, boolean);
drop function if exists public.catalog_selection_clear(uuid);
drop function if exists public.hydrate_begin(uuid, uuid);
drop function if exists public.hydrate_commit_product(uuid, uuid, text, int, jsonb);
drop function if exists public.hydrate_fail_item(uuid, uuid, text, text, text, int, boolean);

drop table if exists public.catalog_selections;
drop table if exists public.catalog_inventory;
drop table if exists public.catalog_variants;

drop index if exists public.catalog_products_price_idx;
alter table public.catalog_products
  drop column if exists description_text, drop column if exists weight_g, drop column if exists package_weight_g,
  drop column if exists image_urls, drop column if exists hydrated_at, drop column if exists detail_hash, drop column if exists hydrated_job;
update public.catalog_products set detail_level = 'summary' where detail_level <> 'summary';

drop function if exists public._clean_text(text, int);
drop function if exists public._strip_html(text, int);
drop function if exists public._num_or_null(jsonb, numeric);

alter table public.sync_job_items drop constraint sync_job_items_item_key_check;
alter table public.sync_job_items add constraint sync_job_items_item_key_check check (item_key ~ '^page:[0-9]{1,4}$');
alter table public.sync_jobs drop constraint sync_jobs_kind_check;
alter table public.sync_jobs add constraint sync_jobs_kind_check check (kind in ('validate','token_refresh','discovery'));

-- S4 functions, verbatim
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

commit;
