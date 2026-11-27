-- Rollback for 20261127000008_p5c_pipeline_bridge.sql (local/dev use; DESTROYS the list of products sent to the pipeline).
-- The catalog, approvals and saved copy are not touched. Run as the database owner. Restores writes on live_picks.
begin;
drop function if exists public.pipeline_set(uuid, text[], boolean);
drop function if exists public.pipeline_products(uuid);
drop table if exists public.pipeline_items;
grant insert, update, delete, truncate, references, trigger on public.live_picks to authenticated;
commit;
