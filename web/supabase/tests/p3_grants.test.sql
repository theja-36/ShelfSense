-- Phase 3 grant audit: nothing sensitive is reachable through the Data API roles by accident.
begin;
create extension if not exists pgtap with schema extensions;
select plan(32);

-- 1–7: Data API roles have NO write access to any Phase 3 table (and audit_log)
select ok(not has_table_privilege('authenticated', 'public.connections', 'INSERT,UPDATE,DELETE'), 'authenticated cannot write connections');
select ok(not has_table_privilege('authenticated', 'public.connection_private', 'SELECT,INSERT,UPDATE,DELETE'), 'authenticated has nothing on connection_private');
select ok(not has_table_privilege('authenticated', 'public.connection_secrets', 'SELECT,INSERT,UPDATE,DELETE'), 'authenticated has nothing on connection_secrets');
select ok(not has_table_privilege('authenticated', 'public.integration_events', 'INSERT,UPDATE,DELETE'), 'authenticated cannot write integration_events');
select ok(not has_table_privilege('authenticated', 'public.worker_nodes', 'INSERT,UPDATE,DELETE'), 'authenticated cannot write worker_nodes');
select ok(not has_table_privilege('authenticated', 'public.platform_admins', 'SELECT,INSERT,UPDATE,DELETE'), 'authenticated has nothing on platform_admins');
select ok(not has_table_privilege('authenticated', 'public.audit_log', 'INSERT,UPDATE,DELETE'), 'authenticated cannot write audit_log');

-- 8–13: anon has nothing
select ok(not has_table_privilege('anon', 'public.connections', 'SELECT'), 'anon cannot read connections');
select ok(not has_table_privilege('anon', 'public.connection_private', 'SELECT'), 'anon cannot read connection_private');
select ok(not has_table_privilege('anon', 'public.connection_secrets', 'SELECT'), 'anon cannot read connection_secrets');
select ok(not has_table_privilege('anon', 'public.integration_events', 'SELECT'), 'anon cannot read integration_events');
select ok(not has_table_privilege('anon', 'public.worker_nodes', 'SELECT'), 'anon cannot read worker_nodes');
select ok(not has_table_privilege('anon', 'public.audit_log', 'SELECT'), 'anon cannot read audit_log');

-- 14–15: worker_nodes exposes only non-sensitive columns
select ok(has_column_privilege('authenticated', 'public.worker_nodes', 'label', 'SELECT'), 'worker label is readable');
select ok(not has_column_privilege('authenticated', 'public.worker_nodes', 'db_role', 'SELECT'), 'worker db_role is NOT readable');

-- 16: new tables are not auto-exposed (auto_expose_new_tables=false + default privileges)
create table public.zz_scratch (id int);
select ok(not has_table_privilege('authenticated', 'public.zz_scratch', 'SELECT')
          and not has_table_privilege('anon', 'public.zz_scratch', 'SELECT'), 'a freshly created public table is NOT reachable by anon/authenticated');
create function public.zz_scratch_fn() returns int language sql as $$ select 1 $$;
select ok(not has_function_privilege('anon', 'public.zz_scratch_fn()', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.zz_scratch_fn()', 'EXECUTE'), 'a freshly created function is NOT executable by anon/authenticated');

-- 18–: function execute matrix
select ok(not has_function_privilege('authenticated', 'public.connection_read_secret(uuid,text)', 'EXECUTE'), 'authenticated cannot execute connection_read_secret');
select ok(not has_function_privilege('anon', 'public.connection_read_secret(uuid,text)', 'EXECUTE'), 'anon cannot execute connection_read_secret');
select ok(not has_function_privilege('authenticated', 'public.connection_purge(uuid)', 'EXECUTE'), 'authenticated cannot execute connection_purge');
select ok(not has_function_privilege('authenticated', 'public.connection_store_derived(uuid,text,text)', 'EXECUTE'), 'authenticated cannot execute connection_store_derived');
select ok(not has_function_privilege('authenticated', 'public.connection_assign_node(uuid,uuid)', 'EXECUTE'), 'authenticated cannot execute connection_assign_node');
select ok(not has_function_privilege('authenticated', 'public.emit_integration_event(uuid,text,text,text,text,jsonb,text)', 'EXECUTE'), 'authenticated cannot emit events directly');
select ok(not has_function_privilege('authenticated', 'public._emit_event(uuid,uuid,uuid,text,text,text,text,jsonb,text)', 'EXECUTE'), 'authenticated cannot call the internal emitter');
select ok(not has_function_privilege('service_role', 'public.connection_read_secret(uuid,text)', 'EXECUTE'), 'service_role cannot decrypt either (web tier has no decrypt path)');
select ok(has_function_privilege('authenticated', 'public.connection_create(uuid,text,text,smallint)', 'EXECUTE'), 'authenticated may call connection_create (admin check is inside)');
select ok(has_function_privilege('authenticated', 'public.connection_store_secret(uuid,text)', 'EXECUTE'), 'authenticated may call connection_store_secret (write-only)');
select ok(not has_function_privilege('anon', 'public.connection_create(uuid,text,text,smallint)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.connection_store_secret(uuid,text)', 'EXECUTE'), 'anon cannot create/store');
select ok(has_function_privilege('sync_worker', 'public.connection_read_secret(uuid,text)', 'EXECUTE'), 'sync_worker group can execute connection_read_secret');
select ok(not has_function_privilege('sync_worker', 'public.connection_create(uuid,text,text,smallint)', 'EXECUTE'), 'sync_worker cannot create connections');

-- audit_log: the forgeable insert policy is gone
select is((select count(*)::int from pg_policies where schemaname='public' and tablename='audit_log' and cmd='INSERT'), 0, 'audit_log has no INSERT policy');
select ok(has_function_privilege('authenticated', 'public.audit_write(uuid,text,text,jsonb)', 'EXECUTE'), 'audit_write is the only audit entry point');

select * from finish();
rollback;
