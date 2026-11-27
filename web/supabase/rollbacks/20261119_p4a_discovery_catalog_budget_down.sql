-- Rollback for 20261119000005_p4a_discovery_catalog_budget.sql (local/dev use; DESTROYS the catalog, items and budget history).
-- Run as the database owner. Restores the S2a complete_job and the S2 job-kind CHECK.
begin;

-- discovery jobs cannot exist without the new kind: remove them (and their items) first
delete from public.sync_jobs where kind = 'discovery';

drop function if exists public.enqueue_discovery(uuid, jsonb, text);
drop function if exists public.cancel_sync_job(uuid);
drop function if exists public.request_retry_failed(uuid);
drop function if exists public.budget_status(uuid);
drop function if exists public.reserve_budget(uuid, uuid, int, text);
drop function if exists public.settle_budget(uuid, uuid, uuid, int);
drop function if exists public.release_reservation(uuid, uuid, uuid);
drop function if exists public.expire_budget_reservations();
drop function if exists public.discovery_begin(uuid, uuid);
drop function if exists public.discovery_commit_page(uuid, uuid, int, int, int, jsonb);
drop function if exists public.discovery_fail_page(uuid, uuid, int, text, text, int);
drop function if exists public._budget_remaining(uuid, int, smallint);
drop function if exists public._discovery_params(jsonb);
drop function if exists public._budget_limit(int, smallint);
drop function if exists public._budget_resets_at();
drop function if exists public._budget_period_key();

drop table if exists public.budget_reservations;
drop table if exists public.budget_ledger;
drop table if exists public.budget_usage;
drop function if exists public.budget_ledger_immutable();
drop table if exists public.catalog_products;
drop table if exists public.sync_job_items;

alter table public.sync_jobs drop column if exists title, drop column if exists pages_planned, drop column if exists points_used;
alter table public.sync_jobs drop constraint sync_jobs_kind_check;
alter table public.sync_jobs add constraint sync_jobs_kind_check check (kind in ('validate','token_refresh'));

-- S2a complete_job, verbatim
create or replace function public.complete_job(p_job uuid, p_token uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.sync_jobs; final text;
begin
  select * into j from public._job_fence(p_job, p_token);
  if j.id is null then return false; end if;
  final := case when j.cancel_requested then 'cancelled' else 'succeeded' end;
  update public.sync_jobs
     set status = final, finished_at = now(), locked_by = null, locked_node = null, lease_token = null, locked_at = null,
         heartbeat_at = null, lease_expires_at = null, error_code = null, error_message = null
   where id = j.id;
  perform public._job_event(j, case when final = 'succeeded' then 'job_succeeded' else 'job_cancelled' end, 'info', 'admin',
                            case when final = 'succeeded' then 'Job completed' else 'Job superseded' end, jsonb_build_object('kind', j.kind, 'attempt', j.attempts));
  return true;
end $$;
revoke all on function public.complete_job(uuid, uuid) from public, anon, authenticated;
grant execute on function public.complete_job(uuid, uuid) to cj_worker;

commit;
