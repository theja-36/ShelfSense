# Supplier data model

Written 2026-11-28 (milestone 1). Source of truth: `web/supabase/migrations/`, mainly `20261127000017_m1b_supplier_neutral.sql`.

## Suppliers

`providers` lists every outside service a workspace can connect: `kind` is `supplier` or `ai`. A supplier row carries its costs, daily points, reserve, speed per account level and whether it has change alerts. Signed-in users can read it; only a migration changes it. `connections.provider` points to it.

## Products belong to a supplier

A product id is unique only within its supplier, so records are keyed by **workspace + provider + the supplier's id**.

| Table | Holds | Key |
| --- | --- | --- |
| `catalog_products` | search summary and details | `workspace_id, provider, supplier_product_id` (unique) |
| `catalog_variants` | options, price, size, weight, stock source | `workspace_id, provider, supplier_variant_id` |
| `catalog_inventory` | stock by country | variant key + `country_code` |
| `catalog_selections` | ticked in the catalog | product key |
| `catalog_tracked` | kept up to date | product key |
| `pipeline_items` | chosen for the pipeline | product key |
| `ai_drafts` | the current Claude draft | product key |
| `ai_requests` | every Claude request and its cost | own id; names `provider`, `supplier_product_id` |
| `saved_searches` | stored filters and schedule | own id; names `provider` |

A product's `provider` must match its connection's. Deleting a product removes its variants, stock, selection, tracking, pipeline entry and draft.

In the web app one product is `<provider>-<supplier id>`, for example `cj-2027654017032966146`.

## Stock: known or unknown

`catalog_variants.stock_source` says where the answer came from, `stock_checked_at` when.

| `stock_source` | Meaning |
| --- | --- |
| `product_details` | the supplier's product details gave stock by country |
| `stock_lookup` | reserved for a separate stock call; nothing writes it yet |
| `not_provided` | the supplier gave none: **unknown** |
| empty | details not loaded |

No inventory row, or a row with an empty quantity, means unknown. Neither is ever read, shown or exported as 0. Real CJ sent no stock with product details, so real CJ stock is unknown.

## Points

Each supplier is its own pool: `budget_usage`, `budget_ledger`, `budget_reservations`, `budget_overrides` and `workspace_budget_caps` name it in `pool`. A cap on one supplier does not affect another.

## Who can do what

- Row-level security limits every table to the members of its workspace.
- Users change data only through database functions that check membership and role.
- The engine's role `sync_worker` has no table access, only its own functions. Login roles are named `cj_worker_<label>` (kept from before) and are members of it.

## Rollback of migration 17

It restores the CJ-named structure and functions. It **refuses to run** if any data belongs to a supplier other than CJ. Stop the web app and the engine first, and use the code from before milestone 1 afterwards.

Local database, from `web/`:
```bash
docker exec -i supabase_db_arcatic-inventory psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/rollbacks/20261127_m1b_supplier_neutral_down.sql
```
```bash
docker exec -i supabase_db_arcatic-inventory psql -U postgres -d postgres -c "delete from supabase_migrations.schema_migrations where version='20261127000017'"
```

Not restored by rollback: where a stock figure came from and when it was checked (the old structure has no place for it).
