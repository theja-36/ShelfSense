-- Milestone 1 / A. CJ's "newest first" ordering (orderBy 3) did not work in a real recording (docs/06 §9.25), so saved
-- searches stop asking for it and use CJ's default order, whatever the caller sends.
create or replace function public._saved_search_params(p jsonb) returns jsonb
language sql immutable set search_path = pg_catalog, public as $$
  select public._discovery_params(p) || jsonb_build_object('orderBy', 0)
$$;

update public.saved_searches set params = params || '{"orderBy": 0}'::jsonb where params ->> 'orderBy' = '3';
-- past runs too: retrying a failed page copies its job's settings, and matching a later success compares them
update public.sync_jobs set params = params || '{"orderBy": 0}'::jsonb
 where kind in ('discovery', 'saved_search') and params ->> 'orderBy' = '3';
