# Phase 3 — Critical Self-Review, Session Split, and Next-Session Spec

> Companion to `05-phase3-byok-cj-plan.md`. **Nothing here has been built.** I reviewed my own plan as an adversary would; several findings **change** the plan, and those changes are applied back into doc 05 as *Amendments A1–A4* (listed in §1.5).

---

## 1. Critical review of the plan

### 1.1 Security gaps found

| # | Gap | Severity | Resolution |
|---|---|---|---|
| S1 | **The web tier holds `service_role`** in my first draft. A compromised Next.js server could call the write-side definers *as any actor* (it supplies the actor id), e.g. **overwrite a victim workspace's CJ key with the attacker's key** (data-injection) or disconnect integrations. | **High** | **Amendment A1:** no `service_role` in Phase 3 at all. Connect/rotate/disconnect/enqueue definers are `EXECUTE`-able by **`authenticated`** and derive the actor from **`auth.uid()`** inside SQL (`is_member(ws,'admin')`). The web tier uses the **user-scoped Supabase client** (their JWT), so a compromised server can only act as users whose live sessions it holds. The only anonymous path (webhook inbox) becomes an **`anon`-executable definer with strict validation and rate limits**, so the web tier needs *no* privileged key. |
| S2 | **The web tier still sees the plaintext key in transit** (browser → route → RPC). | Medium | Accept for Session 3, document. **Hardening option H1 (Session 9):** browser encrypts the key with the **worker's public key** (ECDH/RSA-OAEP, key published via `worker_nodes.public_key`) so web tier + Postgres only ever see ciphertext; only the worker can decrypt. Decide after the leak experiment (§2). |
| S3 | **Realtime vs. column hiding.** I planned "revoke table select, expose a view". **Supabase Realtime streams *tables*, not views**; granting the table select would also stream `account_fingerprint`/`worker_node_id`/`version`. | Medium | **Amendment A2:** split sensitive-ish columns into **`connection_private`** (no client grants). `connections` then contains only client-safe columns and can have direct `select` + Realtime. |
| S4 | **The worker's database credential is the crown jewel** (it can decrypt every connection). One shared role = one leak = everything. | High | Per-node login roles (`cj_worker_<node>`) all members of group `cj_worker`; **`connection_read_secret` only returns secrets for connections assigned to the calling node** (`current_user` ↔ `worker_nodes.db_role`); **Supabase network restrictions** allow the DB port only from the worker's static IP; password in worker env only; rotate quarterly; **anomaly alert** when `secret_read` events spike. **Amendment A3.** |
| S5 | **Pending-secret window:** the key sits in Vault from submit until validation (≤ 15 min). | Low | Expire pending connections at 15 min with a reaper that deletes the Vault row; status `error: validation_timeout`. |
| S6 | **Admin re-auth ("fresh session")** was hand-waved. A JWT's `iat` resets on refresh, so it's not session age. | Medium | Use the JWT's **`amr[].timestamp`** (last authentication event) inside the definer: connect/rotate/disconnect require an auth event ≤ 15 min old, else the route returns `reauth_required` and the UI runs `reauthenticate`. **[unverified in Supabase local — test in Session 3.]** |
| S7 | **Forged webhook rows** (anyone who guesses a connection UUID can insert into `webhook_inbox`). | Low–Med | Rate limits per IP + per connection, 64 KB cap, 24 h purge, **worker-side HMAC verification discards forgeries**, hints never trusted. UUID is unguessable (122 bits) but also give each connection a random `webhook_path_token` so the URL is a second secret. |
| S8 | **In-memory plaintext after disconnect.** A running job holds the key in worker memory until it next heartbeats. | Low | Heartbeat every 15 s returns `cancel_requested`; the worker re-checks `connection.version` at each checkpoint; accepted exposure ≤ 15 s. |
| S9 | **Vault "support access".** Anyone with dashboard SQL access to the project can read `vault.decrypted_secrets`. | Medium (operational) | Document; limit project members; hosted-project audit logging; consider H1 so even project admins can't read the key. |
| S10 | **Supabase dashboard / `auto_expose_new_tables`.** New tables are exposed by default. | High if missed | `auto_expose_new_tables = false` **and** an automated grant-audit test that fails CI when any Phase 3 table grants write to `authenticated`. |
| S11 | **Same CJ key submitted by a malicious tenant to "scout" another tenant's account.** We never reveal whose account it is, but the *uniqueness error* tells attacker "this key is already attached elsewhere". | Low | Return the same generic `connection_conflict` error and never say *where*. |

### 1.2 Race conditions found

| # | Race | Resolution |
|---|---|---|
| R1 | Two workers claim the same job | `FOR UPDATE SKIP LOCKED` + `unique (connection_id) where status='running'` + fencing on every write by `locked_by` |
| R2 | **Zombie worker** (GC pause, network partition) resumes after its lease expired and overwrites a newer attempt | Lease token fencing; stale writes affect 0 rows and the worker aborts |
| R3 | Two admins rotate/disconnect simultaneously | `version` optimistic lock; loser gets `conflict` |
| R4 | Concurrent token refresh by two workers burns the 1 req/s auth limit and may invalidate | One running job per connection + advisory lock `pg_advisory_xact_lock(hashtext(connection_id))` around refresh; CJ returns the *same* token within 24 h so a duplicate is harmless |
| R5 | **Node capacity**: two connections validate at once and both take the last of the 3 account slots | Atomic assignment: `UPDATE worker_nodes SET assigned = assigned+1 WHERE id=… AND assigned < capacity RETURNING` (counter column added), released on disconnect |
| R6 | Budget check-then-act | One-statement conditional upsert under row lock (doc 05 §8.3) |
| R7 | **Settle after reservation expiry** (very long call) | `settle_budget` on an `expired` hold posts the usage as an **overrun** ledger row and still increments `used`; never silently drops usage |
| R8 | Double-click / retry creates duplicate jobs | Idempotency key bucketed by minute + partial unique index on active jobs per definition |
| R9 | Disconnect while a job runs | `disconnect_cleanup` waits for the running job to reach a checkpoint (cancel flag), then purges; purge is fenced by `version` |
| R10 | Webhook hint storm re-hydrates the same pid many times | Unique pending hint per `(connection, pid)`; 10-minute coalescing window |

### 1.3 Cost-control gaps and bypass routes

