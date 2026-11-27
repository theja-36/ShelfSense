-- Reverts 20261127000012_p7a_free_slot_on_delete.sql. The corrected slot counts stay: the old numbers were wrong.
begin;
drop trigger if exists connection_private_free_slot on public.connection_private;
drop function if exists public.connection_private_free_slot();
commit;
