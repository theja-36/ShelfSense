-- A sync engine's account slot was only given back by disconnect and purge. A connection removed by deletion (an owner
-- deleting the workspace through the Data API cascades to it) kept the slot for ever, until the engine looked full.
begin;

-- connection_private is where a slot is recorded; disconnect and purge clear worker_node_id first, so nothing is freed twice.
create or replace function public.connection_private_free_slot() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.worker_nodes set assigned_accounts = greatest(assigned_accounts - 1, 0) where id = old.worker_node_id;
  return old;
end $$;
revoke all on function public.connection_private_free_slot() from public, anon, authenticated;
create trigger connection_private_free_slot after delete on public.connection_private
  for each row when (old.worker_node_id is not null) execute function public.connection_private_free_slot();

-- Repair counts that already drifted. Taking a slot updates worker_nodes first, so holding this lock keeps the count exact.
lock table public.worker_nodes in exclusive mode;
update public.worker_nodes w
   set assigned_accounts = least(w.capacity_accounts, (select count(*)::int from public.connection_private p where p.worker_node_id = w.id))
 where w.assigned_accounts is distinct from least(w.capacity_accounts, (select count(*)::int from public.connection_private p where p.worker_node_id = w.id));

commit;
