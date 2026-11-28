# Arcatic sync worker

Claims jobs from the Postgres queue (`public.sync_jobs`) and talks to each workspace's supplier (and to Anthropic) with that workspace's **own** credentials.

## Suppliers
Jobs know only the contract in `src/suppliers/`. Everything about CJ is in `src/cj/`; the database names the supplier of each job (`_provider`) and the engine picks that adapter. CJ is the only supplier shipped. Tests also run a made-up one (`test/testco/`). To add one, see `docs/08-adding-a-supplier.md`; the data model and rollback are in `docs/09-data-model.md`.

* The worker's database role (`cj_worker_<label>`, a member of `sync_worker`) has **no table grants**; it can only call SECURITY DEFINER functions from `web/supabase/migrations/`.
* Secrets are read from / written to Supabase Vault only through those functions, are never logged (exact-value registry + pattern redaction on every log call), and never leave the process except to the company that issued them (CJ keys to CJ, Anthropic keys to Anthropic).
* `CJ_BASE_URL` is pinned: unset = real CJ; only `localhost` is accepted, and only with `ALLOW_TEST_CJ_BASE_URL=1` (the mock).

## Local run (no real credentials, no network beyond localhost)
```bash
cd web && npm run db:start                              # local Supabase
bash scripts/create-worker-role.sh dev-node --write-env  # local login role + worker/.env (mode 600, gitignored)
cd ../worker && npm install
npm run mock-cj                                          # terminal A: mock CJ on 127.0.0.1:8899
npm run worker                                           # terminal B: the worker
cd ../web && bash scripts/dev-connect.sh valid           # terminal C: creates a test user + connection + mock key
```
`dev-connect.sh` scenarios: `none` (workspace with no connection, to try the Connect dialog in the UI) `valid invalid suspended iplimit ratelimit 429 flaky 503 hang badshape`. Open `/app/settings/integrations` (web dev server) to watch the card.

## Anthropic keys (S8a)
The `validate` job also checks a workspace's Anthropic key with one free call (list models). Nothing is generated. These checks take no CJ account slot.
* `ARCATIC_ANTHROPIC_BASE_URL`: unset = the real API; only `localhost` is accepted, and only with `ALLOW_TEST_ANTHROPIC_BASE_URL=1`. In test mode with no URL the engine makes no Anthropic calls. Production needs neither setting. `ANTHROPIC_*` environment variables are ignored.
* Local mock: `npm run mock-anthropic` (127.0.0.1:8898), with the two settings above on the worker. Connect a made-up key such as `sk-ant-api03-goodfake0123456789abcd`. Markers: `mockrevoked` · `mockforbidden` · `mockbilling` · `mock429` · `mock529` · `mockflaky` · `mockhang` · `mockslow` · `mockhtml` · `mockredirect`.

## Writing listing copy (S8b)
An `ai_copy` job asks Claude (`claude-sonnet-5-5`) for one draft for one pipeline product, with the workspace's own key. Only the title, category, option names, weight and size are sent (`src/copy/prompt.ts`). The draft is checked by word lists (`src/copy/checks.ts`); a flagged draft cannot be exported.
* The request is marked "sent" before it leaves and is never sent twice. Without a known answer it is counted at the full hold ($0.15). Limits (monthly dollars, 20 an hour) are enforced in the database.
* `ANTHROPIC_COPY_TIMEOUT_MS` (default 90000).
* Mock markers for writing: `mockrejectwrite` · `mockbroke` · `mockwait` · `mock500` · `mockcut` · `mockhangwrite` · `mockslowwrite` · `mockrefuse` · `mocktrunc` · `mockjunk` · `mockclaims` · `mockfallback`.

## Discovery (S4)
Open `/app/sync` in the web app, pick filters and pages, **Start sync**. The `discovery` job pages CJ `product/listV2` (50 points per page, one budget reservation per page) and commits each page atomically into `catalog_products` (summary fields only).
* `DISCOVERY_MAX_POINTS` (int 50–5000, default 500): hard stop for the points one run may spend. The web UI itself caps a run at 5 pages; SQL clamps again.
* Daily budget: 60% of the CJ points total (default 50,000 when CJ has not reported one), UTC day; `npm run db:budget-check` (in `web/`) hammers it from parallel sessions.
* Mock CJ serves a 250-product catalog (`MOCK-0001..0250`) and the markers below (put them inside the fake API key; ones ending in a number need a terminator such as `mockquota1_` because the key gets random hex appended):
  `mocklist503` (list always 503) · `mocklistflaky` (first 2 list calls 503) · `mocklistslow` (400 ms) · `mocklistsnail` (2.5 s, for kill -9 tests) · `mockquotaN` (one HTTP 429 on list call N+1) · `mockbadpageN` (page N answers 200 in an unreadable shape) · `mocktokexpire` (first list call says the token expired) · `mocklistempty` · `mocklistbad400`.
* listV2 shape was checked against real CJ (S9a, `test/fixtures/cj/`; notes in `src/cj/schemas.ts`). Category names need `features=enable_category`. Supplier, delivery time and creation date came back empty. `orderBy=3` is **not** newest first.