| # | Gap / bypass | Resolution |
|---|---|---|
| C1 | Scheduled definitions can silently drain the user's CJ quota forever | `max_points_per_run`, governor % cap, safety floor (≥ 20 % of CJ total kept free), **circuit breaker** after 5 consecutive failures, definition list shows projected daily points |
| C2 | **Fail-open budget:** if the budget tables are unreachable the worker might call CJ anyway | **Rule: fail closed.** No reservation ⇒ no CJ call. Tested with a DB-fault injection |
| C3 | **Webhook-triggered refresh is an uncapped spend path** (a legitimate supplier mass-update) | Webhook-origin work capped at **30 % of the governor**; hints for non-tracked pids dropped; coalescing |
| C4 | Cost-defining params (`maxPages`, `pageSize`, batch) trusted from the client | **Clamped in SQL** (`validate_sync_params`); the route's zod is defence-in-depth only |
| C5 | A CJ call path that skips budget | Single `cjClient` is the only code allowed to call `fetch` for CJ; ESLint `no-restricted-imports/no-restricted-globals` + a unit test that greps the worker for stray `fetch(` |
| C6 | Many workspaces on one node collectively exceed **10 req/s per IP** | Node-wide token bucket shared by all connections on that node |
| C7 | **CJ account suspension from inactivity** (30 days zero orders) looks like *our* bug | Detect `1600014`, show the dedicated explanation, and proactively warn at day 7/21 if we can detect zero activity (best-effort: we can't see their orders; show a static reminder in the connection card) |
| C8 | Re-validate loop (user clicks "Re-check" repeatedly) hammers the 1 req/s token endpoint and may count against the 3-accounts-per-IP rule | 1/min per connection; 5 validation attempts/hour/workspace |
| C9 | Owner "raises" own cap via the caps API | Caps are **lower-only** for owners (SQL check against `plan_limits`); only `platform_admins` can raise, via an audited function |
| C10 | AI pool: a user crafts a huge prompt to burn *their own* Anthropic spend (their own money, but a runaway loop is a support problem) | Reserve with `max_tokens`; per-request ceiling; per-hour cap |

### 1.4 Unclear ownership rules — now decided

| Question | Rule |
|---|---|
| Who owns a connection? | **The workspace.** `connected_by` is informational. |
| Admin who connected it leaves the team | Owners see a "rotate this key" warning; the connection keeps working until rotated. |
| Workspace deleted | Cascade deletes `connections → connection_secrets`, a trigger deletes the Vault rows; reconciler reports orphans nightly. |
| Last owner | Cannot be removed or leave (Phase 2 policy already forbids deleting `owner` rows). |
| Catalog after the CJ account is *replaced by a different account* | Old rows archived (`connection_id` retained), tracked imports paused, user must re-import. |
| Same CJ account in two workspaces | Not allowed (fingerprint uniqueness); generic error. |
| Who sees secret-read/rotate events? | `visibility='admin'` ⇒ admin+ only. |
| Who can raise limits? | Platform staff only. |
| Retention | `integration_events` 180 days; `webhook_inbox` 24 h; browse-cache catalog rows 14 days; job items 90 days. |

### 1.5 Amendments applied to doc 05

- **A1** — remove `service_role` from all Phase 3 write paths; definers use `auth.uid()`; webhook inbox via an `anon`-executable definer.
- **A2** — split `connections` / `connection_private` so Realtime can stream `connections` safely.
- **A3** — per-node worker roles; `connection_read_secret` is node-bound; DB network restriction to the worker IP.
- **A4** — AI/BYOK (Session 8): run generation as **worker jobs** (not a second decrypt role in the web tier) so the invariant "only the worker ever sees a decrypted credential" stays true.

---

## 2. Where could a secret reach the browser, logs, error reports, dumps, or client components?

| Surface | Could the key/token/openId appear? | Control | How we *prove* it |
|---|---|---|---|
| Browser DOM / React state | Only in the input while typing; **cleared on submit**, never echoed back; server action/route responses contain no input echo | `autocomplete=off`, no `defaultValue` repopulation, results are status codes only | Playwright asserts the key string is absent from DOM and all network *responses* after submit |
| Browser JS bundle | Only if a secret is imported client-side | `server-only` on every server module; no `NEXT_PUBLIC_` for secrets; **no provider env keys exist at all** | CI greps `.next/static` for canary + `sb_secret`/`sk-ant`/`CJUserNum@api` |
| `localStorage` / zustand persist | Settings/approvals only | `partialize` allow-list (already); secrets never enter the store | Unit test over persisted keys |
| Next dev error overlay / server action errors | Dev overlay can print source excerpts and args | Never `throw new Error(apiKey…)`; wrap routes; dev only | Failure-injection test with canary |
| Next / Vercel request logs | Body not logged by default; **URLs are** | Key only in POST body; never in query/path | Grep access logs in test |
| Sentry / error reporting | Exceptions, breadcrumbs, request bodies | `sendDefaultPii:false`, drop bodies/headers/cookies, `beforeSend` runs `redact()` | Throw canary in each layer → inspect event payload |
| PostHog autocapture / session replay | Text inputs can be captured | `type=password`, `ph-no-capture`, replay masks all inputs on integration pages | Manual + automated DOM attribute check |
| PostgREST responses & error bodies | `DETAIL` may echo failing parameters | Definers never include inputs in `RAISE` messages; generic error codes | pgTAP: trigger error with canary → `SQLERRM` has no canary |
| **Postgres server logs** (statement/parameter on error) | **Unknown — the main open question** | Run the **leak experiment** in Session 1: fail a `connection_store_secret` call on purpose through psql *and* PostgREST and grep the DB + REST container logs. If the canary appears → adopt **H1** (client-side encryption to the worker key) *before* shipping Session 3 | `scripts/secret-leak-check.sh` (in CI against local stack) |
| `pg_stat_statements` | Normalises constants, but prepared-statement parameters? | Same experiment; also truncate/disable on hosted if needed | Same script |
| Dumps / backups / replication | Ciphertext only (Vault); `connection_secrets` holds ids not secrets | Documented key-custody rule: never "restore by dump" without the root key; prefer PITR | DR drill in Session 9 |
| Supabase dashboard users | Can query `vault.decrypted_secrets` | Limit project members; H1 removes the issue | Ops checklist |
| `integration_events.meta`, `sync_jobs.params/error_message`, `sync_job_items.last_error` | CJ error text or our meta could contain a key | `redact()` on write + **allow-listed `meta` keys enforced by trigger** + length caps | pgTAP inserts canary → trigger rejects/redacts |
| CJ error messages | Include **our egress IP** ("one ip limit 3 users, Your Ip is …") and sometimes ids | IPv4/IPv6 redaction in `redact()` | Unit test with the exact CJ string |
| Worker logs | Tokens in headers, request/response objects | pino `redact` paths (`req.headers["cj-access-token"]`, `*.apiKey`, `*.refreshToken`, `*.accessToken`, `*.openId`), never log whole objects, log `requestId` only | Unit test: log a canary object, assert stdout redacted |
| Worker memory/crash dumps, `docker inspect` env | Env holds only DB URL/pepper, **not** CJ secrets (those are fetched per job) | Core dumps disabled; secrets cached per job and zeroed after | Ops checklist |
| Shell history / `.env` / CI logs / git | The *platform's* own secrets (DB URL, pepper) | `.env*` ignored (already); CI masks; no provider keys exist in the platform | Secret-scanner (gitleaks) in CI |
| Realtime payloads | Any column of a streamed table | `connections` has **no secret columns** (A2); secret tables not in the publication | Test subscribes as another workspace and as anon |
| Clipboard / password managers / screenshots | User-side | Masked after save; UI warns not to share screenshots; `data-1p-ignore`/`data-lpignore` | Manual |
| AI prompts (Session 8) | Could we put credentials in prompts? | Prompts are built from product data only; no secrets ever in context | Unit test on prompt builder inputs |

---

## 3. The smallest safe first milestone that still delivers a *real* CJ connection and sync experience

**"Vertical Slice A": an admin connects a CJ key → the sync engine validates it → one discovery sync pulls up to 3 pages → results appear in a catalog list, with visible progress and failure states — and the platform provably never exposes the key.**

Included (minimum for *real*): `connections` + secret custody, the worker, the CJ client (auth, `getCategory`, `listV2`), a minimal queue (`validate`, `discovery`), a **fail-closed minimal budget** (`reserve → call → settle` for the `cj` pool with page caps and the `pointsInfo` floor), `catalog_products` (summary), Integrations UI, Sync dashboard (progress + history), catalog list.

Deliberately **excluded** from the slice: hydrate/variants/inventory, webhooks, schedules, Realtime polish, rotation UI (use disconnect + reconnect), usage dashboard, plans/caps/overrides, Anthropic BYOK, `refresh` jobs, freight.

> This still needs **a static-IP host for a real run** (§0.2B). All automated work proceeds against the **mock CJ server**; one *manual* real-account run (by you, with your key, on your machine) validates the contract.

---

## 4. Work split into small, independently testable sessions

| # | Session | Delivers | Independently verifiable by | Needs real CJ? |
|---|---|---|---|---|
| **S1** | **Foundations & secret custody** (DB only + BYOK cleanup + leak experiment) | Hardening migration, `connections`/`connection_private`/`connection_secrets`/`worker_nodes`/`integration_events`, secret functions, grant audit, read-only Integrations shell, global-key code removed | `npm run db:test` + `scripts/secret-leak-check.sh` + manual UI | No |
| **S2** | **Worker + CJ client + mock CJ** | `worker/` package, typed CJ client, token manager, rate limiters, `validate` job, mock CJ server with fault injection | Vitest + integration tests | No |
| **S3** | **Connect / rotate / disconnect UX** | Routes (user JWT), modals, Realtime status, re-auth, audit events; Playwright | E2E vs mock | No |
| **S4** | **Discovery sync + catalog summary + minimal budget** | Queue tables + claim/lease/retry/reap, `discovery` job, `catalog_products`, Sync dashboard/history/failed items, `reserve/settle` core | pgTAP concurrency + integration + E2E | No |
| **S5** | **Hydrate / import / track / webhooks** | `product/query` hydrate, variants + inventory, import selections, catalog browser, webhook inbox + worker verification, `refresh` | Integration + E2E | No |
| **S6** | **Budget UX** | Usage dashboard, caps, warnings, owner lower-only caps, platform override function, ledger/receipts | pgTAP + E2E | No |
| **S7** | **Schedules & resilience** | `schedule_due_syncs`, circuit breaker, token-expiry watch, dead-letter review polish, operator alerts | Integration (time-travel tests) | No |
| **S8** | **Anthropic BYOK** | `provider='anthropic'` connect, AI jobs in the worker, `ai` pool metering | Unit + E2E | No |
| **S9** | **Hardening, ops, real-CJ contract** | Sentry scrubbing, H1 (public-key envelope) if warranted, runbook, VPS deploy, **recorded sanitized CJ fixtures** from one real account, full E2E, DoD sign-off | Checklist | **Yes (manual, yours)** |

Each session ends green on lint, type-check, build, `db:test`, and its new suites; no session leaves a half-wired feature visible to users (anything unfinished stays behind a feature flag or a "coming next" state).

---

## 5. S1: Foundations & secret custody — ✅ DELIVERED 2026-11-19 (see §5.10)

### 5.1 Exact scope

1. **Close the Phase 2 gaps** that Phase 3 depends on:
   - Set `auto_expose_new_tables = false` (local `config.toml`; hosted setting noted in docs) and prove new tables aren't auto-granted.
   - Replace the forgeable `audit_log` insert policy with a definer `audit_write()` (member+, `actor = auth.uid()`, allow-listed meta).
2. **Create the secret-custody layer (DB only):** `connections`, `connection_private`, `connection_secrets`, `worker_nodes`, `integration_events`, helpers (`redact_text`, `set_updated_at`, `platform_admins`), and the functions `connection_create`, `connection_store_secret`, `connection_read_secret` (node-bound, `cj_worker` only), `connection_purge`, `emit_integration_event`.
3. **Roles:** `cj_worker` group role + a dev login role for local testing (password set by a script, never in a migration).
4. **BYOK cleanup in the app:** delete the env-key CJ path (`src/lib/cj.ts`, `/api/cj/search`), make `/api/health` return `{ok:true}`, make `/api/ai/enrich` template-only (no `ANTHROPIC_API_KEY`), rewrite the Settings/landing/Pipeline copy and `.env.example` (no provider keys).
5. **Read-only Integrations shell:** `/app/settings/integrations` listing connections from `connections` (RLS), states for *none / loading / viewer / admin*, with the **Connect CJ** button **absent** (S3). Settings → "Connections" card links to it.
6. **The leak experiment and its script** (decides whether H1 is needed).

### 5.2 Files to create / modify

```
web/supabase/config.toml                                  (auto_expose_new_tables = false)
web/supabase/migrations/20261119000001_p3a_foundations.sql
web/supabase/migrations/20261119000002_p3b_connections.sql
web/supabase/tests/p3_grants.test.sql                     (grant audit + role matrix)
web/supabase/tests/p3_connections.test.sql                (RLS, secret custody, immutability, cascade)
web/scripts/secret-leak-check.sh                          (canary through psql + PostgREST; greps container logs + all tables)
web/scripts/set-worker-role-password.sh                   (dev only; reads password from stdin; never committed)
web/src/lib/supabase/database.types.ts                    (regenerated)
web/src/lib/redact.ts                                     (TS twin of redact_text + unit tests)
web/src/app/app/settings/integrations/page.tsx            (server component; read-only shell)
web/src/components/integrations/connection-card.tsx       (read-only; status chip, masked key, timestamps)
web/src/app/app/settings/page.tsx                         (replace env-key "Connections" with link card)
web/src/app/api/health/route.ts                           (→ {ok:true})
web/src/app/api/ai/enrich/route.ts                        (remove env key; template-only + "Connect Anthropic — coming soon")
web/src/app/api/cj/search/route.ts                        (DELETE)   web/src/lib/cj.ts (DELETE)
web/src/app/app/pipeline/page.tsx                         ("Pull live from CJ" → disabled card pointing to Integrations)
web/src/app/page.tsx, web/.env.example, web/README.md, docs/03,04   (copy: BYOK)
docs/05, docs/06                                          (amendments A1–A4 already applied)
```

### 5.3 Database migration plan

**`…000001_p3a_foundations.sql`** — `set_updated_at()` trigger fn · `redact_text(text)` (keys, JWT-like, `Bearer`, IPv4/6) · `platform_admins(user_id pk)` (no client grants) · `drop policy audit_insert`, `revoke insert on audit_log from authenticated`, `audit_write(ws uuid, action text, target text, meta jsonb)` definer (member+, meta allow-list/size cap) granted to `authenticated` · `create role cj_worker nologin` (idempotent `do $$`) · default privileges hardening (`alter default privileges in schema public revoke all on tables from anon, authenticated`).

**`…000002_p3b_connections.sql`** — tables exactly as doc 05 §3.1–3.4 **with A2/A3 applied** (`connections` client-safe columns only; `connection_private(connection_id pk, account_fingerprint, worker_node_id, webhook_path_token, version)`; `connection_secrets`; `worker_nodes(id, label, db_role, capacity_accounts, assigned_accounts, public_key null, last_seen_at, status)`; `integration_events` with immutability + meta-allow-list triggers) · composite uniques `(id, workspace_id)` · partial unique `(workspace_id, provider) where status <> 'disconnected'` · RLS: `connections` select `is_member`, events select by `visibility`, `worker_nodes` select authenticated · **no write grants** · `AFTER DELETE` trigger on `connection_secrets` deleting the Vault row · functions as listed (S1 versions are **unit-callable by tests**; `connection_create`/`store_secret` granted to `authenticated` with `is_member(ws,'admin')` checks per A1; `connection_read_secret`/`connection_purge`/`emit_integration_event` to `cj_worker` only). Down-migration provided.

### 5.4 UI screens (S1 only)

- **Settings → Integrations (read-only):** header, **CJ card** (empty state *"No CJ connection yet — connecting arrives in the next update"* for admins; *"Ask an admin…"* for others), skeleton while loading, error state if the query fails. When a row exists (inserted by a test/seed), the card renders status chip, `••••last4`, connected-at, last validated, last error (sanitised) — proving the read path and RLS.
- **Settings page:** "Connections" env-key card replaced by a link card.
- **Pipeline page:** "Pull live from CJ" becomes a disabled info card linking to Integrations.
- Motion: only a 150 ms crossfade on the status chip.

### 5.5 Acceptance criteria

1. `npm run db:reset && npm run db:test` — **all Phase 2 tests (18) + new tests pass**; a deliberately disabled RLS (mutation) turns the new tests red.
2. **No provider key anywhere:** `grep -rn "CJ_API_KEY\|ANTHROPIC_API_KEY" web/src web/.env.example` returns nothing; `.next` bundle grep for canary/`sb_secret`/`sk-ant`/`CJUserNum@api` returns nothing.
3. **Secret custody proven:** a secret stored via `connection_store_secret` (as an admin user) is **not** selectable by `authenticated`, `anon`, or the web tier; **only** `cj_worker` (bound to the assigned node) can read it through `connection_read_secret`; a node that isn't assigned gets an error; a viewer/member calling `connection_store_secret` is denied; another workspace's admin is denied.
4. **No write grants** for `authenticated`/`anon` on any new table (grant-audit test); `auto_expose_new_tables=false` verified by creating a scratch table in a test and asserting no grants.
5. `audit_log` insert by a member via PostgREST now **fails**; `audit_write()` works and ignores spoofed actors.
6. **Immutability:** `UPDATE/DELETE` on `integration_events` raises (except the retention function).
7. **Cascade:** deleting a workspace deletes its `connection_secrets` **and** the Vault rows (count in `vault.secrets` returns to baseline).
8. **Leak experiment executed and its result recorded** in `docs/05` §0.6 (canary absent / present in DB + PostgREST logs) with the go/no-go on H1.
9. App: `npm run lint`, `tsc`, `build` clean; sign-in, onboarding, approvals still work; `/app/settings/integrations` renders for owner/viewer; Pipeline no longer calls any CJ route.

### 5.6 Manual test steps

1. `cd web && npm run db:reset` (local stack, ports 54421–54424) → `npm run db:test`.
2. `bash scripts/secret-leak-check.sh` → expect `CANARY ABSENT` in table scan, PostgREST logs, DB logs (or a printed warning if present).
3. `npm run dev`; sign in as the existing test owner → Settings → **Integrations**: empty state, no Connect button; sign in as a viewer (second test account invited as viewer) → same card, read-only copy.
4. In Studio/psql insert a **fake** connection row via the definer as the worker role (script provided) → refresh the page: card shows status chip, `••••1234`, timestamps; confirm no secret/vault id/fingerprint field is visible in the page source or network tab.
5. Open Pipeline → the live-pull card is disabled and links to Integrations; confirm no request to `/api/cj/search` (route is gone → 404).
6. Open Settings → no mention of environment variables for CJ/Anthropic.

### 5.7 Automated tests

```bash
cd web
npm run db:test                        # pgTAP: phase 2 (18) + p3_grants + p3_connections
bash scripts/secret-leak-check.sh      # canary / log / dump scan against the local stack
npx tsx --test src/lib/redact.test.ts  # redact() twin (Node's built-in test runner; Vitest arrives in S2)
npm run lint && npx tsc --noEmit && npm run build
```
Included pgTAP cases: role matrix per table; write-grant audit; `connection_store_secret` authz (viewer/member/other-workspace denied, admin allowed); `connection_read_secret` node binding; composite-FK cross-workspace failure; `integration_events` immutability + meta allow-list; Vault cascade; `audit_write` actor spoof; `redact_text` vectors (including the real CJ IP-limit string); mutation test.

### 5.8 What must **not** be built in S1

No worker, no CJ HTTP client, no connect/rotate/disconnect UI or routes, no queue/jobs tables, no catalog tables, no budget tables, no webhooks, no schedules, no Anthropic connection, no Realtime wiring, no plans/pricing, no Sentry/PostHog changes, no hosted-Supabase actions, no use of any real CJ credential.

### 5.9 Rollback

Down-migrations drop the new tables/functions/roles in reverse order and restore the old `audit_insert` policy; the deleted CJ route/lib are recoverable from git; no data in Phase 2 tables is touched.

---

## 6. Questions I need answered before S1 is approved (only the ones that change architecture or scope)

1. **Static egress IP (blocks any *real* CJ run).** CJ allows only **3 distinct CJ accounts per IP per 24 h** unless the account is level ≥ 2 and whitelists our IP. Do you have (or will you provision) a **VPS with a static IPv4** for the worker, and are you comfortable with a **closed-beta cap of 3 CJ accounts per IP** (more IPs = more capacity), with level-2+ users whitelisting the IP? Or do you want to approach CJ about a partner arrangement first? *(S1–S3 do not depend on the answer; S9 and any beta do.)*
2. **Bearer auth.** You mentioned CJ documenting personal access tokens as `Authorization: Bearer`. I found **only** `CJ-Access-Token` in CJ's v2 docs (and an MCP token embedded in a URL). If you have a CJ page that documents Bearer auth for a specific endpoint family, please send the URL; otherwise I will implement `CJ-Access-Token` only.
3. **Anthropic BYOK execution.** OK to run AI generation as **worker jobs** (async, a few seconds extra) so the web tier never decrypts a credential — vs. giving the web tier a second, provider-restricted decrypt role? (I recommend jobs; this is S8, not S1.)
4. **Beta size and free-tier numbers.** Roughly how many workspaces in the first beta, and any preference for free-tier limits (tracked products, syncs/day, AI generations/month)? I'll use the assumptions in doc 05 §8.5 until you say otherwise.
5. **One real CJ account for contract fixtures (S9).** May I give you a **script that *you* run locally** with your own key to record sanitized response fixtures (the key never reaches me or the repo)? CJ docs contradict themselves in places (e.g. `createTime` vs `createrTime`, `productType` int vs string), so one real recording is the only reliable contract test.
6. **Hosted Supabase timing.** The Vault root key, network restrictions (DB reachable only from the worker IP), PITR, and `auto_expose_new_tables=false` all need a hosted project to finish properly. When do you want to create one (it can incur cost, so I'll wait for your go-ahead)?

---

## 7. What I need from you now

- **Approve or amend the S1 scope in §5.** Until you do, I will not write any Phase 3 code.
- Answer questions 1–2 (they can change S2/S3 details); 3–6 can wait.


---

## 8. S1 delivery report (2026-11-19)

**Built exactly to §5.** Migrations `20261119000001_p3a_foundations.sql` and `…000002_p3b_connections.sql`; rollback script `supabase/rollbacks/20261119_p3_down.sql` (manual); pgTAP suites; `scripts/secret-leak-check.sh`; `scripts/bundle-secret-scan.sh`; `src/lib/redact.ts` (+ tests); read-only `/app/settings/integrations`; BYOK cleanup.

**Evidence**
- `npm run db:test`: **114 checks pass** — Phase 2 RLS (18), grant audit (32), connection custody (64). **Mutation tests:** disabling RLS / adding write or decrypt grants turned the new suites red (3 and 2 failures respectively), then were removed.
- `npm run test:unit`: 8 redaction tests pass (same vectors as the SQL twin).
- `npm run db:leak-check`: **canary absent** from logs, dump, all tables, events and `pg_stat_statements`; positive control visible (scanner not blind). Hosted re-run still required.
- `npm run scan:bundle`: client bundle clean. Lint, `tsc`, production build clean.
- No provider keys remain in source or `.env.example`; `/api/cj/search` is gone (404); `/api/health` → `{ok:true}`; `/api/ai/enrich` is template-only.
- Browser: owner sees the CJ card (status chip, `••••last4`, timestamps, sanitised message); viewer sees the read-only copy; the rendered HTML **and** the RSC payload contain none of `account_fingerprint`, `worker_node_id`, `webhook_path_token`, `vault`, `db_role`, `public_key`, `@api@`.

**Deviations / findings worth knowing**
1. **Global default privilege.** `ALTER DEFAULT PRIVILEGES … IN SCHEMA public REVOKE EXECUTE … FROM PUBLIC` does **not** remove PostgreSQL's *global* "EXECUTE to PUBLIC on new functions" default; the migration also revokes it without `IN SCHEMA` (a test caught this). Every function in the project now grants EXECUTE explicitly.
2. **PG16 `SET ROLE` rule.** A role's creator cannot `SET ROLE` to it unless granted `WITH SET TRUE`; tests grant it explicitly. Real node roles are created out-of-band.
3. **`connection_store_derived`** (worker writes tokens / webhook key) was added now because node-bound decrypt and the "worker-only derived secrets" rule belong together; it is still worker-only and untouched by any UI.
4. **`supabase db reset` wipes local data** (the Phase 2 throwaway accounts are gone). Test accounts created for browser checks were deleted afterwards.
5. The local pgTAP runner needs `GRANT EXECUTE ON pg_temp.* TO PUBLIC` because of finding 1.

**Not built (as agreed):** worker, CJ client, connect/rotate/disconnect UI/routes, queue/jobs, catalog, budget, webhooks, Anthropic connection, Realtime, hosted-Supabase actions. No real CJ credential was used.

---

## 9. S2 scope (PROPOSED — awaiting approval): Queue core + sync worker + typed CJ client + mock CJ

### 9.0 One plan change, and why
The session table had the queue tables in S4 and "validate job" in S2. A validate job needs *something to claim*, and the queue's lease/fencing logic is the riskiest concurrency code in Phase 3, so it should be proven **before** anything depends on it. **S2 therefore includes the queue core** (`sync_jobs` + claim / heartbeat / complete / fail / reap) restricted to job kinds `validate` and `token_refresh`. S4 then only *adds* kinds (`discovery`, items, catalog, budget) instead of inventing the queue. Net work is unchanged; the order is safer.

Two internal checkpoints keep it independently testable: **S2a** (database queue + state functions + pgTAP, no Node) and **S2b** (worker + CJ client + mock + integration tests). If you prefer smaller steps, approve S2a alone first.

### 9.1 Exact scope
1. **Queue core (SQL):** `sync_jobs` table; `claim_sync_job`, `heartbeat_job`, `complete_job`, `fail_job` (exponential backoff + max attempts), `release_job`, `reap_expired_leases`, `worker_heartbeat`; worker-only state functions `connection_mark_active`, `connection_set_status` (incl. `pointsInfo` mirror, expiries), `connection_set_fingerprint` (generic conflict), `expire_stale_verifications`.
2. **Wire S1 → queue:** `connection_store_secret` now also enqueues one idempotent `validate` job (priority 10) — so the existing write path already triggers validation.
3. **Worker package** `worker/` (Node/TypeScript, own `package.json`, Dockerfile built and run locally only): config guard, redacting logger, DB layer (direct Postgres as a per-node role), runner (claim loop, 15 s heartbeat, lease fencing, cancel flag, graceful shutdown), node heartbeat, `validate` job, token manager.
4. **Typed CJ client (auth only):** `getAccessToken`, `refreshAccessToken`, `getCategory` (free, used as the credential check), `CJ-Access-Token` header, envelope parsing (`code`/`message`/`requestId`), `pointsInfo` extraction, the documented error-code → action table (auth, suspended, rate/quota, transient, "our bug", IP-limit), per-connection QPS bucket, per-node 10 req/s bucket, auth 1 req/s bucket. **No priced endpoints yet**, so no budget gate is needed in S2.
5. **Mock CJ server** with fault injection: valid/invalid key, same-token-within-24 h behaviour, token/refresh expiry, `1600001`, `1600003`, `1600014`, `1600200`, HTTP 429 with `pointsInfo`, `1600301`/5xx/timeouts, and the `one ip limit 3 users` message.
6. **Dev tooling:** `scripts/create-worker-role.sh` (creates a per-node LOGIN role + `worker_nodes` row; password read from stdin, never committed); `scripts/dev-connect.sh` (acts as a test admin through PostgREST to create a connection + store a mock key, so S2 can be exercised without the S3 UI).
7. **Visible effect without new UI:** the existing Integrations page shows **"Sync engine: online"** while the worker runs, and a connection flips *Verifying… → Connected* (or *Key rejected / Suspended / Waiting for capacity*) with the right status chip and sanitised message.

### 9.2 Files to create / modify
```
worker/package.json  tsconfig.json  vitest.config.ts  Dockerfile  .dockerignore  .env.example  README.md
worker/src/config.ts            zod env; CJ_BASE_URL override only for localhost AND NODE_ENV=test/ALLOW_TEST_CJ_BASE_URL (SSRF guard)
worker/src/log.ts               pino + redact paths + redactText hook (twin of web/src/lib/redact.ts)
worker/src/db.ts                postgres.js client + typed wrappers around the SQL functions (no ad-hoc SQL in jobs)
worker/src/runner.ts            claim loop, heartbeat, fencing, cancel, shutdown
worker/src/backoff.ts           5s·2ⁿ ±20 % capped at 15 min
worker/src/limits/token-bucket.ts   (≈40 lines; no dependency)
worker/src/cj/{schemas,errors,client,token-manager}.ts
worker/src/jobs/validate.ts
worker/src/index.ts
worker/test/mock-cj/server.ts   mock CJ + control endpoint
worker/test/unit/*.test.ts      backoff, buckets, error table, token manager, config guard, redaction, pointsInfo parsing
worker/test/integration/*.test.ts   against the local Supabase + mock CJ
web/supabase/migrations/20261119000003_p3c_queue.sql
web/supabase/tests/p3_queue.test.sql
web/scripts/create-worker-role.sh   web/scripts/dev-connect.sh
web/src/lib/supabase/database.types.ts   (regenerated)
docs/05, docs/06                (status)
```

### 9.3 Database migration plan — `…000003_p3c_queue.sql`
- `sync_jobs`: `id, workspace_id, connection_id` (composite FK to `connections`), `kind check in ('validate','token_refresh')`, `trigger`, `status check in ('queued','running','succeeded','failed','partially_failed','cancelled')`, `priority`, `params`, `cursor`, `attempts`, `max_attempts default 5`, `run_after`, `locked_by`, `locked_at`, `lease_expires_at`, `heartbeat_at`, `cancel_requested`, `error_code`, `error_message ≤ 300 (redacted by trigger)`, `idempotency_key`, `requested_by`, timestamps. Indexes: queued-by-priority partial index; `unique (connection_id) where status='running'`; `unique (connection_id, kind) where status in ('queued','running') and kind='validate'`; idempotency unique. RLS: `select` for members; **no client write grants**; `error_message` sanitise trigger.
- Functions (all `SECURITY DEFINER`, `search_path` pinned, explicit grants): `claim_sync_job(node, worker, lease_s)` — one statement, `FOR UPDATE SKIP LOCKED`, only jobs for connections assigned to **this node** (or unassigned `validate` jobs when the node has spare capacity, which also performs the atomic assignment), skips connections in `suspended`/`invalid_credentials`; `heartbeat_job`/`complete_job`/`fail_job`/`release_job` **fenced by `locked_by`**; `reap_expired_leases()` (requeue or fail); `expire_stale_verifications()` (15-minute pending timeout → status `error: validation_timeout`, Vault rows purged); `connection_mark_active / set_status / set_fingerprint`; `worker_heartbeat(node, version)`.
- Alters S1's `connection_store_secret` to enqueue the validate job. Rollback section appended to `supabase/rollbacks/`.
- **pg_cron is not used yet** — the worker calls `reap_expired_leases()` and `expire_stale_verifications()` on a timer (idempotent, safe from any node); scheduled cron arrives in S7/hosted.

### 9.4 UI screens
No new screens. **Existing Integrations page** gains live behaviour only: engine pill (online/not running) and truthful status chips/messages. A 150 ms chip crossfade already exists. (Connect/rotate/disconnect UI is S3.)

### 9.5 Acceptance criteria
1. `npm run db:test` green: Phase 2 + S1 + new `p3_queue` suite; mutation (e.g. drop the fencing predicate or the unique-running index) turns it red.
2. **Concurrency:** two runners × 40 queued validate jobs ⇒ every job executed **exactly once**; a worker killed after claiming (no heartbeat) has its job requeued by the reaper and finished by another runner, with **no duplicate side effects** (one `webhook_key`/`tokens` secret version per connection).
3. **Validate happy path against the mock:** connection becomes `active`; tokens + `openId` exist only in Vault (pgTAP/leak-check confirm no plaintext anywhere); `account_fingerprint` set; expiries and `pointsInfo` mirrored; `last_validated_at` set; events recorded; secret read events visible to admins only.
4. **Failure mapping** (each a test): invalid key → `invalid_credentials` (no retry); `1600014` → `suspended` (no retry, instructions text); `1600200`/429 → retry with backoff, no attempt burned for quota waits; 5xx/timeout → backoff, `error` after max attempts; IP-limit message → `waiting_capacity` with **no IP in any stored text**; duplicate CJ account in another workspace → generic `connection_conflict`.
5. **Rate limiting:** auth calls never exceed 1/s; a connection never exceeds its `qps_limit`; a node never exceeds 10 req/s (token-bucket tests with a fake clock).
6. **Secrets:** a canary key and canary tokens sent through the worker path appear in **no** log line (pino output captured), table, dump, event, or error message; the worker refuses to start with a non-localhost/non-test `CJ_BASE_URL`.
7. Worker survives DB restarts/transient errors (reconnect with backoff) and shuts down gracefully (releases its lease).
8. Lint, `tsc`, build, `scan:bundle`, `db:leak-check` (extended with the worker path) all green.

### 9.6 Manual test steps
1. `cd web && npm run db:reset && npm run dev`; in `worker/`: `npm run mock-cj` (terminal A).
2. `bash web/scripts/create-worker-role.sh dev-node` (stdin password) → creates role + node row; copy values into `worker/.env`.
3. `npm run worker` (terminal B) → Integrations page shows **Sync engine: online**.
4. `bash web/scripts/dev-connect.sh valid` → card goes *Verifying… → Connected*, shows `••••last4`, connected/verified times; `… invalid` → *Key rejected*; `… suspended` → *Suspended by CJ*; `… iplimit` → *Waiting for capacity*.
5. Kill the worker mid-validate (`kill -9`), restart: the job completes once; no duplicate secrets.
6. Inspect page HTML/network: no tokens, fingerprints, vault ids.

### 9.7 Automated tests / commands
```bash
cd web && npm run db:test && npm run db:leak-check && npm run lint && npx tsc --noEmit && npm run build && npm run scan:bundle
cd ../worker && npm run test:unit            # Vitest, no DB
cd ../worker && npm run test:integration     # Vitest + local Supabase + mock CJ (spawns 2 runners, kills one)
```

### 9.8 Dependencies (worker only) and why
`postgres` (direct, per-node-role connection; the web tier's PostgREST can't carry worker roles) · `zod` (CJ responses are untrusted; docs contradict themselves) · `pino` (structured logs with first-class redaction) · `vitest`, `tsx`, `typescript`, `@types/node` (dev). **No** HTTP client (Node `fetch`), **no** rate-limit/queue library (≈40-line token bucket; the queue is SQL).

### 9.9 What must NOT be built in S2
Connect/rotate/disconnect UI or routes; `discovery`/`hydrate`/`refresh` jobs, `listV2`, any priced CJ endpoint; catalog tables; budget tables/reservations; webhooks and `webhook_inbox`; schedules/pg_cron; Realtime wiring; Anthropic connection; Sentry; VPS deployment; hosted Supabase; **any real CJ credential**.

### 9.10 Risks and how S2 contains them
- **Real response shapes are unverified** (docs conflict: `createTime`/`createrTime`, `productType`). Mitigation: permissive zod (unknown fields allowed, `pointsInfo` read from top level *or* `data`), all shape assumptions isolated in `cj/schemas.ts`; real fixtures recorded in S9.
- **The 24 h "same token" behaviour** is only documented; the mock reproduces it, the token manager never depends on it for correctness.
- **Auth header:** only `CJ-Access-Token` is documented; the header choice lives in one function so a documented alternative (if you find one) is a one-line change.
- **Worker DB credential is high-value:** dev role is local-only; production hardening (network restriction, per-node roles, rotation) is in the S9 runbook.

### 9.11 Rollback
`supabase/rollbacks/` down-script drops `sync_jobs` + new functions and restores S1's `connection_store_secret`; delete `worker/`; no existing data is touched.

### 9.12 Questions that affect S2 (answer or accept my defaults)
1. **Split?** Run S2 as two sessions (S2a database queue, S2b worker) — or as one. *Default: one session with an S2a checkpoint.*
2. **Worker location:** top-level `worker/` (own package, own Docker image) — or inside `web/`. *Default: top-level `worker/`.*
3. **Local worker identity:** a dev LOGIN role with a password you set once via the script (stored only in `worker/.env`, gitignored). *Default: yes.*
4. **Still open from before (not blocking S2):** static-IP VPS plan and any CJ doc showing Bearer auth.


### 9.13 S2a status (database queue) — DELIVERED, awaiting checkpoint approval
Built: `supabase/migrations/20261119000003_p3c_queue.sql`, `supabase/tests/p3_queue.test.sql` (189 assertions), `scripts/queue-concurrency-check.sh` (real parallel sessions), `supabase/rollbacks/20261119_p3c_queue_down.sql` (verified: S1/Phase-2 suites 64/32/18 pass after it).
Verification: `npm run db:test` = 303 assertions green (18 + 64 + 32 + 189); 8 deliberate mutations of the queue each turn the suite or the concurrency script red; `db:leak-check` green; `tsc` green.
Deviations from §9.3 (all listed in the checkpoint report): node identity derived from the DB role instead of a parameter; fencing uses a per-claim random token (not `locked_by`); extra functions `connection_record_points`, `job_store_derived`, `enqueue_due_token_refreshes`; unique-queued index per (connection, kind); `connection_store_secret` supersedes in-flight validation; idempotency key = Vault secret id; deferral cap of 20.
S2b followed — see §9.14.

### 9.14 S2 status — DELIVERED (S2a checkpoint approved; S2b complete), awaiting S3 approval
S2b built (top-level `worker/`): config with SSRF-pinned `CJ_BASE_URL`; typed CJ client (`getAccessToken`, `refreshAccessToken`, `getCategory` — all free) with sliding-window rate limits (auth 1/s, node 10/s, connection 1/s), error-code → action table, zod-validated untrusted responses; token manager; `validate` and `token_refresh` handlers; lease-aware runner (heartbeats, graceful release on SIGTERM, reaper, stale-verification expiry, due-refresh scan); exact-value secret registry + pattern redaction on every log call; mock CJ (`npm run mock-cj`); `Dockerfile` (non-root, local build only); dev scripts `web/scripts/create-worker-role.sh` and `web/scripts/dev-connect.sh`.
Verification: worker unit 129 tests; worker integration 19 tests (real Postgres + real worker role + mock CJ, incl. two competing runners × 40 jobs, `kill -9` of a real worker process mid-validation, SIGTERM release, DB-connection kill recovery, worker-path canary scan); `db:leak-check` now includes the worker path (positive control visible); `db:test` 303 pgTAP; `db:queue-check` real-concurrency PASS; web lint/tsc/build/`scan:bundle` clean; worker `npm audit` 0 vulnerabilities; manual end-to-end (mock CJ + worker + dev-connect → Integrations page shows "Sync engine: online" and the connection as Connected).
Found and fixed during S2b: CJ quota failures did not mirror the points CJ reported (now recorded before deferring).

### 9.15 S3 status — DELIVERED (connect / rotate / disconnect UX), awaiting S4 approval
Built: `supabase/migrations/20261119000004_p3d_lifecycle.sql` — `connection_connect` (atomic create + store key), `connection_request_disconnect`, `connection_request_validation` ("check again"), internal `_connection_wipe`, and `connection_store_secret` hardened (rotating a key also destroys the tokens/webhook key derived from the old one). Web: server actions (`integrations/actions.ts`, user JWT only, key never returned/echoed/logged), pure validation/messages module (`lib/integrations/lifecycle.ts` + 7 unit tests), dialogs for connect / replace key / disconnect, "Check again", status guidance per state, recent-activity list, self-pausing status poller (3→15 s, stops after 5 min or when settled).
Verification: `db:test` 364 pgTAP (+61 lifecycle; 6 mutations of the new functions each turn it red); rollback script verified (earlier suites 189/64/32/18 green after it); worker integration 25 tests (+6: rotate, rotate-to-rejected, check-again, disconnect mid-validation with the late worker unable to resurrect anything, account freed for another workspace); `db:leak-check` green; `scripts/web-leak-scan.sh` after driving the real browser flow with a canary key: absent from all container logs, worker log, Next dev log (FormData is logged as `{}`), dump, tables; scanner positive control visible.
Deviations from the S3 proposal: (1) no `disconnect_cleanup` worker job — disconnect wipes credentials, node slot and fingerprint in ONE SQL transaction at click time (works with the worker offline; nothing needs a worker until S5's CJ-side webhook teardown, which will add the job kind); (2) no Playwright — it needs a ~150 MB browser download, so the browser flow was exercised by hand in the in-app browser (connect with a malformed key, connect, auto-verify via poller, replace with a rejected key, replace with a good key, disconnect); (3) polling, not Realtime, as proposed.

### 9.16 S4 status — DELIVERED (discovery sync, summary catalog, minimal budget), awaiting S5 approval
Built: `supabase/migrations/20261119000005_p4a_discovery_catalog_budget.sql` — `discovery` job kind, `sync_job_items`, summary-only `catalog_products`, `budget_usage` / `budget_reservations` / append-only `budget_ledger` (pool `cj` only), client functions `enqueue_discovery` / `cancel_sync_job` / `request_retry_failed` / `budget_status`, worker functions `reserve_budget` / `settle_budget` / `release_reservation` / `expire_budget_reservations` / `discovery_begin` / `discovery_commit_page` / `discovery_fail_page`, and a `complete_job` that ends a run with failed pages as `partially_failed`. Worker: `listProducts` + `mapListV2` (mock only), `jobs/discovery.ts`. Web: `/app/sync` (run form, current run with Stop, history, Retry failed pages, points today, catalog count, 25-row preview).
Deviations from the S4 scope: (1) `sync_job_items` are keyed per **page** (`item_key = 'page:N'`), not per `cj_pid` — there are no per-product items before hydrate (S5); (2) `main_image` must be `https://` and ≤ 500 chars, but there is no host allow-list yet because images are not rendered; (3) the budget is per workspace, not per CJ account; an expired hold counts as SPENT (conservative).
Not done on purpose: real CJ, hydrate / variants / inventory / import, schedules, circuit breaker, plans / caps / `ai` pool, budget UI beyond the read-only meter.


### 9.17 S5a status — DELIVERED (hydrate: variants + stock, catalog browser, shortlist), awaiting S5b approval
Built: `supabase/migrations/20261119000006_p5a_hydrate_catalog_selection.sql` — `hydrate` job kind (CJ `product/query`, 10 points per product, at most 25 products per run, per-product items `pid:<cj_pid>`, 3 attempts then `dead`, every product reserved / settled / released through the S4 budget, pool `cj`); detail columns on `catalog_products` (`description_text`, `weight_g`, `package_weight_g`, `image_urls`, `hydrated_at`, `detail_hash`, `hydrated_job`); tables `catalog_variants`, `catalog_inventory` (per variant and country) and `catalog_selections` (shortlist, cap 200); client functions `enqueue_hydrate` / `catalog_selection_set` / `catalog_selection_clear` (and `cancel_sync_job` / `request_retry_failed` now cover both run kinds); worker functions `hydrate_begin` / `hydrate_commit_product` / `hydrate_fail_item`; `complete_job` ends a hydrate run with failed or dead products as `partially_failed`. Web: `/app/catalog` (server-side search, category, price range, loaded / not loaded, sort, paging under RLS; viewers read-only), `/app/catalog/<pid>` (variants, size, weight, stock by country, plain-text description), shortlist with "Load details", and hydrate runs in the Sync page history.
How it behaves: one product = one CJ call = one atomic commit (product detail + variants + stock + item + progress). A commit whose content hash is unchanged writes nothing ("unchanged"), so re-hydrating is idempotent but still spends the 10 points (CJ charges for the call). Variants no longer sent by CJ are removed only when nothing in that product was rejected or truncated. A product CJ no longer has is dead at once, charged (corrected in S9a, §9.25; it was first built as not charged), and marked `availability = 'unavailable'`. A 200 in a shape we cannot read **is charged** and counted as a failed attempt. 503 / network / quota problems refund the hold and use the normal job backoff; a rejected request (HTTP 400) fails the run but never marks the connection broken. Crash / `kill -9`: the lease expires, another worker resumes, committed products are skipped, the dead worker's hold counts as spent.
Deviations from the S5a scope: (1) `pages_planned` is reused as "items planned" for hydrate runs (the UI says products); (2) item keys are `pid:<cj_pid>` for hydrate vs `page:N` for discovery; (3) the description is stored as **plain text** (tags removed, entities decoded, `<` `>` stay encoded) and must never be rendered as HTML; (4) images are stored (`image_urls`, https only) but not rendered and there is still no host allow-list; (5) one hydrate run per connection at a time — a second click is refused with `sync_busy`, lists are never merged; (6) a per-run points cap uses `DISCOVERY_MAX_POINTS` (default 500); (7) "import" in S5a means shortlist + hydrate inside the catalog only — there is no bridge to the Phase 2 pipeline yet.
Assumed, not verified: the `product/query` response shape and the not-found code (1602001) are assumptions held in `worker/src/cj/schemas.ts`; real fixtures arrive in S9. (Checked in S9a, §9.25.)
Not done on purpose: webhooks, scheduled refresh, tracking, subscriptions, CJ-side teardown (S5b); the "send to pipeline" bridge (S5c); budget UI beyond the meter, `ai` pool, Anthropic, real CJ, deploy.
Rollback: `supabase/rollbacks/20261119_p5a_hydrate_catalog_selection_down.sql` (deletes hydrate jobs, drops the tables / columns / functions, restores the S4 functions). Verified: after the rollback the 476 earlier database tests pass, then the migration re-applies cleanly (599 tests).

### 9.18 S5b status — DELIVERED (tracking, scheduled refresh, CJ change alerts, CJ-side teardown), awaiting S5c approval
Built: `supabase/migrations/20261127000007_p5b_tracking_refresh_webhooks.sql` — job kinds `refresh`, `webhook_refresh`, `webhook_sync`; `catalog_tracked` (cap 200 per workspace), `webhook_inbox`, `webhook_hints`; client functions `catalog_track_set` (member+), `connection_set_refresh` and `connection_set_webhooks` (admin+); one anonymous function `inbox_insert_webhook`; worker functions for scheduling, `webhook_sync` (lease-fenced) and the inbox. Worker: periodic inbox processing and scheduling, the `webhook_sync` job, `WEBHOOK_BASE_URL`, `WEBHOOK_COALESCE_SECONDS`. Web: receiver `POST /api/webhooks/cj/<connectionId>/<pathToken>`, tracking in the catalog, "Automatic updates" on the Sync page, new wording in the connect / disconnect / replace-key dialogs. Mock CJ only.

**Who can decrypt the signing key (security model, unchanged): only the worker.** The HMAC key is the CJ account's `openId` (Vault kind `webhook_key`). The web receiver cannot read it and does not verify: it stores the raw body and `sign` header and answers 200. The worker verifies, then discards the body. This is option (2) of doc 05 §2.

How it behaves: both features are **opt-in and off by default**. Scheduled refresh re-reads tracked products older than the chosen interval (6, 12, 24, 48 or 168 h), at most 25 per run, trimmed to the remaining budget; five failed runs in a row switch it off with a reason. Alerts: turning them on registers the callback for the `product` and `stock` topics and subscribes tracked products (10 points per call of up to 100); verified alerts only mark tracked products as "changed", which become one `webhook_refresh` run after a 10-minute quiet window, limited to 30 % of the daily budget. Subscriptions are renewed after 25 days. Untracking unsubscribes. "Turn off alerts" cancels the callback, unsubscribes everything and returns to off. Replacing or removing the key, or disconnecting, switches alerts off locally and drops waiting messages.

Deviations from the design (doc 05) and S5b scope:
1. **Disconnect does not tear down at CJ.** Credentials are still wiped at once (S3 behaviour), so there is no `disconnect_cleanup` job. CJ-side removal is the explicit "Turn off alerts" step; the disconnect dialog says so. Without it CJ may keep sending until the subscriptions expire (30 days); messages are dropped.
2. Refresh is off by default (D7 proposed every 12 h).
3. Only `product` and `stock` topics are sent to `/webhook/set`. How CJ treats omitted topics is not documented: **verify in S9 before any real account**.
4. The receiver is rate limited per connection and globally, not per IP (CJ sends every account's alerts from the same addresses). The database also caps each connection (120 a minute, 500 waiting, 64 KB each, 24 h purge).
5. Optional daily discovery (D7) is not built.

Known limits and risks:
- The path token is part of the callback URL, so a hosting provider's access logs would contain it. Alone it cannot forge an alert (the signature is still required); it can only add rows that will be rejected, within the caps above. The Next dev server is told not to log these requests.
- The worker decrypts the key once per connection per processing pass (no caching), which adds one `secret_read` admin event each time.
- If a registration was in flight when the worker died and alerts are then switched off before any worker resumes, the state goes to off without a CJ call: a stale registration can remain at CJ.
- A refused unsubscribe is treated as already gone.
- CJ closing a topic by itself is not detected (the `closed` state is never set automatically).
- Products marked "changed" are not re-queued if their refresh run fails; the next schedule or alert covers them.
- Existing alert callbacks that other tools set for product / stock on the same CJ account are replaced (CJ keeps one per topic); the confirmation dialog says so.
- CJ webhook facts (topics, error code ranges 16060xx / 16070xx, response shapes, 30-day expiry) come from CJ's public docs and the mock; none is verified against real CJ.

Not done on purpose: "send to pipeline" bridge (S5c), budget UI beyond the meter, `ai` pool, Anthropic, real CJ, deploy.

Verification (2026-11-27, local only): database tests 741; worker unit 200 and integration 67; web unit 44, lint, type check, build, bundle scan; mutation checks 26/26 (SQL), 11/11 (worker), 6/6 (receiver); budget and queue concurrency checks; leak check including the signing key, callback token and alert text in database logs; manual run in the in-app browser against the mock CJ and a real worker.

Rollback: `supabase/rollbacks/20261127_p5b_tracking_refresh_webhooks_down.sql` (deletes the three job kinds, tracked products, inbox and hints). **Turn alerts off first**: rollback does not undo anything at CJ. Verified: schema identical to the pre-S5b dump (comments ignored), 599 earlier tests pass, migration re-applies (741).

### 9.19 S5c status — DELIVERED (send CJ catalog products to the Phase 2 pipeline), awaiting S6 approval
Built: `supabase/migrations/20261127000008_p5c_pipeline_bridge.sql` — `pipeline_items` (cap 200 per workspace), `pipeline_set` (member+, details required, all-or-nothing), `pipeline_products` (one row per product, runs under the caller's row-level security), and `live_picks` no longer accepts writes. Web: `src/lib/pipeline/` (mapping, evaluation, listing copy), "Send to pipeline / Remove" in the catalog, a separate CJ product page, CJ badge and All / My CJ / Demo filter, CJ pricing inputs in the Scoring lab, CJ branch in the Shopify CSV. No worker changes, no CJ calls, no points.

**What a CJ product shows.** Only what CJ sent, what could be checked and what the user typed. CJ products are a separate TypeScript type with no market, ad, demand, social, review or supplier-rating fields. They are mapped when read; nothing is copied.
- Scored: Hook (words in the title) and Logistics (delivery cycle and stock countries). The other five scores and the overall score are "not measured".
- Stage is "Needs review" or "Rejected", never shortlisted. Unknown values warn; they neither pass silently nor reject.
- Price = (CJ price + your shipping cost) × multiplier (default 3, editable). Shipping starts blank; until it is set a CJ product cannot be exported.

Deviations and choices (approved with the S5c scope unless noted):
1. Scoring shows only real data and user inputs, not the synthetic intel of doc 05 §7.4. The unused helper that modelled intel for live products was removed from `seed.ts`.
2. Old `live_picks` rows are kept and no longer read.
3. Restricted-goods and trademark word lists match **whole words** for CJ products. The demo catalog keeps its substring matching.
4. The supplier description is shown for reference only; it is not in the listing copy or any export.
5. Media Studio offers only "Clean photo" and "Size chart" for CJ products; the feature, comparison and video-script templates state things nobody checked.
6. Not in the scope: the search palette (Cmd+K) crashed on open before this session; fixed so CJ products can be searched.

Known limits and risks:
- CJ's `deliveryCycle` is shown as "CJ delivery cycle". What it measures is **unverified until S9**.
- Category mapping is rough; unmatched paths become "Other".
- Word lists are a coarse screen, not legal advice.
- Unknown stock exports as 0 with "deny", so a product with no stock numbers imports as sold out.
- The export file carries CJ's image links; the user must be allowed to use those images.
- The CSV `Title`, SEO and alt-text columns carry the supplier's title as plain text (formulas neutralised); only the HTML body is HTML-escaped.
- The pipeline holds at most 200 products.
- A viewer cannot add or remove pipeline products. As in Phase 2, the "Approve" button still reacts for viewers on screen; the app says their access is read-only and saves nothing.
- Fixed after S5c (2026-11-27): signed-in users held TRUNCATE / REFERENCES / TRIGGER / MAINTAIN on eight Phase 2 tables (`audit_log`, `enrichments`, `profiles`, `workspace_invites`, `workspace_members`, `workspace_products`, `workspace_settings`, `workspaces`) and MAINTAIN on `live_picks`. Row level security does not cover TRUNCATE, so any path that let that role run SQL could have emptied the audit log or saved products for every workspace. No such path is known: the Data API offers no such operation. `20261127000009_client_table_privileges.sql` revokes them from `anon`, `authenticated` and PUBLIC on all public tables; SELECT / INSERT / UPDATE / DELETE and `service_role` are unchanged. `tests/p8_privileges.test.sql` fails if any public table grants them again. Rollback: `rollbacks/20261127_client_table_privileges_down.sql` (run it before the S5c rollback). Verified locally: database tests 804, worker integration 67, leak / queue / budget checks, six deliberate re-grants caught, rollback gave a schema identical to before. Not applied to any hosted project.
- Found, not changed: the demo word lists match substrings ("pillow" matches "pill", "pineapple" matches "apple").

Not done on purpose: marketplace data, freight quotes, image display, AI copy, direct Shopify publishing, budget screens, real CJ, deployment.

Verification (2026-11-27, local only): database tests 796; web unit 63; worker unit 200 and integration 67; type check, lint, build, bundle scan; deliberate-break checks 22/22 (SQL) and 24/24 (pipeline library); queue, budget and database leak checks; key leak scan after the browser run. Demo scores, copy and CSV are locked by a hash test to their pre-S5c values. Manual run in the in-app browser against mock CJ and a real worker: details required, send one and send selected, pricing, profit, approve, all three export files, an unavailable product left out, hostile title and description rendered as text, remove, viewer view, 375 px width. The export files were read in the page; they were not imported into a real Shopify store.

Rollback: `supabase/rollbacks/20261127_p5c_pipeline_bridge_down.sql` removes the table and functions and restores `live_picks` writes; no catalog data is deleted. The web code must be reverted with it. Verified (before a one-line change to variant ordering inside a function the rollback drops): public schema identical to the pre-S5c dump, 741 earlier tests pass, migration re-applies.

### 9.20 S6 status — DELIVERED (budget screens, own cap, reserve for other CJ tools), awaiting S7 approval
Built: `supabase/migrations/20261127000010_p6_budget.sql` — `workspace_budget_caps`, `budget_overrides`, `budget_usage.warned_at`, ledger kinds `cap` / `override`; `budget_status` (extended), `budget_breakdown`, `budget_receipts`, `budget_set_cap` (admins and owners), `budget_override` (platform staff); `reserve_budget`, the remaining-points pre-check and the webhook-refresh allowance now follow cap, override and reserve. Web: `/app/usage` (today, CJ's own figures with when reported, what used points, daily cost of scheduled updates, recent days, ledger, CSV download, own cap), warning and stopped banners on Usage / Sync / Catalog. No worker source changes, no new CJ calls.

How the limit works:
- Share = 60 %, or up to 80 % while a staff override is live; an own cap lowers it (to as little as 10 %). Limit = share × CJ's daily total (50,000 assumed until CJ reports one). The cap belongs to the workspace, so it survives replacing or reconnecting the key.
- Reserve for the user's other CJ tools: the larger of 5,000 points or 20 % of the total. Work stops before CJ's last reported balance for today, minus what Arcatic spent since, drops into it. Before the day's first report only the share applies.
- A warning event is written once a day at 80 %; a refused hold writes `budget_blocked` with the reason (`daily_limit` or `cj_reserve`).

Behaviour changes to know:
1. A run waiting on CJ's quota error whose last report says 0 points left now **stops** (`budget_exceeded`) instead of resuming. It resumes only if a newer report shows points. The worker integration test was changed to match.
2. Once the reserve blocks, it stays blocked until 00:00 UTC unless a newer CJ report arrives (for example by replacing the key), although CJ refills points during the day.

Deviations from the planning documents (approved with the S6 scope): plan limits and workspace credits wait for a pricing decision; "you will reach the cap at HH:MM" is replaced by the estimated daily cost of scheduled updates; admins as well as owners can change the cap.

Known limits:
- No row exists in `platform_admins`, so nobody can use `budget_override` yet. There is no admin screen.
- Sync history lists the latest 20 runs, so "View" on an older ledger line does not reach it. The CSV has every entry (at most 50,000, newest first).
- Holds for one connection already take turns (job lock, one running job), so the race that matters is a cap change during a run; the concurrency check covers that.

Not done on purpose: pricing, plan limits, paid credits, AI budget (S8), new scheduling or retry behaviour (S7), real CJ, deployment.

Verification (2026-11-27, local only): database tests 900; web unit 74; worker unit 200 and integration 68; type check, lint, build, bundle scan; deliberate-break checks 34/34 (SQL) plus one for the cap-during-run race; queue, budget and database leak checks; key leak scan after the browser run. Manual run in the in-app browser against mock CJ and a real worker: usage figures against the mock's balance, saving a cap, 80 % warning, a two-page search stopped after page 1, used-up and reserve banners, CSV content, ledger link, viewer view, 375 px width. For the warning and blocked states the usage and balance figures were set directly in the local database. Two faults found there were fixed (a "100 %" label with points still left; the ledger link not highlighting its run). The staff override was tested in the database only. Not applied to any hosted project.

Rollback: `supabase/rollbacks/20261127_p6_budget_down.sql` removes the new tables and functions and restores the previous budget behaviour; caps and overrides are deleted, ledger rows are kept. The web code must be reverted with it. Verified: public schema (including permissions) identical to the pre-S6 dump; also run with a recorded cap change present; migration re-applies.

### 9.21 S7a status — DELIVERED (recovery, CJ outages, token renewal, health check), awaiting S7b approval
Built: `supabase/migrations/20261127000011_p7a_recovery.sql`; sync engine changes (`ensureUsable`, a recheck in the maintenance loop); waiting and renewal notices on Sync and Integrations; `npm run db:health` (`web/scripts/health-check.sh`). No new paid CJ calls.

- **Stuck connection fixed.** A run that finds the connection "waiting for CJ" now proves access with a free call and reopens it, then carries on. Only a key that was already fully validated can be reopened this way. A connection left waiting with nothing queued is validated again every 30 minutes.
- **CJ outages.** A scheduled or alert-driven run that fails with `cj_unavailable`, `ip_limit`, `rate_limit` or `quota` pauses both kinds of update for 30 minutes, doubling to 6 hours. What it did not update is due again when the wait ends. One notice per outage.
- **Token renewal** starts 30 days before expiry (once a day, and not within a day of a validation), hourly at most in the last 3 days. After 3 failed renewals in a row the Integrations card warns.
- **Health check.** Reports a problem (exit 1) when a run has been due or without a live lease for 10 minutes, or a connection has been waiting 60, verifying 20 or disconnecting 15 minutes. Exit 2: could not run. Nothing sends it anywhere yet; it must be run by hand or by whatever monitoring deployment brings.

Behaviour changes to know:
1. CJ-side failures no longer count toward the 5 that switch scheduled updates off. Other failures (including `cj_unknown`) still count.
2. A long outage therefore never switches updates off; they stay on, retrying every 6 hours.
3. Renewal calls now happen up to a month earlier than before.

Known limits:
- Alert-driven runs that fail still lose their "changed" marks.
- A never-validated key waiting on the address limit is rechecked every 30 minutes until it passes or is disconnected.
- An offline sync engine is listed by the health check but is not by itself a problem; its waiting runs are.
- Deleting a workspace through the Data API does not tell CJ to stop change alerts (same as Disconnect, see 9.18); the messages are dropped.

Not done on purpose: operator alerts by email or Slack, deleting old data, saved scheduled searches and the failed-items list (S7b), AI (S8), real CJ, deployment.

Verification (2026-11-27, local only): database tests 993; web unit 77; worker unit 207 and integration 73; type check, lint, build, bundle scan; deliberate-break checks 40/40 (SQL), 8/8 (worker), 6/6 (web text); queue, budget and database leak checks. Manual run in the in-app browser against mock CJ and a real worker: a search refused by the address limit resumed and the connection returned to Connected; renewal warning; a scheduled update failed after 5 attempts and the waiting notice appeared with updates still on; 375 px width without horizontal scroll; health check reporting a stuck connection (exit 1) and clean (exit 0); key leak scan afterwards. The retry waits were fast-forwarded, and the renewal-failure count and stuck time were set directly in the local database. Rollback was run on a database without test connections. Applying order: the migration before the new sync engine and web code. Not applied to any hosted project.

Rollback: `supabase/rollbacks/20261127_p7a_recovery_down.sql`, after reverting the worker and web code (the new engine calls functions the rollback drops). Verified: public schema (including permissions) identical to the pre-S7a dump; migration re-applies.

**Follow-up: engine slot leak (fixed 2026-11-27).** Present since S1: a connection removed by deletion (an owner may delete a workspace through the Data API; there is no screen for it) never gave back its sync engine slot, so an engine could fill up and new connections were not picked up. `supabase/migrations/20261127000012_p7a_free_slot_on_delete.sql` frees the slot when a connection is deleted by any route and recounts engines whose numbers had drifted. Reproduced with a failing test first (`p11_slots.test.sql`). Also made `p3_queue.test.sql` deterministic: jobs queued at the same instant were claimed in random order and it failed about half the time. Verified locally: database tests 1011 (ten runs in a row), worker integration 73, queue, budget and database leak checks, deliberate breaks 5/5, the recount on a drifted engine. Rollback `supabase/rollbacks/20261127_p7a_free_slot_on_delete_down.sql` (schema identical to before; corrected counts are kept). Run it before the p7a rollback if reverting both.

### 9.22 S7b status — DELIVERED (saved and scheduled searches, search cost on Usage, failed items list), awaiting S8 approval
Built: `supabase/migrations/20261127000013_p7b_saved_searches_failed_items.sql`; job kind `saved_search` in the sync engine; "Saved searches" and "Failed items" on Sync; "Scheduled searches" on Usage; a Catalog filter for one run's new products. No new CJ endpoint.

- **Saved searches.** Up to 5 per workspace (words, ships to, price range, pages, products per page). Run by hand, or every 12 hours, daily, every 2 days or weekly. Admins and owners save, schedule and delete; members and above run. Runs list newest products first and link to the products they found for the first time.
- **Scheduling** stays in the sync engine (not pg_cron). One scheduled run per connection at a time, behind anything a person starts; between pages it gives way to a waiting job and later continues where it stopped.
- **Points.** 50 per page. All scheduled searches together may use at most 30 % of the daily limit. A run is queued only when all of it fits; otherwise it is held back, stays due and runs once there is room.
- **Failures.** During a CJ outage scheduled searches wait with automatic updates and retry. Five other failures in a row turn that schedule off and show why. Disconnecting turns every schedule off; the saved searches remain.
- **Failed items.** Every product or search page that failed and has not succeeded since (latest 200). Retry selected (cost shown first; up to 25 products, or 20 pages of one search) or dismiss. Members and above act; viewers can read.

Behaviour changes to know:
1. A run that fails as a whole now records what it never reached, so it appears on the list and in run history with a retry button. This includes updates started by a CJ alert.
2. Dismissing also removes the entry from that run's failed lines in run history.
3. "Run now" lists newest products first too.
4. A page CJ no longer has can stay listed until a later complete run of that search, or until dismissed.

Differences from the plan: no separate per-run points limit (at most 5 pages, so at most 250 points); no CJ listing-date filter (sorted by newest instead).

Known limits:
- **Newest-first does not work** (found in S9a, §9.25). `orderBy=3` returns products in no date order, so scheduled searches do not reliably find new listings, whatever the two lines above say. The wording and the forced ordering are removed in milestone 1 (`07-product-milestones.md`).
- A page already being fetched finishes before a scheduled run gives way. Automatic product updates do not give way.
- The CJ outage wait is per connection and shared with automatic updates.
- "Run now" stays clickable with no points left; the run is then refused with a message.
- Alert-driven runs that fail still lose their "changed" marks.

Not done on purpose: email or Slack notices, category picker, deleting old data, AI (S8), real CJ, deployment.

Verification (2026-11-27, local only): database tests 1179; web unit 90; worker unit 212 and integration 77; type check, lint, build, bundle scan; queue, budget and database leak checks; deliberate-break checks 58/58 (SQL), 8/8 (worker), 16/16 (web helpers; none on the screens). Rollback tested in a throwaway Postgres built from the migrations: public schema identical to the pre-S7b one, existing saved-search rows handled, migration re-applies identically; the local database's function bodies match that clean build. Browser run against mock CJ with a real worker (maintenance interval shortened to 5 s): save with a daily schedule, the run happening by itself, new-products link, Run now, duplicate name refused, waiting-for-points line, delete, failed products and a failed page retried and dismissed, Usage estimate, 375 px width without horizontal scroll, no console or server errors. Failures were forced by setting remaining points directly in the local database; the connection was created by script. It fixed two things: "No points are used on a schedule" was no longer true, and the saved-search row was cramped on a phone. Not exercised in the browser: the schedule turning itself off, the outage wait, giving way, and the member and viewer views (the first three and the role rules are covered by automated tests). The browser-path leak scan matched one line in the database log, a made-up key literal in `p11_slots.test.sql` logged when the database tests ran; nothing matched from the browser run. Test data removed afterwards. Applying order: the migration before the new sync engine and web code. Not applied to any hosted project.

Rollback: `supabase/rollbacks/20261127_p7b_saved_searches_failed_items_down.sql`, after reverting the worker and web code, and before any older rollback. Saved searches are deleted; their past runs remain as ordinary searches; dismissed entries count as failed again.

### 9.23 S8a status — DELIVERED (connect an Anthropic key: store, check, replace, disconnect), awaiting S8b approval
S8 was split: **S8a** is the connection, **S8b** writing copy with Claude. Nothing is generated or billed yet; copy still comes from the template generator.

Built: `supabase/migrations/20261127000014_s8a_anthropic_connection.sql`; `@anthropic-ai/sdk` 1.14.0 in the sync engine only; an Anthropic card under Integrations; `worker/test/mock-anthropic/`.

- **Connect, replace, disconnect.** Admins and owners only. The key goes straight into Supabase Vault and is never shown again. Disconnect deletes it at once; it stays valid at Anthropic until the person deletes it there.
- **Check.** The engine lists one model (free) and shows connected, rejected, not allowed, billing problem or couldn't be reached. This does not show whether the account has credit. Nothing rechecks a working key on a schedule: "Check again" or replacing it does.
- **No CJ account slot.** Any online engine may run the check, and whichever holds that job's lease may read the key. CJ keys stay bound to one engine.
- **Wrong key, wrong form.** An Anthropic key is refused by the CJ form and the reverse, in the web app and in the database. Admin keys and sign-in tokens are refused.
- **Engine requests.** Fixed destination, a short fixed header list, no redirects; nothing from `ANTHROPIC_*` environment variables applies. Anthropic's error text is never stored.

Fixed on the way:
1. A signed-in admin could already save an Anthropic key through the database API, and the old check would have sent it to CJ. Checks are now routed by provider and each provider has its own key reader. The migration disconnects any Anthropic connection that already exists and deletes its key.
2. Removing an Anthropic connection would have reset the workspace's CJ change-alert subscriptions.
3. Any member could save copy labelled as written by Claude. Only template-labelled rows are accepted from the browser now; S8b's writer is the engine.

Engine settings: `ARCATIC_ANTHROPIC_BASE_URL` and `ALLOW_TEST_ANTHROPIC_BASE_URL` (see `worker/.env.example`). Production needs neither. In test mode with no URL the engine makes no Anthropic calls.

For S8b: `ai_read_key` allows only the `validate` job and must be widened to the generation job kind; the SDK header list in `worker/src/anthropic/client.ts` must be extended if a beta header is used; the model is still to be chosen.

Known limits:
- Real Anthropic behaviour is unverified. Everything ran against the mock.
- A key revoked at Anthropic keeps showing "Connected" until checked again or until S8b uses it.
- An old copy labelled "Claude" held only in a browser's local storage would now be refused on upload.

Not done on purpose: any generation, AI budget or usage metering, model choice (S8b), real CJ, deployment.

Verification (2026-11-27, local only): database tests 1246; web unit 94; engine unit 227 and integration 84; type check, lint, build, bundle scan; database leak check (now with Anthropic canaries), queue, budget and health checks. Deliberate-break checks: 8/8 database, 6/7 engine, 3/3 web helpers; none on the screens. The one undetected break was removing the engine's exact-value redaction of the key, because the `sk-ant-` pattern redacts it anyway. Rollback: public schema identical to the pre-S8a dump, the migration re-applies identically, an Anthropic key and its Vault row deleted while the CJ one stayed; the upgrade over a pre-existing Anthropic connection deleted its key. Browser run against mock CJ and mock Anthropic with a real worker: wrong key kind and admin key refused, rejected, replace to connected, check again, couldn't be reached (retries hurried by editing `run_after`), disconnect; CJ stayed connected with one slot used; no key in the engine or web server logs; no browser console errors. It fixed one thing: after a key was replaced, the card showed the old key's "Last verified" date. Not exercised in the browser: billing and not-allowed states (covered by tests), member and viewer views, phone width. Test data removed afterwards. Applying order: the migration before the new engine and web code. Not applied to any hosted project.

Rollback: `supabase/rollbacks/20261127_s8a_anthropic_connection_down.sql`, together with reverting the engine and web code, and before any older rollback. Anthropic connections are removed and their keys deleted.

### 9.24 S8b status — DELIVERED (write listing copy with Claude), awaiting S9 approval
A member can ask Claude for a listing draft for one CJ pipeline product, billed to the workspace's own Anthropic key. Everything below ran against mocks: **no real Anthropic request has ever been made.**

Built: `supabase/migrations/20261127000015_s8b_claude_copy.sql`; `worker/src/copy/` (request, checks) and `jobs/write-copy.ts`; a "Claude copy" panel on the CJ product page; approved drafts in Exports; a Claude section on Usage.

- **Asking.** "Write with Claude" on the Listing copy tab (members and up), with the estimated cost shown first. Model `claude-sonnet-5-5`, effort low, fixed answer shape, one product per click.
- **What is sent.** Title, category, option names, weight, size. No supplier text, SKUs, prices, images or workspace data.
- **What comes back.** Audience suggestion (not published), title, description, search title and description, tags, image alt text. It is a draft; exports keep the factual copy until someone presses "Use in exports". A new draft resets that approval. If the product's facts change, the draft is out of date and exports use the factual copy.
- **Checks.** Word lists for shipping, returns, safety, health, popularity, price and brand claims, numbers not in the facts, links and code. A flagged draft cannot be approved (database rule, not only the button).
- **Money.** $10 a month by default; admins set $0 to $100. 20 requests an hour per workspace. $0.15 is held per request until the real cost is known, so writing stops when less than $0.15 is left (a limit under $0.15 allows none). Figures are estimates at $2 / $10 per million tokens; the Anthropic Console is the bill.
- **No double billing.** A request is marked sent before it leaves and is never sent twice. Without a known answer (dropped connection, server error, engine stopped) it is counted at the full $0.15 and not retried.
- **Key problems.** A rejected key, missing permission or no credit marks the connection and withdraws the other waiting requests free of charge. Rate limits and overload wait and try again.

Differences from the plan: limits are in dollars, not "AI credits"; CJ products only (demo products keep the template generator); no video script and no scores from Claude. Not included: bulk writing, editing a draft, images or video, platform-paid AI, deployment.

Fixed on the way:
1. The factual copy fields made the CJ product page wider than a phone screen.
2. The engine log hid token counts, because any field named "…token…" is redacted.

Known limits:
- Real Anthropic behaviour is unverified: the request settings, the structured answer, the fallback header and how an empty balance is reported.
- Cost per product is unmeasured. "Usually under $0.04" is an estimate until real runs are seen.
- The "retried on a backup model" behaviour covers only declines in the `cyber` and `frontier_llm` categories (on Claude Sonnet 5, same price). For product copy it will rarely apply: a declined product usually just gets no draft.
- The checks are English word lists. A claim worded differently, a number written as a word or text in another language can pass. A person has to read the draft.
- A request cancelled after sending still counts against the month and the hour.
- If Exports cannot refresh drafts it warns, but still uses the ones loaded earlier.
- A revoked key shows "Connected" until it is checked again or a writing request finds out.

Verification (2026-11-27, local only): database tests 1339; web unit 104; engine unit 253 and integration 92 (the full integration run preceded the log field rename; the 8 writing tests were rerun after it); type check, lint, build, bundle scan; database leak check, queue, budget and health checks. Deliberate-break checks: 21/21 database (one caught by the S8a test file), 14/14 engine and web code; none on the screens or server actions. Rollback: public schema identical to the pre-S8b dump and the migration re-applies identically (done with no AI data present). Browser run against mock CJ and mock Anthropic with a real worker, on two products seeded by SQL: no-key state, connect a made-up key, write, approve, Exports label and CSV preview, a flagged draft blocked, Usage list, lowering the limit stops writing on both pages, phone width, no console errors; the made-up key was absent from engine and mock logs, container logs, the database and the web server log. Not exercised in the browser: "Stop using", an out-of-date draft, the viewer role, the declined / rejected key / no credit / rate limit messages (tests cover the engine side), file downloads, the Integrations activity labels, light theme. Test data removed afterwards. Applying order: the migration **before** the new engine and web code (the new web code fails to load a workspace without it). Not applied to any hosted project.

Trying one real product (yours to do, billed to your key): with the local database, mock CJ and web app running, start the engine with `ARCATIC_ANTHROPIC_BASE_URL=https://api.anthropic.com npm run worker`, enter your key under Integrations, load a product into the pipeline and press "Write with Claude". CJ stays on the mock.

Rollback: `supabase/rollbacks/20261127_s8b_claude_copy_down.sql`, together with reverting the engine and web code, and before any older rollback. Drafts, request history and limits are deleted.

### 9.25 S9a status — PARTIALLY VALIDATED against real CJ; the rest is deferred to a later validation phase
**Owner's decision (2026-11-27).** No further real CJ recordings, real Claude draft or live integration check until the core product and all planned integrations are complete. Until then:
- The two saved recordings (wrong key; full read-only run) are the source of truth for what was tested.
- Anything untested is built on mock data labelled as invented, with a cautious fallback, and is never described as checked against real CJ.
- A new recording is asked for only if a security or data-loss problem cannot be settled without it.
- Stock is shown as unknown, never as zero. The separate CJ stock lookup is not used until it is proven reliable.
- Nothing is called "newest". Results are "CJ catalog results" until CJ gives an ordering that a real answer shows to work.

The earlier split into S9b and S9c is replaced by the product milestones in `07-product-milestones.md`.

Done:
- The whole project is under local version control (nothing pushed). The earlier `web/` repository held only the starter commit; a copy is in `.backups/` (not tracked).
- `worker/scripts/record-cj.ts` (`npm run record-cj`, see `worker/README.md`): read-only calls through the engine's own CJ client, hidden key prompt, 300-point cap, account details removed from what is saved.
- The owner recorded real CJ on 2026-11-27: 240 points, every call charged as CJ documents. Trimmed answers are test fixtures (`worker/test/fixtures/cj/`).
- The engine and the mock CJ were corrected where CJ differed (below).

**Which assumptions held**

Held:
- Sign-in, renewal and the category list work. Both tokens last 180 days.
- `openId` is a short number (5 digits) and survives JSON parsing. `pointsInfo` is at the top level.
- Search: rows under `data.content[].productList`; ids pass the engine's pattern (several id formats); price ranges as "19.50 -- 30.50"; the price filter was honoured.
- Product details: variants with SKU, option name, price, weight and size; images; description.
- "Not found" is code 1602001.
- Points per call: search 50, product 10, sign-in / renew / categories 0.

Failed, **fixed**:
- Category names are null unless the search sends `features=enable_category`. The engine now sends it. Products synced earlier get names when synced again.
- A "not found" product call **is charged** 10 points. The engine refunded it, so its count ran lower than CJ's. It now counts it.
- The recording script's report counted a null category name as present.

Failed, **open** (fallbacks decided above; the code changes are in milestone 1):
1. **Product details carry no stock.** `variants[].inventories` and `inventoryNum` were null on all 10 variants of 3 products. For real products: stock by country is empty, the stock rule says "unknown", the warehouse part of the logistics score has nothing to go on, and **Shopify export writes 0 stock**. CJ documents a separate call, `product/stock/getInventoryByPid` (10 points), not yet tried. Using it would double the cost of loading details (10 → 20 points a product).
2. **`orderBy=3` is not "newest first".** The search sends no creation dates (`createAt` null). The ids encode one: the "newest" results ran from 2021 to 2024 in no order, while products from 2026 exist. So **saved searches do not look for the newest products**, contrary to §9.22: a repeated run is not looking at new listings and can miss them. CJ documents `timeStart` / `timeEnd` (listing date) and `productFlag=1` (new products), neither tried.

Other things seen (nothing changed):
- Search rows have no supplier name, delivery time or SPU, so "delivery time unknown" applies to real products and the supplier column is empty.
- A nonsense keyword still returned 501 products (CJ appears to split on hyphens and match loosely). What an empty result looks like is still unseen.
- Search rows carry `warehouseInventoryNum` (total stock, not by country); the engine does not keep it.
- Renewing a still-valid token returned the same tokens. What renewing a revoked one does is unseen.
- A 5-digit `openId` makes CJ's webhook signature a weak check: the secret path in the callback address is the real protection, and `openId` is hidden from logs by field name, not by value. To settle in S9c.

Mock CJ now matches the above (stock only with the `mockstock` marker; `orderBy` ignored). Kept different on purpose and listed in its header: `openId` is a string, renewal returns a new token, the category list is empty, keywords match exactly.

Not checked: the separate stock lookup, the listing-date and new-product searches, an empty search result, stock by country anywhere, webhooks and subscriptions (setting them could overwrite another tool's alert settings; S9c), rate-limit and out-of-points answers, an account with a different points level. One real Claude draft with the owner's key (optional) was not done.

**Second recording: no output, so nothing from it is used.** `npm run record-cj-more` was prepared (stock lookup for two products, searches by listing date and by `productFlag=1`, one nonsense word). The owner reported running it, but no output folder from it exists; the only saved runs are the two above. The stock lookup and both new-product searches therefore stay **unverified**. The command is kept for the validation phase and was checked against the mock only (engine unit 281, type check, build, break checks 7/8; the eighth change has no visible effect). Integration tests passed afterwards (93).

**First real run (2026-11-27): stopped at sign-in.** CJ rejected the key with code 1600005 ("APIkey is wrong"), HTTP 200, `success: false`, `pointsInfo` at the top level. 0 points used. Nothing else is checked yet.
- Bug found and fixed: the engine did not know 1600005 and would have retried a wrong key as an unknown error instead of telling the user. 1600004, 1600005, 1600006, 1600008 and 1601000 (CJ's documented key and account failures) now mean "invalid credentials". Only 1600005 has been seen for real. The mock now answers a wrong key with it, and the recorded answer is a test fixture (`worker/test/fixtures/cj/`).
- The script now says why it stopped.
- After the fix: engine unit 269 and integration 92, type check, build. Database and web tests not rerun (no change there).
- Noticed, not changed: the engine treats 1604000 as "points used up"; CJ's list says it means the money balance is too low (an order error, which the engine's calls should not meet).

Verification after the full recording (2026-11-27, local only): engine unit 277 and integration 93, type check, build; deliberate-break checks 8/8 (engine, script and mapping). Database and web tests not rerun (no web or database code changed).

Verification of the recording script before the run: engine unit 263 (10 new), type check, build; deliberate-break checks 12/12 plus the final "delete everything" check; the hidden prompt driven in a real terminal against the mock. Database, web and integration tests were not rerun: no engine, web or database code changed. One of about 35 unit-test runs had a single failure on a heavily loaded machine; the test was not identified and 31 later runs passed.
