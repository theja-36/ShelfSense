-- Hardening: client roles keep only the data privileges the app uses (SELECT / INSERT / UPDATE / DELETE, as granted per table).
--
-- The Phase 2 tables were created before p3a revoked the default privileges, so signed-in users still held TRUNCATE,
-- REFERENCES, TRIGGER and (PostgreSQL 17+) MAINTAIN on them. Row level security does not cover TRUNCATE. The Data API offers
-- none of these operations and no application code uses them, so they are only risk. live_picks kept MAINTAIN after S5c.
--
-- No row, policy or data privilege changes. service_role is not touched.
begin;

revoke truncate, references, trigger on all tables in schema public from anon, authenticated, public;

-- MAINTAIN (VACUUM, ANALYZE, CLUSTER, REINDEX, LOCK TABLE) does not exist before PostgreSQL 17.
do $$
begin
  if current_setting('server_version_num')::int >= 170000 then
    execute 'revoke maintain on all tables in schema public from anon, authenticated, public';
  end if;
end $$;

commit;
