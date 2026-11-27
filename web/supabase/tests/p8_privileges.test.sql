-- Client roles hold no table privilege beyond SELECT / INSERT / UPDATE / DELETE. Checks every public table, including
-- tables added later.
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

-- table-level privileges held by `who` on any public table or view, limited to `privs`
create or replace function pg_temp.held(who text, privs text[]) returns setof text language sql as $$
  select c.relname || ':' || p
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join unnest(privs) p
   where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and has_table_privilege(who, c.oid, p)
   order by 1
$$;

create or replace function pg_temp.extras() returns text[] language sql as $$
  select array['TRUNCATE', 'REFERENCES', 'TRIGGER']
       || case when current_setting('server_version_num')::int >= 170000 then array['MAINTAIN'] else '{}'::text[] end
$$;

select is_empty($$ select pg_temp.held('authenticated', pg_temp.extras()) $$,
  'signed-in users hold no TRUNCATE, REFERENCES, TRIGGER or MAINTAIN on any public table');
select is_empty($$ select pg_temp.held('anon', pg_temp.extras()) $$,
  'anonymous users hold no TRUNCATE, REFERENCES, TRIGGER or MAINTAIN on any public table');

-- a table created by a migration from now on must not bring them back
create table public.p8_probe (id int);
select is_empty($$ select * from pg_temp.held('authenticated', pg_temp.extras()) as h where h like 'p8_probe:%' $$,
  'a new table gives signed-in users none of them');

-- behaviour: the statement itself is refused
set local role authenticated;
select throws_ok('truncate public.audit_log', '42501', null, 'a signed-in user cannot truncate the audit log');
select throws_ok('truncate public.workspace_settings', '42501', null, 'a signed-in user cannot truncate workspace settings');
select throws_ok('truncate public.workspace_products', '42501', null, 'a signed-in user cannot truncate saved products');
reset role;

-- the data privileges the app relies on are still there
select ok(has_table_privilege('authenticated', 'public.workspace_products', 'select,insert,update,delete'),
  'saved products keep their data privileges');
select ok(has_table_privilege('authenticated', 'public.audit_log', 'select'), 'the audit log stays readable (subject to row policies)');

select * from finish();
rollback;
