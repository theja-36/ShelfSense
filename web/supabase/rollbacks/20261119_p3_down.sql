-- Manual rollback of Phase 3 / S1 (NOT applied automatically). Run in the SQL editor / psql as postgres.
drop function if exists public.emit_integration_event(uuid, text, text, text, text, jsonb, text);
drop function if exists public.connection_purge(uuid);
drop function if exists public.connection_store_derived(uuid, text, text);
drop function if exists public.connection_read_secret(uuid, text);
drop function if exists public.connection_assign_node(uuid, uuid);
drop function if exists public.connection_store_secret(uuid, text);
drop function if exists public.connection_create(uuid, text, text, smallint);
drop function if exists public._calling_role();
drop function if exists public._emit_event(uuid, uuid, uuid, text, text, text, text, jsonb, text);
-- deleting connection_secrets rows first removes the Vault ciphertext via the trigger
delete from public.connection_secrets;
drop table if exists public.integration_events;
drop table if exists public.connection_secrets;
drop table if exists public.connection_private;
drop table if exists public.connections;
drop table if exists public.worker_nodes;
drop function if exists public.connection_secrets_purge_vault();
drop function if exists public.integration_events_sanitize();
drop function if exists public.integration_events_immutable();
-- foundations
drop function if exists public.audit_write(uuid, text, text, jsonb);
create policy audit_insert on public.audit_log for insert to authenticated
  with check (public.is_member(workspace_id, 'member') and actor = auth.uid());
grant insert on public.audit_log to authenticated;
grant usage, select on sequence public.audit_log_id_seq to authenticated;
drop function if exists public.is_platform_admin();
drop table if exists public.platform_admins;
drop function if exists public.redact_text(text);
drop function if exists public.set_updated_at();
-- role cj_worker is left in place (drop manually if no node roles remain)
