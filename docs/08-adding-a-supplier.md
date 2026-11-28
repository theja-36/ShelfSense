# Adding a supplier

Written 2026-11-28 (milestone 1). CJ is the only supplier the product ships with. A made-up one, "Testco" (`worker/test/testco/`), is used by tests only and is the shortest complete example.

## Rules

1. **The workspace's own key.** Typed in the product, stored encrypted, sent only to that supplier. Never a platform key.
2. **Unknown is not zero.** Stock, price, delivery time or anything else the supplier did not give stays absent.
3. **No claim without proof.** Results are not "newest" unless a real answer showed the ordering works.
4. **Label mock data** *recorded*, *documented* or *invented* (`worker/test/fixtures/README.md`). A test fails on an unlabelled file.
5. **The supplier's own words are never stored or shown.** Failures use the adapter's fixed messages.

## What a supplier is made of

| Part | Where | What it says |
| --- | --- | --- |
| Registry row | a new migration: `insert into public.providers …` | key, name, key-format rules, costs, daily points, reserve, whether it has change alerts, speed per account level |
| Adapter | `worker/src/<key>/` | everything about the supplier's addresses, answer shapes, error codes and signatures |
| Engine list | `builtInSuppliers` in `worker/src/app.ts` | that the engine ships it |
| Web entry | `web/src/lib/suppliers/registry.ts` | title, help text, costs, abilities, for the screens |

The key is 2 to 20 characters: lower-case letters, digits or `_`, starting with a letter. App product ids are `<key>-<product id>`.

Costs are written in three places (adapter, row, web entry). `worker/test/unit/supplier-registry.test.ts` and `worker/test/integration/second-supplier.test.ts` fail when they differ.

## The contract

`worker/src/suppliers/contract.ts` is the reference. In short:

| Member | Required | Purpose |
| --- | --- | --- |
| `key`, `name`, `costs`, `capabilities`, `messages` | yes | who it is, what calls cost, what it can do, what failures say |
| `signIn` | yes | check the user's key |
| `access` | yes | a usable token: stored, renewed or new |
| `probe` | yes | a free call proving the token works |
| `search`, `productDetails` | yes | paid calls; the job reserves points first |
| `accountRef` | yes | one supplier account backs one workspace; include your key in the value |
| `alerts` | only if `capabilities.changeAlerts` | register, subscribe, verify and read change alerts |

`capabilities.stockLookup` and `capabilities.ordering` are `false` for every adapter. No method exists for them yet; add it to the contract with the first supplier that needs it.

Failures:
- throw `SupplierError(action, message, info)` where `action` says what the job should do (`worker/src/suppliers/errors.ts`);
- throw `ShapeError` when the call was answered (and charged) but cannot be read;
- anything else counts as a crash of that attempt.

An adapter must also:
- mask every token it handles with `registerSecret` (the engine already masks the user's key when it is read);
- never follow a redirect with a credential attached;
- pin the supplier's address in `config.ts`, as CJ's is, so a setting cannot send keys elsewhere;
- respect the supplier's rate limits.

## Steps

1. Write down what is known about the supplier, each fact marked recorded, documented or unknown.
2. Write the adapter and a mock of the supplier (labelled).
3. Add the adapter to `CASES` in `worker/test/unit/supplier-contract.test.ts`. Nothing else in that file should need to change.
4. Add the migration for the `providers` row, and its rollback.
5. Add it to `builtInSuppliers` and to the web registry.
6. Run the checks:
```bash
cd worker && npm run typecheck && npm run test:unit && npm run test:integration
cd web && npm run test:unit && npm run db:test && npx tsc --noEmit && npm run lint && npm run build
```

No job, queue function or table should need a change. If one does, the contract is missing something: change the contract first.

## What still needs work for a real second supplier

- **Screens.** Catalog, Sync and Usage show one supplier (`DEFAULT_SUPPLIER`). Choosing between suppliers is milestone 2. Much screen wording still says "CJ".
- **Change alerts.** Only CJ's address exists (`web/src/app/api/webhooks/cj/…`), and `inbox_insert_webhook` accepts only a base64 SHA-256 signature. A supplier with alerts needs its own web route, and a database change if it signs differently.
- **Local scripts** (`web/scripts/`) set up CJ only.