## Hydrate (S5a)
Select products in `/app/catalog` and press **Load details**. The `hydrate` job calls CJ `product/query` once per product (10 points, one budget reservation each) and commits product detail, variants and stock per country atomically. **Real CJ sent no stock with product details** (S9a), so stock is unknown for real products. At most 25 products per run; each product is tried 3 times, then dead-lettered, and the run goes on (`partially_failed` if any product failed). Re-running is idempotent (unchanged content writes nothing). `DISCOVERY_MAX_POINTS` also caps one hydrate run.
* "Not found" (CJ code 1602001) is charged like any call (real CJ does), dead at once, and marks the catalog product unavailable. A 200 in an unreadable shape is charged and retried up to 3 times.
* Extra mock CJ markers (inside the fake API key): `mockdetail503` · `mockdetailflaky` (first 2 detail calls 503) · `mockdetailslow` (400 ms) · `mockdetailsnail` (2.5 s, for kill -9 tests) · `mockgone` (product numbers that are multiples of 13 are "not found") · `mockbaddetail` (multiples of 11 answer 200 in an unreadable shape) · `mockstock` (stock by country; without it stock is empty, like real CJ) · `mockdetailmutate` (stock changes on every call) · `mockdetailbad400` · `mocktokexpire` (also expires the token on the first detail call).
* Product text is never logged: logs carry ids, counts and outcomes only. `npm run db:leak-check` (in `web/`) includes a product-text canary through this path.
* `product/query` shape was checked against real CJ (S9a, `test/fixtures/cj/`), except stock by country, which comes from CJ's docs only.

## Scheduled updates and change alerts (S5b)
Track products in `/app/catalog`, then switch on what you want under **Automatic updates** on `/app/sync` (admin only; both off by default).
* Job kinds: `refresh` (schedule), `webhook_refresh` (verified alerts, coalesced), `webhook_sync` (register / subscribe / unsubscribe / cancel at CJ). The worker also processes the webhook inbox on its maintenance tick; it is the only component that reads the signing key.
* `WEBHOOK_BASE_URL`: public `https` address of the web app, used to build the callback URL. Unset = alerts cannot be turned on (`webhook_url_missing`); scheduled refresh still works. `http://127.0.0.1:<port>` is accepted only in test mode (mock CJ).
* `WEBHOOK_COALESCE_SECONDS` (0-3600, default 600): quiet window before changed products are re-read.
* Local run: `WEBHOOK_BASE_URL=http://127.0.0.1:3000 WEBHOOK_COALESCE_SECONDS=5 npm run worker`, then send a signed test alert to the mock:
```bash
curl -X POST http://127.0.0.1:8899/__emit -H 'content-type: application/json' -d '{"user":"CJUser7777","type":"PRODUCT","params":{"pid":"MOCK-0001"}}'
```
  `user` is the part of the fake API key before `@`; add `"badSign":true` for a forged one.
* Extra mock markers: `mockwebhookbad` (callback refused) · `mockwebhook503` · `mocksubrefuse` (some products refused) · `mocksublimit` (subscription limit error) · `mocksubsnail` (slow subscribe, for kill -9 tests).
* Webhook shapes and error codes are **assumed from CJ's public docs**; verified against real CJ in S9. Before connecting a real account, check how `/webhook/set` treats topics that are left out.

## Recording real CJ answers (S9a)
Run by the account owner, on their own computer, in a terminal window. It needs `npm install` and nothing else: no database, no engine, no web app.
```bash
npm run record-cj
```
* Asks for the CJ API key at a hidden prompt. The key is not taken from a file, argument or environment variable, and is never written.
* Calls: sign in, renew token, categories, 4 searches, 3 product details, 1 missing product (charged too). About 240 points, never more than 300. Never logout, webhooks, subscriptions or orders.
* Writes `cj-recordings/<time>/` at the project root (not tracked by git): `report.md` (which assumptions held) and one JSON file per answer.
* Removed from the files: key, tokens, account id, request ids, points balance, supplier names, "my product" flags, products visible only to the account, IP and email addresses. If a key, token or account id would still be saved, everything is deleted. Product ids, names, prices and descriptions are kept: look through the files before sharing them with anyone.
* `CJ_RECORD_BASE_URL` points it at the mock for testing (localhost only).

A second set of calls asks what the first left open:
```bash
npm run record-cj-more
```
* Sign in, CJ's stock call (`product/stock/getInventoryByPid`) for 2 products, and 3 searches: listed in the last 30 days, CJ's "new products", and one nonsense word. About 170 points, never more than 200.
* Same hidden prompt and same removals; writes `cj-recordings/<time>-more/`.

## Tests
Mock data is labelled recorded, documented or invented (`test/fixtures/README.md`).
```bash
npm run typecheck && npm run test:unit        # no database needed
npm run test:integration                      # needs local Supabase; spawns real worker processes and a mock CJ
npm run test:leak                             # worker-path secret-leak scan (also part of `npm run db:leak-check` in web/)
```

## Docker (local build only in S2)
```bash
docker build -t arcatic-worker:dev .
```
The container runs as a non-root user, has no inbound port, and exits 0 on SIGTERM after releasing its running job.
Production hardening (network-restricted DB role, per-node roles, rotation, static egress IP) is part of S9.
