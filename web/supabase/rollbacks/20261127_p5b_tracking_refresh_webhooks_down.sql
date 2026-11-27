-- Rollback for 20261127000007_p5b_tracking_refresh_webhooks.sql (local/dev use; DESTROYS tracked products, pending webhooks and
-- refresh history). Run as the database owner. Anything registered or subscribed at CJ stays there until it expires: turn alerts
-- off in the app BEFORE rolling back if that matters. Restores the S5a functions and CHECKs.
begin;

delete from public.sync_jobs where kind in ('refresh','webhook_refresh','webhook_sync');

drop trigger if exists connection_secrets_webhook_off on public.connection_secrets;
drop trigger if exists connections_removed_cleanup on public.connections;
drop trigger if exists sync_jobs_refresh_breaker on public.sync_jobs;
drop function if exists public.connection_secrets_webhook_off();
drop function if exists public.connections_removed_cleanup();
drop function if exists public.sync_jobs_refresh_breaker();

drop function if exists public.catalog_track_set(uuid, text[], boolean);
drop function if exists public.connection_set_refresh(uuid, smallint);
drop function if exists public.connection_set_webhooks(uuid, boolean);
drop function if exists public.inbox_insert_webhook(uuid, text, text, text);
drop function if exists public.enqueue_due_refreshes();
drop function if exists public.enqueue_due_webhook_refreshes(int);
drop function if exists public.enqueue_due_webhook_syncs();
drop function if exists public.webhook_sync_begin(uuid, uuid);
drop function if exists public.webhook_sync_registered(uuid, uuid);
drop function if exists public.webhook_sync_subscribed(uuid, uuid, text[], text[]);
drop function if exists public.webhook_sync_unsubscribed(uuid, uuid, text[]);
drop function if exists public.webhook_sync_disabled(uuid, uuid);
drop function if exists public.webhook_inbox_pending(int);
drop function if exists public.webhook_inbox_resolve(bigint, boolean, text[], text[]);
drop function if exists public._webhook_reset(uuid, uuid);

drop table if exists public.webhook_hints;
drop table if exists public.webhook_inbox;
drop table if exists public.catalog_tracked;

drop index if exists public.sync_jobs_ws_kind_idx;
alter table public.sync_jobs drop constraint sync_jobs_kind_check;
alter table public.sync_jobs add constraint sync_jobs_kind_check check (kind in ('validate','token_refresh','discovery','hydrate'));
update public.connections set webhook_state = 'off' where webhook_state <> 'off';
alter table public.connections drop constraint connections_webhook_state_check;
alter table public.connections add constraint connections_webhook_state_check check (webhook_state in ('off','pending','on','closed'));
alter table public.connections drop column if exists refresh_every_hours, drop column if exists refresh_failures, drop column if exists refresh_paused_reason;

-- S5a / S2a functions, verbatim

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

create or replace function public._job_terminal_failure(j public.sync_jobs, p_code text, p_msg text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if j.kind = 'validate' then
    update public.connections
       set status = 'error', status_code = left(p_code, 40), status_message = left(public.redact_text(p_msg), 300), last_error_at = now()
     where id = j.connection_id and status = 'verifying';
  end if;
  perform public._job_event(j, 'job_failed', 'error', 'workspace', coalesce(p_msg, 'Job failed'), jsonb_build_object('kind', j.kind, 'code', left(p_code, 40), 'attempt', j.attempts));
end $$;

commit;
