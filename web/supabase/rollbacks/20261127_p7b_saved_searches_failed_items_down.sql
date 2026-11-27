-- Rollback for 20261127000013_p7b_saved_searches_failed_items.sql (local/dev use). Run as the database owner.
-- Removes saved searches and the failed list and restores the S7a behaviour. Saved searches are DELETED. Scheduled runs are
-- relabelled as ordinary searches so their history and points stay; dismissed entries go back to 'failed'.
-- The web and worker code must be reverted with it.
begin;

update public.sync_jobs set status = 'cancelled', finished_at = now(), locked_by = null, locked_node = null, lease_token = null,
       locked_at = null, heartbeat_at = null, lease_expires_at = null
 where kind = 'saved_search' and status in ('queued','running');

drop trigger if exists sync_jobs_refresh_breaker on public.sync_jobs;
drop function if exists public.saved_search_create(uuid, text, jsonb, smallint);
drop function if exists public.saved_search_set_schedule(uuid, smallint);
drop function if exists public.saved_search_delete(uuid);
drop function if exists public.saved_search_run(uuid);
drop function if exists public.enqueue_due_saved_searches();
drop function if exists public.job_should_yield(uuid, uuid);
drop function if exists public.failed_items(uuid, int);
drop function if exists public.request_retry_items(uuid, bigint[]);
drop function if exists public.dismiss_failed_items(uuid, bigint[]);
drop function if exists public._open_failures(uuid);

