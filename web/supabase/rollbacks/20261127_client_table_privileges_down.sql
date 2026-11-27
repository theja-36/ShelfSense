-- Rollback for 20261127000009_client_table_privileges.sql (local/dev use). No data is touched. Run as the database owner.
-- Gives signed-in users back exactly the extra table privileges they held before; anon held none.
-- If you also roll back 20261127000008, run this file first.
begin;

grant truncate, references, trigger on
  public.audit_log, public.enrichments, public.profiles, public.workspace_invites, public.workspace_members,
  public.workspace_products, public.workspace_settings, public.workspaces
  to authenticated;

do $$
begin
  if current_setting('server_version_num')::int >= 170000 then
    execute 'grant maintain on public.audit_log, public.enrichments, public.live_picks, public.profiles, public.workspace_invites,
      public.workspace_members, public.workspace_products, public.workspace_settings, public.workspaces to authenticated';
  end if;
end $$;

commit;
