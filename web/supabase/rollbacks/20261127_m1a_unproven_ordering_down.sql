-- Rolls back 20261127000016. Searches already moved to the default order stay there until saved again.
begin;
create or replace function public._saved_search_params(p jsonb) returns jsonb
language sql immutable set search_path = pg_catalog, public as $$
  select public._discovery_params(p) || jsonb_build_object('orderBy', 3)
$$;
delete from supabase_migrations.schema_migrations where version = '20261127000016';
commit;