CREATE OR REPLACE FUNCTION public._job_terminal_failure(j sync_jobs, p_code text, p_msg text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if j.kind = 'validate' then
    update public.connections
       set status = 'error', status_code = left(p_code, 40), status_message = left(public.redact_text(p_msg), 300), last_error_at = now()
     where id = j.connection_id and status = 'verifying';
  elsif j.kind = 'webhook_sync' then
    update public.connections set webhook_state = 'off' where id = j.connection_id and webhook_state = 'pending';
  end if;
  perform public._job_event(j, 'job_failed', 'error', 'workspace', coalesce(p_msg, 'Job failed'), jsonb_build_object('kind', j.kind, 'code', left(p_code, 40), 'attempt', j.attempts));
end $function$
;

CREATE OR REPLACE FUNCTION public.complete_job(p_job uuid, p_token uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs; final text; visible boolean;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then return false; end if;
  visible := j.kind in ('discovery','hydrate','refresh','webhook_refresh');
  final := case when j.cancel_requested then 'cancelled'
                when visible and exists (select 1 from public.sync_job_items i where i.job_id = j.id and i.status in ('failed','dead')) then 'partially_failed'
                else 'succeeded' end;
  update public.sync_jobs
     set status = final, finished_at = now(), locked_by = null, locked_node = null, lease_token = null, locked_at = null,
         heartbeat_at = null, lease_expires_at = null, error_code = null, error_message = null
   where id = j.id;
  perform public._job_event(j, case final when 'succeeded' then 'job_succeeded' when 'partially_failed' then 'job_partial' else 'job_cancelled' end, 'info',
                            case when visible then 'workspace' else 'admin' end,
                            case final when 'succeeded' then 'Job completed'
                                       when 'partially_failed' then case when j.kind = 'discovery' then 'Job completed with failed pages' else 'Job completed with failed products' end
                                       else 'Job superseded' end,
                            jsonb_build_object('kind', j.kind, 'attempt', j.attempts));
  return true;
end $function$
;

CREATE OR REPLACE FUNCTION public.cancel_sync_job(p_job uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into j from public.sync_jobs where id = p_job for update;
  if not found or j.kind not in ('discovery','hydrate','refresh','webhook_refresh') or not public.is_member(j.workspace_id, 'member') then
    raise exception 'insufficient privilege' using errcode = '42501';
  end if;
  if j.status = 'queued' then
    update public.sync_jobs set status = 'cancelled', finished_at = now() where id = j.id;
  elsif j.status = 'running' then
    update public.sync_jobs set cancel_requested = true where id = j.id;
  else
    return j.status;
  end if;
  perform public._emit_event(j.workspace_id, j.connection_id, auth.uid(), 'sync_cancel_requested', 'info', 'workspace',
                             case j.kind when 'hydrate' then 'Product details cancelled' when 'discovery' then 'Discovery cancelled' else 'Product update cancelled' end,
                             jsonb_build_object('kind', j.kind), null);
  return case when j.status = 'queued' then 'cancelled' else 'cancelling' end;
end $function$
;

CREATE OR REPLACE FUNCTION public.request_retry_failed(p_job uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs; c public.connections; pages int[]; pids text[]; jid uuid; new_kind text;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into j from public.sync_jobs where id = p_job;
  if not found or j.kind not in ('discovery','hydrate','refresh','webhook_refresh') or not public.is_member(j.workspace_id, 'member') then
    raise exception 'insufficient privilege' using errcode = '42501';
  end if;
  select * into c from public.connections where id = j.connection_id for update;
  if c.status <> 'active' then raise exception 'connection_not_active' using errcode = '55000'; end if;
  new_kind := case when j.kind = 'discovery' then 'discovery' else 'hydrate' end;
  if exists (select 1 from public.sync_jobs where connection_id = c.id and kind = new_kind and status in ('queued','running')) then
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
end $function$
;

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
  perform public._webhook_reset(new.workspace_id, new.id);
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.sync_jobs_refresh_breaker()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare n smallint; waits smallint;
begin
  if new.status in ('succeeded','partially_failed') then
    update public.connections
       set refresh_failures = case when new.kind = 'refresh' then 0 else refresh_failures end,
           refresh_wait_until = null, refresh_wait_count = 0, refresh_wait_reason = null
     where id = new.connection_id
       and (refresh_wait_count <> 0 or refresh_wait_until is not null or (new.kind = 'refresh' and refresh_failures <> 0));
  elsif new.status = 'failed' and coalesce(new.error_code, '') in ('cj_unavailable','ip_limit','rate_limit','quota') then
    -- CJ's side, not the user's settings: wait longer each time (30 min doubling to 6 h) and never switch updates off for it
    update public.connections
       set refresh_wait_count = least(refresh_wait_count + 1, 100),
           refresh_wait_until = now() + make_interval(mins => least(360, 30 * (2 ^ least(refresh_wait_count, 10))::int)),
           refresh_wait_reason = new.error_code
     where id = new.connection_id and status not in ('disconnecting','disconnected')
    returning refresh_wait_count into waits;
    -- what this run did not update is due again as soon as the wait ends, not a whole interval later
    update public.catalog_tracked t set refresh_attempted_at = null
     where t.workspace_id = new.workspace_id and (new.params -> 'pids') ? t.cj_pid
       and not exists (select 1 from public.sync_job_items i where i.job_id = new.id and i.item_key = 'pid:' || t.cj_pid and i.status = 'succeeded');
    if waits = 1 then
      perform public._emit_event(new.workspace_id, new.connection_id, null, 'refresh_waiting', 'warn', 'workspace',
                                 'Automatic updates are waiting for CJ', jsonb_build_object('code', new.error_code), null);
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
  end if;
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.discovery_begin(p_job uuid, p_token uuid)
 RETURNS TABLE(conn_status text, done_pages integer[], points_used integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare j public.sync_jobs := public._job_for_state(p_job, p_token);
begin
  if j.kind <> 'discovery' then raise exception 'invalid job kind' using errcode = '22023'; end if;
  select status into conn_status from public.connections where id = j.connection_id;
  select coalesce(array_agg(substring(item_key from 6)::int order by substring(item_key from 6)::int), '{}') into done_pages
    from public.sync_job_items where job_id = j.id and status in ('succeeded','dead');
  points_used := j.points_used;
  perform public._job_event(j, 'sync_started', 'info', 'workspace', 'Discovery started', jsonb_build_object('kind', 'discovery', 'attempt', j.attempts));
  return next;
end $function$
;

CREATE OR REPLACE FUNCTION public.discovery_commit_page(p_job uuid, p_token uuid, p_page integer, p_pages_planned integer, p_points integer, p_rows jsonb)
 RETURNS TABLE(inserted integer, updated integer, unchanged integer, rejected integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
end $function$
;

CREATE OR REPLACE FUNCTION public.discovery_fail_page(p_job uuid, p_token uuid, p_page integer, p_code text, p_message text, p_points integer)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
end $function$
;

drop function if exists public._record_unreached(public.sync_jobs, text);

create trigger sync_jobs_refresh_breaker after update of status on public.sync_jobs
  for each row when (new.kind in ('refresh','webhook_refresh') and old.status is distinct from new.status)
  execute function public.sync_jobs_refresh_breaker();

update public.sync_jobs set kind = 'discovery' where kind = 'saved_search';
alter table public.sync_jobs drop constraint sync_jobs_kind_check;
alter table public.sync_jobs add constraint sync_jobs_kind_check
  check (kind in ('validate','token_refresh','discovery','hydrate','refresh','webhook_refresh','webhook_sync'));
drop index if exists public.sync_jobs_search_idx;
alter table public.sync_jobs drop column search_id;

update public.sync_job_items set status = 'failed' where status = 'dismissed';
alter table public.sync_job_items drop constraint sync_job_items_status_check;
alter table public.sync_job_items add constraint sync_job_items_status_check
  check (status in ('pending','running','succeeded','failed','dead','retried'));

drop table public.saved_searches;
drop function if exists public._saved_search_params(jsonb);

commit;
