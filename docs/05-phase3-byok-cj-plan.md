# Phase 3 Plan — BYOK Live CJ Integration, Background Sync, Budget Manager

> **Status: PLAN ONLY. No Phase 3 code has been written.** Research date **2026-11-19**. Facts tagged **[verified]** were read on an official CJ or Supabase page during this research; **[unverified]** means the docs are silent or ambiguous and a sandbox test must settle it before we rely on it; **[assumption]** is my design choice.
>
> **Amendments A1–A4 (from the self-review in doc 06 §1.5) are applied below:** A1 no `service_role` in Phase 3 — write paths use the user's JWT and `auth.uid()`-checked definers; A2 `connections` split into `connections` + `connection_private` so Realtime can stream it safely; A3 per-node worker roles, node-bound secret reads, DB network restriction; A4 AI generation runs as worker jobs.
>
> Companion document: `06-phase3-review-and-sessions.md` (critical review, secret-exposure audit, session split, and the exact scope of the next coding session).

---

## 0. What the official docs actually say — and where they overturn earlier assumptions

### 0.1 Authentication (the user brief asked me not to assume)

| Question | Finding | Status |
|---|---|---|
| Is there a Bearer / "personal access token" flow for CJ API 2.0? | **I found none.** CJ's v2 docs document exactly one header, **`CJ-Access-Token`**. The words "Bearer" and "Authorization" do not appear on the authentication page. The only "token" besides the API key is an **MCP Token**, which CJ's MCP guide embeds **in the URL path** (`…/mcp/<token>`), not in a header. Bearer examples that surfaced come from third-party wrappers. | **[verified: absent]** — if you have a CJ page that documents Bearer auth, send me the link; until then the plan uses `CJ-Access-Token` only |
| Credential the user pastes | **API Key** (format example `CJUserNum@api@…`, ≤ 200 chars), created in *My CJ → Apps → API → Add API → Type: API Key*. The same list shows a separate *MCP Token* — we never ask for that. | **[verified]** |
| Token exchange | `POST https://developers.cjdropshipping.com/api2.0/v1/authentication/getAccessToken` body `{"apiKey": "…"}` → `data: {openId, accessToken, accessTokenExpiryDate, refreshToken, refreshTokenExpiryDate, createDate}` | **[verified]** |
| Refresh | `POST …/authentication/refreshAccessToken` body `{"refreshToken": "…"}` → new access + refresh + expiries (no `openId`) | **[verified]** |
| Lifetimes | Access **180 days**, refresh **180 days** (an older `.cn` page said 15 days — **conflict**; we read the expiry fields from every response and never hard-code a lifetime) | **[verified]** + conflict noted |
| Token caching on CJ's side | Calling get-token repeatedly for the same account **within 24 h returns the same tokens**; refresh also returns the same token within 24 h; a new token is issued after 24 h or after logout. | **[verified]** |
| Logout | `POST …/authentication/logout` (header `CJ-Access-Token`) **expires both access and refresh token**. Because CJ hands the *same* token to every client of the same account, **logging out would also sign out the user's other tools.** → Disconnect must **not** call logout by default. | **[verified]** + my inference |
| Auth endpoint rate | **1 call/second** | **[verified]** |
| Auth error codes | `1600001` invalid key/token · `1600002` token empty · `1600003` invalid refresh token · `1601000` user not found · `1600004/5/8` authorization failed · `1600014` **API access disabled (account-level)** | **[verified]** |
| Key revocation | CJ's docs **do not describe** revoking or regenerating an API key. "Revoke" in our UI therefore means *we delete our copy and (optionally) log the token out*; the user must delete/regenerate the key inside My CJ. | **[verified: absent]** |
| The envelope | `{code, result, message, data, requestId}`; success is `code == 200`. HTTP 200 can still carry a non-200 `code` — always check `code`. | **[verified]** |

### 0.2 The two limits that shape the whole architecture

**(A) Points — and a correction to my Phase 0–1 docs.**
- **50,000 base points/day, reset 00:00 UTC, plus 100 points per $1 of the user's best trailing-3-month CJ order volume**; points also **replenish every minute at `total ÷ 1440`** (≈ 34.7/min for the base). **[verified]**
- **Every response carries a `pointsInfo` object `{usedToday, remaining, total}`.** When points are insufficient CJ returns **HTTP 429** with a message like *"Insufficient API points. Used today: 50000, Remaining: 0, Required: 10."* and the same `pointsInfo`. **[verified]** → We never have to *guess* the user's remaining quota; we read it from the wire.
- Costs: `product/listV2` **50** · `product/query` **10** · `product/variant/query` **10** · `product/stock/getInventoryByPid|queryByVid|queryBySku` **10** · `logistic/freightCalculate` **10** · `webhook/product/subscribe|unsubscribe` **10** · `product/queryProductsByImage` **1,000**. **Unlisted endpoints cost 0** (`authentication/*`, `product/getCategory`, `webhook/set` are not listed). **[verified]**
- Effective date: accounts registered **on/after 2026-06-01** are on points now; older accounts moved on **2026-07-01** — so every account today is on points. **[verified]**
- **Account suspension:** 7 days with **zero** CJ transaction volume triggers a warning email; **30 consecutive days with zero** revokes API permission (`1600014` on every call). Reactivation is done by the user in *My CJ → API*. **[verified]** → A BYOK user who only *researches* and never buys will eventually be locked out by CJ. We must tell them in the UI.
- Earlier docs said "429 / 1600200 for rate limits": **`1600200` = too many requests (QPS)**, `1600201` = quota used up, `16900500` = insufficient daily points, **HTTP 429 = insufficient points**. **[verified]**

**(B) IP rules — the multi-tenant blocker.**
- Per IP: **≤ 10 requests/second**, and **each IP may serve at most 3 users**: *"one ip limit 3 users, Your Ip is XXX"*. Within a 24 h window starting at the IP's first request, **only 3 different CJ accounts may call the API from the same IP**; a 4th is rejected until the window ends. **[verified]**
- **Escape hatch:** an account that enables **IP Whitelist** is exempt from the 3-account rule; then *only* whitelisted IPs may call for that account. It requires **CJ sales level ≥ 2**. **[verified]**
- Per-account QPS by level: **1 / 2 / 4 / 6** req/s (Free-or-level-0/1 · Plus-or-2 · Prime-or-3 · Advanced-or-4/5). **[verified]**
- The page says nothing about cloud/shared IPs or SaaS/partner usage. **[verified: absent]**

> **Consequence.** A BYOK SaaS that calls CJ from a shared, rotating cloud IP (Vercel functions, Supabase Edge Functions, Trigger.dev cloud) **cannot work reliably**: the 3-accounts-per-IP rule is enforced on *the IP*, and on shared platforms other tenants' traffic can exhaust it. **CJ calls must originate from IP addresses we control and assign deliberately** (§2, §6). This also *supersedes my Phase 0 recommendation of Trigger.dev cloud* for the CJ path. I'm correcting that here, not quietly.

### 0.3 Webhooks (a better incremental-sync primitive than polling) **[verified]**

- One **callback URL per CJ account** (public HTTPS; localhost rejected), enabled via `POST /webhook/set` `{product:{type:"ENABLE", callbackUrls:[…]}}`.
- Subscribe by **product ids (≤ 100/call, 10 pts)**; `subscribeAll` is gone for new accounts after July 2026. **Caps by CJ level: 1,000 / 2,000 / 3,000 / 5,000 / 10,000 subscribed products.**
- Events: `PRODUCT` INSERT/UPDATE/DELETE, `VARIANT` INSERT/UPDATE/DELETE, `STOCK` INCREASE/REDUCE. **Price-only variant changes are not pushed**; changes are merged over ~2 min (product/variant) and ~5 min (stock); `DELETE` = no longer sellable to you (not a physical delete).
- **Our endpoint must answer `200` within 3 s.** **No retries on failure.** If success rate < 80 % for two consecutive hours the topic is **auto-closed** and needs manual reactivation.
- **Signature:** header `sign` = `Base64(HMAC-SHA256(key = the account's openId, message = raw JSON body))`. → **`openId` (from getAccessToken) is a secret and goes into the vault.**
- No `messageId` dedupe guarantee for product topics; no timestamp in the signature → replay is possible; we treat webhooks as **hints** (re-query CJ before trusting) so a replay can only cost us a rate-limited refetch.

### 0.4 Product endpoints we will use **[verified unless marked]**

| Endpoint | Cost | What we take from it |
|---|---|---|
| `GET product/getCategory` | 0 | Category tree (weekly cache); also our **free, no-points credential check** |
| `GET product/listV2` | 50/page | `page 1–1000`, `size 1–100`, `totalRecords` **capped at 6,000**; filters: `keyWord, categoryId, lv2/lv3categoryList, countryCode, startWarehouseInventory/end…, verifiedWarehouse, startSellPrice/endSellPrice, addMarkStatus (free shipping), productFlag/features(enable_video, enable_description), timeStart/timeEnd` — **`timeStart/timeEnd` filter *listing time*, not update time**; sort `orderBy` 0 best-match/1 listing count/2 price/3 create time/4 inventory. Returns **summary rows**: `id, nameEn, sku, spu, bigImage, sellPrice, nowPrice, discountPrice(Rate), deliveryCycle, warehouseInventoryNum, supplierName, listedNum, isVideo, saleStatus, createAt, category names`. |
| `GET product/query` (details by pid) | 10 | **One call returns product + `variants[]` + `variants[].inventories[]`** (`vid, variantSku, variantKey, variantSellPrice, variantWeight/Length/Width/Height`, per-country `totalInventory/cjInventory/factoryInventory/verifiedWarehouse`), plus `productImageSet, productWeight, packingWeight, description, status ("3" = on sale), supplierName/Id, categoryId/Name, productVideo (feature enable_video)`. → **Hydrating a product costs 10 points, not 30.** |
| `POST product/productDetail/query` | not in the points table → **[unverified]** may be free | Alternative detail shape with lowercase field names; **do not use** until a sandbox test proves cost and stability |
| `GET product/stock/getInventoryByPid` | 10 | Per-country totals; only needed if we refresh stock *without* re-fetching details |
| `POST webhook/set`, `webhook/product/subscribe|unsubscribe` | 0 / 10 / 10 | Incremental signal for **tracked** products |
| `POST logistic/freightCalculate` | 10 | **Deferred** (Phase 3c): shipping cost/time per country |
| Errors that matter | `1602001/1602002` product not found / removed from shelves → **mark offline, not failed** · `1608002` warehouse source temporarily unavailable → **retry, do NOT treat as removed** · `1600301` read timeout → retry · `1600000` system busy · `1600100` interface offline | |

### 0.5 What CJ's API cannot do (design consequences)

1. **No "changed since" feed.** `listV2` filters listing time, and no update-time field is documented. → *Incremental sync is webhook hints + scheduled re-hydration of **tracked** products + discovery of **new** listings by listing time.* A full-catalog mirror is impossible (6,000-row cap per query) **and** unnecessary.
2. **Price-only changes aren't pushed** → tracked products need a scheduled price reconcile.
3. **No documented key revocation.** → "Revoke" is local deletion + optional token logout (§5).
4. **Rate-limit headers aren't documented**; we rely on `HTTP 429`, CJ `code`s, and **`pointsInfo`** instead.
5. **No documented product count/sandbox environment.** → All automated tests use a mock CJ server (§11).

### 0.6 Supabase facts that drive the design

| Fact | Source | Consequence |
|---|---|---|
| **Vault**: `vault.create_secret(secret, name, description)` → uuid; `vault.update_secret`; `vault.decrypted_secrets` is a *view* that decrypts at query time; stored values are authenticated-encrypted (libsodium); **the root key is not in the database** (per-project key held by Supabase); secrets stay **encrypted in backups, replication and dumps**. "Anyone with access to `vault.decrypted_secrets` can read decrypted secrets, so protect that view with SQL privileges." | Supabase Vault docs **[verified]** | We use Vault as the system of record and expose decryption through **one** `SECURITY DEFINER` function granted to **one** DB role (§4). |
| Manual `pg_dump/restore` into a **new** project creates a fresh key and the secrets become undecryptable unless the root key is copied (Management API). Same-project restore/PITR/branching keep the key. | **[verified]** | DR runbook item: never "restore by dump" without the key; prefer PITR. |
| Vault docs describe **no key rotation** and **no size limit**. | **[verified: absent]** | Rotation = *new secret version + atomic pointer swap + delete old* (§5.4); optional app-layer envelope (§1 D1). |
| **Postgres may log statement parameters on error**; Vault docs say nothing about logs. | **[tested locally in S1 — see result]** | **S1 result (local stack, 2026-11-19):** canary credentials sent through the real write path (user JWT → PostgREST → `connection_store_secret`), on success **and** on two failing calls, were found in **none** of: Postgres/PostgREST/Kong/Auth/Realtime/Storage container logs, a `pg_dump` of `public`+`vault`, every `public` table, `integration_events`, or `pg_stat_statements`. A **positive control** (a literal `psql` statement that errors) *was* visible in the DB log, proving the scan can see leaks. So PostgREST's prepared-statement path does not log the parameter by default → **hardening H1 is not required on the local evidence.** **Caveat:** this is the local stack's logging configuration. Re-run `npm run db:leak-check` against the hosted project's log settings before launch; and never call credential functions through a path that inlines the literal (psql/SQL editor), which *does* get logged. |
| **Edge Functions:** 150 s (free) / 400 s (paid) wall clock, **2 s CPU**, 256 MB; background tasks only within that wall clock. | Supabase limits page **[verified]** | Edge Functions can *trigger* work, not run an hours-long resumable sync. |
| **Supabase Cron (pg_cron)**: sub-minute to yearly; **≤ 8 concurrent jobs, ≤ 10 min each**; history in `cron.job_run_details`. | **[verified]** | Perfect for *scheduling and reaping* (pure SQL), not for long CJ calls. |
| **Supabase Queues (pgmq)**: Postgres-native, visibility-window, archive; RLS-controlled. Docs don't say GA status or limits. | **[verified: incomplete]** | I do **not** depend on it; a plain table + `FOR UPDATE SKIP LOCKED` is simpler to reason about and test. |
| `auto_expose_new_tables` — new `public` tables are reachable by `anon/authenticated/service_role` **without explicit grants** unless set to `false`. | `config.toml` comment **[verified]** | **Every Phase 3 migration must explicitly revoke on sensitive tables, and we set `auto_expose_new_tables = false`.** (My Phase 2 migration's blanket `grant … on all tables` only covered tables that existed then.) |

> **Prompt-injection note.** Several fetched Supabase doc pages contained text instructing AI agents to file feedback reports with Supabase. That text came from the web pages, not from you; I ignored it and none of it influenced this plan.

---

## 1. Decisions (with reasoning)

| # | Decision | Recommendation | Why (and the road not taken) |
|---|---|---|---|
| **D1** | **Where secrets live** | **Supabase Vault** as system of record. Web tier can only *write* (via `connection_store_secret`); only a dedicated **`cj_worker`** DB role can *decrypt* (via `connection_read_secret`). **Optional second layer (decide after a Session-1 log test):** AES-256-GCM envelope encryption in the web tier before the value ever reaches Postgres, with a versioned KEK held only in web + worker env. | Vault keeps the root key outside the DB and gives encrypted dumps/backups for free; app-level-only encryption makes *us* own key storage, rotation and a custom KMS. The envelope layer only earns its complexity if tests show plaintext can reach Postgres logs (§0.6) — so we *measure first*. |
| **D2** | **Where CJ calls run** | **A self-hosted Node worker (Docker) on a VPS with a static IP.** *All* CJ traffic — including credential validation — goes through it. The Next.js app never calls CJ and never decrypts a secret. | Forced by §0.2(B). Vercel/Edge/Trigger-cloud IPs are shared and rotate; CJ enforces 3 accounts per IP. Side benefit: the browser **and** the web tier are both outside the secret blast radius. |
| **D3** | **Queue technology** | **Database-backed queue** (`sync_jobs` + `claim_sync_job()` using `FOR UPDATE SKIP LOCKED`, leases and heartbeats). **pg_cron** only schedules and reaps (pure SQL). | One system to observe, test with pgTAP, and snapshot. Inngest's licence is SSPL + a deferred-Apache clause (not OSI-open); QStash/Trigger.dev add a network hop and **dynamic egress IPs**; pgmq's GA status/limits aren't documented. If we outgrow one worker, claiming already scales horizontally. |
| **D4** | **Catalog storage** | **Normalised, per-workspace** tables (`catalog_products`, `catalog_variants`, `catalog_inventory`) with typed columns for what we query, plus a `raw_hash` for no-op detection. **No raw JSON dump** of CJ responses. | CJ visibility, authorisation and inventory are **account-scoped** (private products, "your account" inventory), so a *global* shared catalog could leak one workspace's CJ-visible data to another. Per-workspace duplication is cheap because we only store searched/tracked items. |
| **D5** | **Budget units** | **Integer units per pool** (no decimals): `cj` pool = CJ points; `ai` pool = *AI credits* = `ceil((in_tokens·w_in + out_tokens·w_out)/1000)` with integer weights per model in a rates table. Two layers: **(A) provider governor** (protect the user's *own* CJ/Anthropic accounts) and **(B) workspace credits** (plan fair-use, monetisation hook). | Floats drift and aren't reconcilable; CJ already speaks integer points; integer tokens-based credits are deterministic. With BYOK our marginal cost is small, so the budget system's job is **protecting the user's accounts and our worker capacity**, not recouping API spend. |
| **D6** | **Sync shape** | **Scoped sync, not mirror.** Three job kinds: `discovery` (saved search windows over `listV2`), `hydrate` (`product/query` for selected products), `refresh` (re-hydrate tracked products; triggered by schedule + webhook hints). | §0.5: 6,000-row cap, no update feed. |
| **D7** | **Frequency / batch** | Discovery: manual by default, optional daily; ≤ **5 pages × 100** per run on free. Refresh tracked: **every 12 h** + webhook hints (coalesced 10 min). Item batch **25**; **1 running job per connection**, ≤ 2 per workspace, ≤ N per worker. Lease 90 s, heartbeat 15 s, max job attempts 5, item attempts 3, backoff `5s·2ⁿ ±20 %` capped at 15 min. | Keeps a free user's sync under ~10–20 % of 50k points/day (table §8.5). |
| **D8** | **Free/demo vs BYOK** | **Free/no-connection:** demo catalog, scoring, template copy (no network cost). **Requires BYOK:** any CJ call; any LLM call. Platform never spends its own credential on behalf of a workspace. | Matches your rule. Anonymous and un-connected users can't spend anything that costs us or anyone else money. |
| **D9** | **Who may do what** | **viewer:** read status/catalog/usage. **member:** run manual sync, search, import/untrack products, retry failed items. **admin/owner:** connect, rotate, disconnect, edit schedules and caps, view audit. **platform staff** (separate `platform_admins` table): raise caps above plan, in a logged function. | Least privilege; secrets are admin-only. |

---

## 2. Architecture

```
 BROWSER (member/admin)                         NEXT.JS (Vercel / any host)                  SUPABASE (Postgres)
 ──────────────────────                         ───────────────────────────                  ───────────────────
 Settings → Integrations ──POST connect──────▶  /api/integrations/cj/connect                  vault.secrets (ciphertext)
   (types API key once)                          • authz: admin+ (route + SQL auth.uid()) • zod • rate limit  connection_secrets (ids only; no client grants)
                                                 • USER-JWT RPC (no service key) connection_store_secret (WRITE-ONLY) ─▶ connections (safe metadata; RLS: members read)
                                                 • RPC enqueue_sync_job('validate')  ───────▶ sync_jobs  (queue)
                                                 ◀── {connectionId, status:'verifying'}
 Realtime subscription (RLS-filtered) ◀────────────────────────────────────────────────────  connections / sync_jobs / budget_usage updates
                                                                                              pg_cron (SQL only): schedule_due_syncs, reap_expired_leases,
 CJ ── POST /api/webhooks/cj/{connectionId} ──▶  verify HMAC(sign) w/ openId ─▶ webhook_inbox      expire_reservations, purge_*, token_expiry_watch
   (public HTTPS, 200 < 3 s, no retries)         (reads secret via worker? NO → see below)
                                                                                                        ▲   claim / heartbeat / complete
                                           STATIC-IP WORKER (Docker on VPS)   ◀── DB role `cj_worker` ──┘   (direct Postgres connection)
                                           ───────────────────────────────
                                           • claim_sync_job()  SKIP LOCKED + lease
                                           • connection_read_secret()  ← ONLY place plaintext exists (in memory, per job)
                                           • CJ client: token cache/refresh, QPS limiter, 10 rps/IP limiter, pointsInfo tracking
                                           • budget: reserve → call → settle (SQL functions)
                                           • upsert_catalog_batch() (idempotent) • writes integration_events
                                           • heartbeats → worker_nodes   • graceful shutdown releases leases
                                                       │ HTTPS (fixed host: developers.cjdropshipping.com)
                                                       ▼
                                                    CJ API 2.0
```

**Webhook verification without giving the web tier a decrypt path.** The HMAC key is the account's `openId` (a secret). Options: (1) web tier reads it — **rejected** (breaks "web tier cannot decrypt"); (2) **the receiver only stores the raw body + `sign` header + connection id in `webhook_inbox` and returns 200; the worker verifies the HMAC** (it can read `openId`) and discards forged rows. Chosen: (2). Cost: unauthenticated rows can be inserted by anyone who guesses a connection UUID → mitigated by per-IP and per-connection rate limits, 64 KB body cap, a 24 h purge, and `webhook_inbox` having no client grants.

**Local development.** `npm run worker` runs the same worker on your laptop against the local Supabase; CJ base URL is read **only** from the worker's env and must be `https://developers.cjdropshipping.com` in any non-test build (§11, SSRF).

**Egress capacity model (D2/§0.2B).** A `worker_nodes` row has `capacity_accounts = 3`. A connection is **assigned** to one node (`connections.worker_node_id`) at validation time and never moves unless the user re-whitelists or we migrate it (24 h quiet period). If every node is full the connection enters **`waiting_capacity`** (honest UI copy; closed-beta cap = 3 × nodes). A user at CJ level ≥ 2 can enable **IP Whitelist** for the node's IP, marking the connection `ip_whitelisted = true`, which stops it from counting toward capacity (verified by a successful call after they confirm).

---

## 3. Data model (design sketch — final DDL is written in Session 1)

Conventions: every tenant table has `workspace_id uuid not null references workspaces(id) on delete cascade`. **Composite foreign keys** `(connection_id, workspace_id) → connections(id, workspace_id)` (via `unique (id, workspace_id)`) make it *structurally impossible* for a row in workspace A to point at workspace B's connection/job/product. `created_at/updated_at timestamptz not null default now()`; `updated_at` maintained by trigger. All sensitive tables: `alter table … enable row level security` **and** `revoke all … from anon, authenticated` followed by only the grants shown.

### 3.1 `connections` — safe metadata the client may read

| Column | Type / default / constraint | Client-safe | Notes |
|---|---|---|---|
| `id` | `uuid pk default gen_random_uuid()` | ✔ | `unique (id, workspace_id)` |
| `workspace_id` | `uuid not null fk` | ✔ | |
| `provider` | `text not null check in ('cj','anthropic')` | ✔ | Phase 3 uses `cj`; `anthropic` reuses the same machinery in Session 6 |
| `label` | `text not null check (char_length between 1 and 60)` | ✔ | User's nickname |
| `status` | `text not null default 'pending' check in ('pending','verifying','active','invalid_credentials','token_expired','rate_limited','suspended','waiting_capacity','error','disconnected')` | ✔ | State machine in §5.3 |
| `status_code` | `text` | ✔ | Our stable code (`cj_1600014`, `egress_full`…) used for localised copy |
| `status_message` | `text check (char_length ≤ 300)` | ✔ | **Sanitised** (IPs, tokens, keys redacted by `redact()`) |
| `key_hint` | `text` | ✔ | `••••a1f9` — **last 4 only**, computed server-side at save time. Never the prefix (it contains the CJ account number). |
| ~~`account_fingerprint`~~ | **moved to `connection_private` (A2)** | ✘ | `hmac_sha256(openId, server_pepper)` hex; unique while connected → one CJ account can't be attached to two workspaces to multiply quota. Pepper lives in worker env only. |
| `cj_level` | `smallint check in (1,2,3,4,5)` default 1 | ✔ | **User-declared** (CJ API doesn't expose it) → drives `qps_limit` and webhook cap |
| `qps_limit` | `smallint not null default 1` | ✔ | 1/2/4/6 from level |
| `max_daily_points_pct` | `smallint not null default 60 check (10..80)` | ✔ | Governor: our syncs may use ≤ this % of CJ's `total` per UTC day |
| `points_total / points_remaining / points_used_today` | `int` | ✔ | Mirrored from the last `pointsInfo` |
| `points_seen_at` | `timestamptz` | ✔ | When mirrored |
| `access_expires_at / refresh_expires_at` | `timestamptz` | ✔ | From CJ responses; **non-secret** |
| `connected_by` | `uuid references auth.users` | ✔ (admins) | Informational ownership; the **workspace** owns the connection |
| `connected_at / last_validated_at / last_success_at / last_error_at` | `timestamptz` | ✔ | |
| ~~`worker_node_id`~~ | **moved to `connection_private` (A2)** | ✘ | Node assignment (capacity counted atomically) |
| `ip_whitelisted` | `boolean not null default false` | ✔ | |
| `webhook_state` | `text default 'off' check in ('off','pending','on','closed')` | ✔ | |
| ~~`version`~~ | **moved to `connection_private` (A2)** | ✘ | Optimistic concurrency for rotate/disconnect |
| `disconnected_at` | `timestamptz` | ✔ | |

**Grants:** `authenticated`: **`select` only** (RLS `is_member(workspace_id)`); after A2 the table has **no secret-ish columns**, so it can safely be in the Realtime publication. **No insert/update/delete** for any client role. Mutations happen only inside `SECURITY DEFINER` functions.

### 3.1b `connection_private` — never client-readable (A2/A3)

`connection_id pk` (composite FK to `connections`), `workspace_id`, `account_fingerprint text` (+ unique-while-connected partial index), `worker_node_id uuid references worker_nodes`, `webhook_path_token text not null default encode(gen_random_bytes(18),'hex')` (a second secret in the webhook URL), `version int not null default 1`. **No grants to any client role**; read/written only by definers and `cj_worker`.

### 3.2 `connection_secrets` — references only; **zero client access**

| Column | Type | Notes |
|---|---|---|
| `connection_id, workspace_id` | composite FK, `on delete cascade` | |
| `kind` | `text check in ('api_key','tokens','webhook_key')` | `tokens` = JSON `{accessToken, refreshToken}`; `webhook_key` = `openId` |
| `vault_secret_id` | `uuid not null` | Points at `vault.secrets.id`. **Never leaves the DB.** |
| `version` | `int not null default 1` | Rotation counter |
| `created_at, rotated_at` | `timestamptz` | |
| PK | `(connection_id, kind)` | |

**Grants:** none to `anon`/`authenticated`/`service_role`. A `AFTER DELETE` trigger deletes the matching `vault.secrets` row so cascades (workspace/connection delete) can never orphan ciphertext. A nightly reconciler reports vault rows with no owner.

### 3.3 `worker_nodes`

`id uuid pk`, `label text unique`, `egress_ip_label text` (display only), `capacity_accounts smallint default 3`, `last_seen_at`, `version text`, `status text check in ('online','draining','offline')`. Readable by authenticated (so the UI can show "Sync engine online"), written only by `cj_worker`.

### 3.4 `integration_events` — operational log (append-only)

`id bigserial pk`, `workspace_id`, `connection_id null`, `job_id null`, `actor uuid null` (null = system), `kind text` (`connect_requested, validated, validation_failed, token_refreshed, rotate, disconnect, reconnect, sync_started, sync_succeeded, sync_failed, sync_cancelled, rate_limited, budget_blocked, webhook_received, webhook_rejected, suspended_detected…`), `severity text check in ('info','warn','error')`, `visibility text default 'workspace' check in ('workspace','admin')`, `message text` (**redacted**), `meta jsonb` (**allow-listed keys only**, size-capped, checked by a trigger), `request_id text` (CJ `requestId`), `created_at`. **Immutable:** `BEFORE UPDATE OR DELETE` trigger raises, except the retention function. RLS: select — `visibility='workspace'` → member+; `'admin'` → admin+. Inserts: `cj_worker` and the definer functions only.

> **Phase 2 gap fixed here:** `audit_log` currently lets any *member* insert rows with arbitrary `action/meta` (`audit_insert` policy). In Phase 3 that policy is dropped; audit writes go through `audit_write()` (definer) called by server code, so audit rows can't be forged from the browser.

### 3.5 `sync_definitions` (saved syncs)

`id`, `workspace_id`, `connection_id` (composite FK), `name text (1–80)`, `kind text check in ('discovery','refresh_tracked')`, `params jsonb not null` (**validated by `validate_sync_params()`**: `keyWord ≤ 80`, `categoryId`, `countryCode in (US,GB,DE,CN,…)`, `minPrice/maxPrice` numeric, `orderBy 0–4`, `maxPages 1–20`, `pageSize 20|50|100`), `interval_minutes int null check (null or between 60 and 10080)`, `enabled bool default true`, `next_run_at timestamptz`, `last_run_at`, `consecutive_failures int default 0`, `disabled_reason text`, `max_points_per_run int not null default 500 check (> 0)`, `created_by uuid`. **Circuit breaker:** 5 consecutive failures ⇒ `enabled=false`, `disabled_reason` set, an event raised. RLS: select member+; insert/update/delete **admin+ via RPC only**.

### 3.6 `sync_jobs` (the queue)

| Column | Type / default / constraint |
|---|---|
| `id` | `uuid pk` |
| `workspace_id`, `connection_id` | composite FK `(connection_id, workspace_id)` |
| `definition_id` | `uuid null` (composite FK to `sync_definitions`) |
| `kind` | `text check in ('validate','discovery','hydrate','refresh','webhook_refresh','disconnect_cleanup','token_refresh')` |
| `trigger` | `text check in ('manual','schedule','webhook','retry','system')` |
| `status` | `text not null default 'queued' check in ('queued','running','succeeded','failed','partially_failed','cancelled')` |
| `priority` | `smallint default 50` (validate = 10, manual = 40, schedule = 60, webhook = 70) |
| `params` | `jsonb not null` (re-validated at claim time) |
| `cursor` | `jsonb` — resume point (`{page, lastPid, stage}`), written at every checkpoint |
| `items_total/items_done/items_failed/pages_done` | `int default 0` |
| `points_reserved/points_used` | `int default 0` |
| `attempts / max_attempts` | `int default 0 / 5` |
| `run_after` | `timestamptz default now()` — backoff & points-wait scheduling |
| `locked_by text, locked_at, lease_expires_at, heartbeat_at` | worker lease |
| `cancel_requested` | `boolean default false` (cooperative cancel) |
| `error_code, error_message(≤300, redacted)` | |
| `idempotency_key` | `text` — `unique (workspace_id, idempotency_key) where idempotency_key is not null` |
| `requested_by` | `uuid null` |
| `started_at, finished_at, created_at` | |
| **Indexes** | `(status, run_after, priority) where status='queued'` · `(workspace_id, created_at desc)` · `(connection_id, status)` · **`unique (connection_id) where status = 'running'`** (hard guarantee of one running job per connection) · `unique (definition_id) where status in ('queued','running')` (no duplicate scheduled runs) |

### 3.7 `sync_job_items` (per-item status, resumable, dead-letter)

`id bigserial`, `job_id` (FK cascade), `workspace_id`, `cj_pid text`, `step text check in ('list','detail')`, `status text check in ('pending','running','succeeded','failed','skipped','dead')`, `attempts smallint default 0`, `next_attempt_at`, `last_error_code`, `last_error (≤300, redacted)`, `points_used int default 0`, `updated_at`. `unique (job_id, cj_pid, step)`. **Dead-letter** = `status='dead'` (3 failed attempts). UI "Failed items" = `status in ('failed','dead')`; "Retry failed" sets them to `pending`, resets attempts, and re-queues the job (itself budget-checked).

### 3.8 Catalog (per workspace) — see §7 for field rationale

`catalog_products`, `catalog_variants`, `catalog_inventory`, `catalog_categories`, `import_selections` (§7.2).

### 3.9 `webhook_inbox`

`id bigserial`, `workspace_id`, `connection_id`, `received_at`, `sign text`, `body bytea (≤ 64 KB)`, `body_sha256 text`, `status text default 'pending' check in ('pending','verified','rejected','processed')`, `unique (connection_id, body_sha256)` (replay/duplicate suppression). No client grants. Purged after 24 h.

### 3.10 Budget (see §8) — `plan_limits, workspace_budget_caps, budget_usage, budget_reservations, budget_ledger, ai_model_rates, platform_admins`.

---

## 4. Security model in the database

### 4.1 Roles

| Role | Capabilities |
|---|---|
| `anon` | Nothing in these tables |
| `authenticated` (browser) | `select` on `connections_public`, `sync_definitions`, `sync_jobs`, `sync_job_items`, `catalog_*`, `import_selections`, `integration_events` (per policy), `budget_usage`, `budget_ledger`, `plan_limits`, `worker_nodes` — **all RLS-scoped to workspace membership**. **No** insert/update/delete on any Phase 3 table. May `execute` only: `is_member`, `shares_workspace`, `create_workspace`, `accept_invite` (Phase 2) |
| `service_role` | **Unused by Phase 3 code (A1).** The Next.js tier holds only the publishable key and acts **as the signed-in user**. |
| `authenticated` also gets `EXECUTE` (each function re-checks `is_member(ws, <role>)` from `auth.uid()`; the actor is never a parameter) | write-only/enqueue definers: `connection_create`, `connection_store_secret`, `connection_rotate_secret`, `connection_request_disconnect`, `enqueue_sync_job`, `cancel_sync_job`, `request_retry_failed`, `sync_definition_save`, `budget_set_cap` (lower-only), `audit_write`. **Never** `connection_read_secret`. |
| `anon` gets `EXECUTE` on exactly one function | `inbox_insert_webhook(connection_id, path_token, sign, body)` — validates the token, enforces size and rate limits, inserts, returns nothing. |
| **`cj_worker`** (group role; **one `LOGIN` role per worker node, e.g. `cj_worker_node1`, in the group**; password set out-of-band; direct connection; DB port reachable only from the node's static IP). **`connection_read_secret` is node-bound (A3):** it returns a secret only if `connection_private.worker_node_id` maps to `current_user`. | `connection_read_secret`, `claim_sync_job`, `heartbeat_job`, `complete_job`, `fail_job`, `release_job`, `reap…`, `upsert_catalog_batch`, `reserve_budget`, `settle_budget`, `release_reservation`, `record_points_info`, `connection_set_status`, `connection_store_tokens`, `webhook_inbox_claim`, `emit_event`. Cannot read `auth.users`, cannot select arbitrary tables. |
| `platform_admin` (row in `platform_admins`, checked inside functions via `auth.uid()`; **not** a JWT claim) | `budget_override`, support reads via audited functions |

### 4.2 RLS policy matrix

| Table | viewer | member | admin | owner | service_role | cj_worker |
|---|---|---|---|---|---|---|
| `connections_public` (view) | R | R | R | R | via RPC | via function |
| `connection_secrets` | — | — | — | — | — | via definers only |
| `integration_events` | R (`workspace`) | R (`workspace`) | R (all) | R (all) | W via `audit_write`/definers | W via `emit_event` |
| `sync_definitions` | R | R | R | R | W via `sync_definition_save` (admin check inside) | R |
| `sync_jobs` | R | R | R | R | W via `enqueue_sync_job`/`cancel…` (member check inside) | claim/update via definers |
| `sync_job_items` | R | R | R | R | `request_retry_failed` | W via definers |
| `catalog_*` | R | R | R | R | — | W via `upsert_catalog_batch` |
| `import_selections` | R | R (own+all) | R | R | W via RPC (member check inside) | R/W |
| `budget_usage`, `budget_ledger` | R | R | R | R | W via `budget_set_cap` | W via reserve/settle |
| `webhook_inbox` | — | — | — | — | insert via `inbox_insert_webhook` | claim/update |

*R = RLS `select` using `is_member(workspace_id, <role>)`.* Every `SECURITY DEFINER` function: `set search_path = public, pg_temp`; derives `workspace_id` **from the connection/job row, never from caller input**; revokes `execute` from `public`, grants only to named roles; and **re-checks the caller's role from `auth.uid()`** (`is_member(ws,'admin')`) when called with a user context, in addition to the Next.js route check ("authorise twice").

### 4.3 Cross-workspace isolation — five independent layers

1. **RLS** on every table (`is_member(workspace_id)`).
2. **Composite FKs** so cross-workspace references cannot exist.
3. **Definers derive tenant from rows**, not parameters.
4. **No client write grants** on sensitive tables (so there is no RLS-bypass-by-`with check` mistake to make).
5. **pgTAP negative tests** per table (§11) run in CI; a *mutation test* (disable RLS on one table) must make them fail.

### 4.4 Preventing direct inserts into sensitive tables

`revoke insert, update, delete … from authenticated, anon` (and `service_role` on `connection_secrets`); RLS policies for INSERT/UPDATE/DELETE simply **don't exist** on these tables; `auto_expose_new_tables = false`; a CI check (`select … from information_schema.role_table_grants`) fails the build if any Phase 3 table grants write privileges to `authenticated`.

### 4.5 Key functions (signatures and behaviour)

| Function | Behaviour |
|---|---|
| `connection_create(ws, provider, label, actor, level)` → `uuid` | Inserts `pending` connection; enforces `unique (workspace_id, provider) where status <> 'disconnected'`; checks `is_member(ws,'admin')` for `actor`; writes `connect_requested` event. |
| `connection_store_secret(conn, kind, secret text)` → `void` | **Write-only.** `vault.create_secret(secret, name := conn||':'||kind||':v'||n)` → upsert pointer in `connection_secrets`; computes `key_hint` for `api_key`; **returns nothing**. Rejects secrets > 2 KB. |
| `connection_read_secret(conn, kind)` → `text` | `SECURITY DEFINER`, **`GRANT EXECUTE` only to `cj_worker`**; reads `vault.decrypted_secrets`; emits an `admin`-visibility `secret_read` event **once per job** (the worker caches in memory), not per call. |
| `connection_rotate_secret(conn, expected_version, new_secret)` | Optimistic-lock on `version`; creates the *new* Vault secret first, swaps the pointer, deletes the old Vault row in the same transaction; resets status to `verifying` and enqueues `validate`. |
| `connection_request_disconnect(conn, revoke_at_cj bool, actor)` | Sets `disconnecting`→ enqueues `disconnect_cleanup` (cancels queued jobs, unsubscribes webhooks, optional CJ logout), after which the worker calls `connection_purge(conn)` (deletes Vault rows via trigger, nulls tokens/expiries, `status='disconnected'`, keeps catalog + history). |
| `enqueue_sync_job(conn, kind, params, trigger, idem_key, actor)` | Validates `params` (`validate_sync_params`), checks role (`member`+), checks connection `active`, **performs a cheap budget pre-check** (not a reservation), inserts with idempotency (`ON CONFLICT … DO NOTHING RETURNING`), returns existing id on replay. |
| `claim_sync_job(worker text, lease_s int, node uuid)` | One statement: picks the best `queued` job whose `run_after <= now()`, whose connection is `active`/non-suspended and **assigned to this node**, with no running job on the same connection, ≤ 2 running per workspace; `FOR UPDATE SKIP LOCKED`; sets `running`, `locked_by`, `lease_expires_at = now()+lease`, `attempts+1`. Returns the row (no secrets). |
| `heartbeat_job(id, worker, extend_s)` | Extends the lease only if `locked_by = worker`; returns `cancel_requested`. |
| `complete_job(id, worker, status, counts, cursor)` / `fail_job(id, worker, code, msg, retry_after)` | Fenced by `locked_by`; failure schedules `run_after` with exponential backoff until `max_attempts`, then `failed`. |
| `reap_expired_leases()` (pg_cron, 1/min) | `running` + expired lease ⇒ `queued` (attempts kept) or `failed` if exhausted; emits an event; fixes the **crashed-worker** case. |
| `schedule_due_syncs()` (pg_cron, 1/min) | Inserts one `queued` job per due, enabled definition (partial unique index prevents duplicates), advances `next_run_at`, **skips** (and logs `budget_blocked`) if the budget pre-check fails. |
| `upsert_catalog_batch(job, items jsonb)` | Fenced by lease; validates each item (types, lengths, URL allow-list `https://*.cjdropshipping.com` / CJ CDN hosts); upserts by `(workspace_id, cj_pid)`; **skips rows whose `raw_hash` is unchanged**; returns counts. Idempotent ⇒ job restart never duplicates. |
| `reserve_budget / settle_budget / release_reservation` | §8 |

---

## 5. Secure BYOK connection flow

### 5.1 Screens and copy (Settings → Integrations → CJ → Connect)

1. **Card** "CJ Dropshipping" with state chip. Empty state: *"Connect your own CJ account to pull live products. Arcatic never stores your CJ password — only the API key you create for us."*
2. **Connect modal** (admin/owner only; others see a read-only card with "Ask an admin to connect"):
   - **What this enables** (plain language): *search CJ products, read details, variants, stock and prices, and receive product-change notifications. It does **not** place orders, move money, or change your CJ account.* (**Accurate only if** the API key we receive can't do more — CJ doesn't document scopes; copy says *"We only call read endpoints; CJ API keys are not scope-limited, so treat this key like a password."*)
   - **Steps with deep link** to *My CJ → API* and screenshots: "Add API → Type: API Key → copy".
   - **Fields:** *Connection name*; *API key* (`type=password`, `autocomplete="off"`, `spellcheck=false`, paste-friendly, **no show/hide toggle that echoes after submit**); *Your CJ level* (1–5 select, helper "affects request speed and webhook limits; find it in My CJ").
   - **IP notice:** *"CJ limits how many accounts can use one IP address. We'll assign your connection to a sync server; if you're at level 2+, you can whitelist its IP in My CJ for unlimited headroom."*
   - **Submit → "Verifying…"** (spinner + `aria-live`). The raw key is sent **once**, over HTTPS, in a POST body (never a URL), and the input is cleared immediately on submit.
3. **Result states** (Motion crossfade + one subtle success check; no confetti): `verifying → active` ✔ | `invalid_credentials` ("CJ rejected this key. Check you copied the full key.") | `suspended` ("CJ has disabled API access for this account — usually because there were no CJ orders for 30 days. Reactivate in My CJ → API, then press *Re-check*.") | `waiting_capacity` ("Our sync servers are full for new connections. You're #N in line.") | `rate_limited` ("CJ is throttling this account. We'll resume at 14:05.") | `error` (generic + support id).

### 5.2 Validation (safe, minimal, no points)

Worker job `validate`: (1) `getAccessToken` (0 pts, QPS 1); (2) `GET product/getCategory` with the token (0 pts) to prove the token works end-to-end; (3) read `pointsInfo` if present; (4) store `tokens` + `webhook_key (openId)` in Vault; compute `account_fingerprint = HMAC(openId, pepper)`; (5) enforce the one-account-one-workspace uniqueness; (6) mark `active`, `connected_at`, expiries, `points_*`; (7) emit `validated`. **No credential is persisted before validation succeeds in the sense of *status* — but the pending secret must exist in Vault for the worker to read it.** To avoid a long-lived pending secret: pending connections expire after **15 min**; a reaper purges their Vault rows and marks `error: validation_timeout`.

### 5.3 State machine

```
pending ─▶ verifying ─▶ active ◀──────────────┐
              │            │  ├─▶ rate_limited ─(time)─▶ active
              │            │  ├─▶ token_expired ─(refresh ok)─▶ active ; (refresh fails)─▶ invalid_credentials
              │            │  ├─▶ suspended (1600014) ─(user reactivates + Re-check)─▶ verifying
              │            │  └─▶ error ─(retry)─▶ verifying
              ├─▶ invalid_credentials ─(rotate)─▶ verifying
              └─▶ waiting_capacity ─(node frees)─▶ verifying
active|any ─(disconnect)─▶ disconnecting ─▶ disconnected   (disconnected ─(connect again)─▶ pending, new connection row)
```

### 5.4 Rotate, replace, disconnect, revoke

- **Rotate/replace:** modal asks for the *new* key; confirmation text *"Replacing the key pauses syncing until the new key verifies. Running jobs will be cancelled."* The old Vault secret is deleted only **after** the new one validates (atomic swap in a definer, optimistic `version` check so two admins can't race). Same CJ account is allowed (same fingerprint); a *different* CJ account is allowed but requires typing the connection name to confirm (it changes whose products the catalog reflects → catalog rows are tagged `connection_id` and the old account's tracked items are paused).
- **Disconnect:** confirmation dialog with consequences list (*stops syncs, unsubscribes product alerts, deletes the stored key and tokens; keeps your imported products and history*), a **checkbox "Also sign this key out at CJ" (default off)** with the warning *"CJ shares one token per account for 24 h, so this also signs out any other tool using the same key."*, and a typed confirmation (`DISCONNECT`). Result: Vault rows deleted, tokens nulled, status `disconnected`.
- **"Revoke":** UI copy states plainly that *real* revocation = delete/regenerate the key in My CJ (we link there), because CJ documents no revoke endpoint.
- **Reconnect:** a new connection row (history preserved on the old one).
- **Removing an admin who connected it:** warning banner to owners *"Alex connected this key and left the team — rotate it"* (their browser once held the key). Ownership: **the workspace owns the connection**; `connected_by` is informational only.
- **Audit events** (all in `integration_events`, admin-visible): connect_requested, validated/validation_failed, rotate, disconnect, reconnect, sync_started/succeeded/failed/cancelled, token_refreshed, suspended_detected, budget_blocked.
- **Never returned to the client:** the API key (after submit), `accessToken`, `refreshToken`, `openId`, Vault ids, fingerprints.

---

## 6. CJ sync architecture

### 6.1 Job kinds

| Kind | What it does | Cost model |
|---|---|---|
| `validate` | §5.2 | 0 pts |
| `token_refresh` | `refreshAccessToken` when `refresh`/`access` expiry < 30 days or on `1600001`; falls back to `getAccessToken(apiKey)`; updates Vault | 0 pts |
| `discovery` | For each page ≤ `maxPages`: `listV2` (50 pts) → `upsert_catalog_batch` (summary rows) | `50 × pages` |
| `hydrate` | For each selected `pid` (batch 25): `product/query` (10 pts) → product + variants + inventory; then subscribe webhooks in chunks of 100 (10 pts per chunk) | `10 × products + 10 × ⌈n/100⌉` |
| `refresh` | Re-hydrate **tracked** products whose `detail_synced_at` is stale (default > 12 h) | `10 × stale products` |
| `webhook_refresh` | Coalesced hints (10-minute window, unique per pid) → re-hydrate those pids | `10 × pids` |
| `disconnect_cleanup` | Unsubscribe (≤100/call), `webhook/set CANCEL`, optional logout, then `connection_purge` | ≤ 20 pts |

### 6.2 Lifecycle (exact mechanics)

1. **Trigger:** UI → route → `enqueue_sync_job` (idempotency key = `sha256(connection|kind|canonical params|minute-bucket)` for manual clicks, so a double-click is one job); `pg_cron` → `schedule_due_syncs()`; webhook inbox → worker turns verified hints into `webhook_refresh`.
2. **Claim:** worker loop (poll every 2 s with jitter; idle backoff to 10 s; wake on Postgres `NOTIFY` as an optimisation, never required) calls `claim_sync_job()`.
3. **Lock/lease:** 90 s lease, extended by a 15 s heartbeat; every state transition is *fenced* by `locked_by`, so a zombie worker can't overwrite a newer claim.
4. **Run:** read secret once (memory only) → ensure token (refresh if needed) → loop: **reserve → rate-limit gate → call → settle → checkpoint `cursor`**; each CJ page/product is its own idempotent unit.
5. **Resume:** on crash the lease expires, `reap_expired_leases()` requeues; the next claim continues from `cursor` (`items` already `succeeded` are skipped).
6. **Complete:** `succeeded` (all ok) · `partially_failed` (some items `dead`) · `failed` (job-level error after attempts) · `cancelled` (cooperative: `heartbeat_job` returns `cancel_requested` and the worker stops at the next checkpoint).
7. **Retry policy:** job-level backoff `5s·2ⁿ ±20 %`, cap 15 min, ≤ 5 attempts. Item-level ≤ 3 attempts then `dead`. **Error classification** drives behaviour:

| CJ signal | Class | Action |
|---|---|---|
| `1600200` QPS | transient | wait `1/qps` s + jitter; halve concurrency; retry |
| **HTTP 429 + `pointsInfo`** | **quota** | compute `wait = ⌈(required − remaining) ÷ (total/1440)⌉` min; set `run_after`; status `rate_limited` with ETA; **do not burn attempts** |
| `1600201`, `16900500`, `1604000` | quota | same as above (until 00:00 UTC if remaining ≈ 0) |
| `1600001` | auth | refresh once; if still failing → `getAccessToken(apiKey)`; if still failing → `invalid_credentials`, **halt all jobs for the connection** |
| `1600003` | auth | refresh token dead → re-exchange with API key |
| `1600014` | **suspended** | stop all jobs, status `suspended`, user instructions, **no retries** |
| `1602001/1602002` | data | item → product marked `offline` (soft) — **success**, not failure |
| `1608002` | transient | retry later; **never** mark offline |
| `1600301`, `1600000`, `1600100`, network error, HTTP 5xx | transient | backoff retry |
| `1600300`, `16900202–205`, `16900403` | **our bug** | fail item, no retry, `error` event with request id (alert us) |
| `one ip limit 3 users` | **capacity** | status `waiting_capacity`; reassign to another node if any; alert operator |

8. **Concurrency:** 1 running job per connection (DB-enforced), ≤ 2 per workspace, worker-wide cap (default 4), and a **per-node 10 req/s token bucket** plus a **per-connection QPS bucket** (`qps_limit`, default 1). The token endpoint has its own 1 req/s bucket.
9. **Scheduling & freshness:** `refresh` default every 12 h (admin-adjustable 6–168 h); webhooks make stock near-real-time for tracked products; price reconcile rides the 12 h refresh (**price-only changes aren't pushed**).
10. **Monitoring:** `worker_nodes.last_seen_at` heartbeat → UI shows *"Sync engine online"* or a banner *"Sync engine unavailable — jobs will wait"*; operator dashboard queries: queue depth, oldest queued age, failures/h by code; alerts when oldest queued > 10 min or `waiting_capacity` > 0.

### 6.3 Runner options compared

| Option | CJ egress IP | Long resumable jobs | Secret exposure | Ops cost | Verdict |
|---|---|---|---|---|---|
| **Self-hosted worker + DB queue** | **Static, ours** | ✔ unlimited | Only the worker decrypts | One small VPS + Docker | **Chosen** |
| Supabase Edge + pg_cron | Shared Supabase IPs | ✘ 150/400 s, 2 s CPU | Edge env holds service key | Low | ✘ IP rule + limits; usable only as a thin trigger |
| Vercel cron / route handlers | Shared, rotating | ✘ (max duration) | Web tier decrypts | Low | ✘ |
| Inngest | Cloud IPs (or self-host) | ✔ | Steps run on our infra but orchestrator sees payloads | Low | ✘ SSPL/non-OSI licence; no static IP |
| QStash | Calls *our* endpoint (so IP is ours if the endpoint is the worker) | via HTTP chunks | OK | + a service | Possible later; adds a hop for no gain |
| Trigger.dev cloud | Shared dynamic IPs | ✔ | Secrets in their env | Low | ✘ for CJ; (self-hosted Trigger.dev is possible but heavy) |

---

## 7. Product catalog design

### 7.1 Identity & dedupe
`unique (workspace_id, cj_pid)`. `cj_pid` is CJ's product id (`pid` in `query`, `id` in `listV2`). Variant identity `unique (workspace_id, cj_vid)`. SKUs (`sku`, `variantSku`) are stored but **not** unique keys (CJ reuses them across detail shapes). A `connection_id` column records which CJ account produced the row; if the connection is replaced by a *different* account the old rows are `archived` (not deleted) and re-sync repopulates.

### 7.2 Tables & fields (only what we use)

**`catalog_products`**: `id uuid pk`, `workspace_id`, `connection_id`, `cj_pid text`, `sku text`, `spu text`, `title text` (≤ 300), `category_id text`, `category_path text`, `main_image text` (https URL, host allow-listed), `images jsonb` (≤ 12 URLs), `video_urls jsonb` (≤ 3), `sell_price_min/max numeric(10,2)`, `now_price numeric(10,2)`, `discount_rate numeric(5,2)`, `currency text default 'USD'`, `weight_g int`, `pack_weight_g int`, `supplier_name text`, `supplier_id text`, `listed_count int`, `delivery_cycle text` (as CJ gives it, e.g. `"3-5"`), `delivery_min/max smallint` (parsed), `cj_status text` (`status`/`saleStatus`, `'3'` = on sale), `availability text check in ('active','offline','unavailable','archived')`, `description text` (**sanitised plain text/limited HTML, ≤ 20 KB, stored only when `detail_level='full'`**), `detail_level text check in ('summary','full')`, `list_synced_at`, `detail_synced_at`, `stock_synced_at`, `last_webhook_at`, `raw_hash text`, `archived_at`, `search tsvector generated always as (to_tsvector('english', coalesce(title,'')||' '||coalesce(sku,''))) stored`, timestamps.
**Indexes:** `unique (workspace_id, cj_pid)`; GIN on `search`; GIN trigram on `title`; `(workspace_id, availability, detail_synced_at)`; `(workspace_id, category_id)`; `(workspace_id, sell_price_min)`; keyset pagination index `(workspace_id, updated_at desc, id)`.

**`catalog_variants`**: `id, workspace_id, product_id (composite FK), cj_vid, sku, name_en, key text (variantKey), image, sell_price numeric(10,2), suggested_price numeric(10,2), weight_g, length_mm, width_mm, height_mm, barcode text null, availability, synced_at`; `unique (workspace_id, cj_vid)`. (Spec values are kept in `key` text — we do not model options as a separate EAV table; AI copy and storefront export only need the label.)

**`catalog_inventory`**: `variant_id, workspace_id, country_code char(2), total_qty int, cj_qty int, factory_qty int, verified boolean, synced_at`; `unique (variant_id, country_code)`.

**`catalog_categories`**: `workspace_id, category_id, path text, level smallint` — refreshed weekly from the free `getCategory`.

**`import_selections`** (the "my products" relation): `workspace_id, catalog_product_id (composite FK), status text check in ('selected','hydrating','tracked','failed','removed')`, `selected_by`, `selected_at`, `webhook_subscribed boolean`, `last_error_code`, `note text (≤ 500)`; `unique (workspace_id, catalog_product_id)`. **Tracked** products are the only ones re-hydrated on a schedule and subscribed to webhooks (cap = min(plan cap, CJ-level webhook cap)).

**Deliberately not stored:** raw CJ JSON, supplier contact data, reviews, per-warehouse `stockId` detail, freight quotes (Phase 3c), anything unused by scoring, copy generation, or CSV export.

### 7.3 Freshness, soft delete, retention
- Freshness is explicit per layer (`list_/detail_/stock_synced_at`) and shown in the UI ("Price updated 3 h ago").
- `DELETE` webhook or `1602001/2` ⇒ `availability='offline'` (kept, greyed out, excluded from scoring); 30 days offline + not tracked ⇒ `archived`.
- **Browse cache:** summary rows that are not selected are purged after **14 days** (`purge_catalog_cache`).
- Pagination: **keyset** (`(updated_at, id)`) for the browser; offset only for search-ranked results ≤ 200.

### 7.4 Bridge to the rest of the product
- A mapper `catalogToProduct()` produces the existing `Product` type (demo + live share one shape). Market/ad/demand intel stays **synthetic and labelled** until Phase 4; hard filters now use **real** fields (stock, delivery, weight when hydrated, images). Unhydrated products show "needs details" and are excluded from scoring.
- `live_picks` (Phase 2 browser-pushed JSON) is **deprecated** — it let a client write arbitrary "cj-live" payloads. After cutover, live products are server-written only; a one-off migration deletes `live_picks`.
- AI copy reads `catalog_products + variants + inventory` through the mapper (no extra storage); storefront/CSV export reads the same rows.

---

## 8. Points budget manager

### 8.1 Two layers (D5)

| Layer | Protects | Unit | Source of truth |
|---|---|---|---|
| **A — Provider governor** | The **user's own** CJ points and Anthropic spend | CJ points (int); AI credits (int) | CJ `pointsInfo` (authoritative) + local reservations |
| **B — Workspace credits** | Platform fair-use, worker capacity, plan monetisation | `credits` (int) per action type | Our ledger |

In Phase 3 we build **A fully** and **B as a thin, working skeleton** (allowance + ledger + reservation + meter) so pricing can be switched on later without schema change.

### 8.2 Tables

- `plan_limits(plan, pool, period text ('day'|'month'), limit int, hard boolean)` — seeded; **assumption** values: free `cj_syncs/day`, `tracked_products`, `ai_credits/month`; pricing is your call (§Questions).
- `workspace_budget_caps(workspace_id, pool, period, cap int, set_by, reason, expires_at)` — **owners may only lower**; raising above plan is `budget_override` (platform staff, audited).
- `budget_usage(workspace_id, pool, period_key text, used int default 0, reserved int default 0, limit_snapshot int not null, updated_at)`, **PK `(workspace_id, pool, period_key)`** — `period_key` is the **UTC** date (`2026-11-19`) for `cj` (CJ resets at 00:00 UTC) and the UTC month for `ai`/credits.
- `budget_reservations(id, workspace_id, pool, period_key, amount, status check in ('held','settled','released','expired'), settled_amount, ref_type, ref_id, expires_at, created_at)`.
- `budget_ledger(id, workspace_id, pool, period_key, kind check in ('allowance','reserve','settle','refund','override','topup'), delta int, reservation_id, ref_type, ref_id, meta jsonb, created_at)` — **append-only** (update/delete trigger raises).
- `ai_model_rates(model text pk, w_in int, w_out int)` — integer weights (e.g. output = 5× input) so `ai_credits = ⌈(in·w_in + out·w_out)/1000⌉` with no floats.

### 8.3 The reserve / settle protocol (race-free)

```
reserve_budget(ws, pool, amount, ref) →
  one atomic statement:
    INSERT INTO budget_usage(..., limit_snapshot) VALUES (...)
    ON CONFLICT (ws,pool,period_key) DO UPDATE
       SET reserved = reserved + :amount
     WHERE budget_usage.used + budget_usage.reserved + :amount <= budget_usage.limit_snapshot
    RETURNING ...;
  0 rows ⇒ denied (raise 'budget_exceeded' with remaining & reset time); else insert reservation(held, expires +15 min) + ledger('reserve').
settle_budget(reservation, actual) →
  reserved -= amount; used += actual (actual ≤ amount enforced; overage is capped & logged);
  reservation settled; ledger('settle', actual) and ('refund', amount - actual).
release_reservation → reserved -= amount; ledger('refund').
expire_reservations() (pg_cron/5 min) → releases 'held' past expires_at (crash safety).
```
Because the check and the increment are **one statement under the row lock**, two workers (or one user spamming parallel requests) can never jointly exceed the limit. **Pre-check** for the UI/enqueue = a read of `limit − used − reserved`; **only the reservation is authoritative**.

**CJ pool specifics.** Before each call the worker reserves the endpoint's *table cost* (50/10/…); after the call it settles `actual = table cost` on a `code==200` response and **refunds** on network errors, 429s, 5xx, timeouts (CJ doesn't charge a rejected call). It then calls `record_points_info(connection, pointsInfo)` which updates the connection mirror and **re-baselines** the governor: effective limit for the day = `min(plan limit, total × max_daily_points_pct/100, remaining_at_start − safety_floor)` where `safety_floor = max(5,000, 20 % of total)` is always left for the user's other CJ tooling and orders. If real `usedToday` drifts from our ledger (user's other tools consumed points) the mirror wins and the worker defers.

**AI pool (BYOK Anthropic, Session 6).** Reserve `ceil(estimated_input·w_in + max_tokens·w_out)/1000`; settle with the response's real `usage`; refund the unused part; **a failed request with no usage is not charged**.

### 8.4 Limits, warnings, overrides, bypass resistance

- **Soft warning** at 80 % (banner + event), **hard block** at 100 % with *when it resets* and *what's using it*; a block never loses user input (job stays `queued` with `run_after` = reset time, or is rejected at enqueue with a clear error).
- **Owner self-caps:** owners can lower caps (e.g. "never use more than 30 % of my CJ points").
- **Raise/override:** only `platform_admins`, via `budget_override()`, with reason + expiry, writing ledger kind `override` and an audit event.
- **Bypass resistance:** (1) **only server-side definers touch budget tables** (clients have SELECT only); (2) params that determine cost (`maxPages`, `pageSize`, batch sizes) are **clamped in SQL**, not trusted from the client; (3) every CJ call goes through `reserve_budget` in the single worker code path (lint rule + test: no `fetch` to CJ outside `cjClient`); (4) idempotency keys stop replay-multiplication; (5) per-workspace rate limits on the enqueue routes; (6) reservations are tied to `sync_jobs` so a deleted/cancelled job releases its hold; (7) direct PostgREST calls hit RLS/no-grant walls.
- **Usage history & receipts:** each job stores `points_reserved/points_used`; the Usage page lists ledger rows with job links; CSV export of the ledger.

### 8.5 Points arithmetic for a typical free workspace **[from verified costs]**

| Activity | Points |
|---|---|
| Discovery: 5 pages × 100 results | **250** |
| Hydrate 100 products | **1,000** + 10 (webhook subscribe) |
| Refresh 100 tracked products every 12 h (2×/day) | **2,000/day** (4 % of 50k) |
| Refresh 1,000 tracked, 2×/day | 20,000/day (40 % of 50k) → **the default governor cap (60 %) is reached by ~1,500 tracked products** |
| User account with $500 3-month order volume | +50,000 points ⇒ headroom doubles |

---

## 9. UI/UX plan

### 9.1 Screens and states

| Screen | Contents | States |
|---|---|---|
| **Settings → Integrations** | Cards: CJ (live), Anthropic (Session 6), "More soon". **Sync engine status** pill | *none connected* (empty) · *loading skeleton* · *loaded* · *not admin* (read-only) |
| **CJ card** | Status chip + masked key `••••a1f9`, connected-at, last validated, last successful sync, last error (sanitised), CJ level, points meter (`remaining/total`, reset time), webhook state, whitelist helper | `active · verifying · invalid_credentials · token_expired · rate_limited(ETA) · suspended(reactivation steps) · waiting_capacity(position) · error(support id) · disconnected` |
| **Connect / Rotate modal** | §5.1 | idle → submitting → verifying → success / each failure |
| **Disconnect dialog** | Consequence list, optional "sign out at CJ" checkbox with warning, type `DISCONNECT` | |
| **Sync dashboard** (`/app/sync`) | Last sync, next sync (countdown), running job progress bar (pages/items), points used this run, failures count + "Review", **Sync now**, schedule editor (admin) | idle · running · queued-behind-X · paused (rate-limited until …) · blocked (budget) · engine-offline banner |
| **Sync history** | Table of jobs (kind, trigger, status, duration, items, points, who) with filters; row → **Job detail drawer**: timeline of events, per-item table (`failed/dead` first), **Retry failed**, copy support id | empty · loading · error |
| **Catalog browser** (`/app/catalog`) | Tabs **My products** (tracked/selected) · **Search CJ**; filter rail (category, price, country/warehouse, availability), sort, keyset pagination, freshness chips, multi-select → **Import** (shows points cost *before* confirming: "Import 12 products ≈ 130 points") | empty (connect CJ) · searching (skeleton rows + progress) · no results · partial (some failed) |
| **Product detail / import** | Existing detail page + CJ panel: data freshness per layer, variants & per-country stock table, tracked toggle, "Refresh now (10 pts)", webhook status | |
| **Usage dashboard** (`/app/usage`) | Per-pool meters (CJ points today; AI credits this month), forecast "at this pace you'll hit the cap at 16:40", ledger table, cap editor (owners lower-only) | normal · 80 % warning · exhausted (hard block + reset time) |

### 9.2 Component tree (proposed)

```
app/app/settings/integrations/page.tsx
  <IntegrationsHeader/> <EngineStatusPill/>
  <ConnectionCard provider="cj">
     <ConnectionStatusChip/> <MaskedKey/> <PointsMeter/> <HealthTimeline/>
     <ConnectCjDialog/> <RotateKeyDialog/> <DisconnectDialog/> <WhitelistHelper/>
app/app/sync/page.tsx
  <SyncSummary/> <RunningJobCard><ProgressBar/><PointsUsed/></…> <SyncNowButton/>
  <ScheduleEditor/> <JobsTable/> <JobDrawer><EventTimeline/><ItemsTable/><RetryFailedButton/></…>
app/app/catalog/page.tsx
  <CatalogTabs/> <FilterRail/> <ProductGrid/> <ImportBar/> <FreshnessChip/>
app/app/usage/page.tsx
  <PoolMeter/> <Forecast/> <LedgerTable/> <CapEditor/>
```

### 9.3 Motion (meaningful only)
Status chip crossfade (≤ 150 ms) · progress bar width with spring (no looping) · list rows `layout` animation when jobs update · toasts for completion · one check-draw on `active`. **Nothing loops.** All gated by `useReducedMotion()`.

### 9.4 Accessibility & mobile
Status changes announced via `aria-live="polite"`; progress uses `role="progressbar"` with `aria-valuenow`; dialogs trap focus and restore it; destructive actions need a typed confirm and are never a single mis-click; ≥ 24 px targets; tables collapse to cards < 640 px; no colour-only status (icon + text); secrets fields excluded from autofill/password-manager heuristics (`autocomplete="off"`, `data-1p-ignore`, `data-lpignore`).

---

## 10. API surface (web tier; **no route ever returns a secret**)

All routes: session required → `getSession()` → role check → zod → rate limit → definer RPC **using the user-scoped Supabase client (A1; no service key exists)**. Errors: `{error:{code,message,requestId}}`, never CJ raw bodies.

| Method & path | Role | Body (zod) | Response |
|---|---|---|---|
| `POST /api/integrations/cj/connect` | admin+ | `{label: 1–60, apiKey: 20–200, no whitespace, cjLevel: 1–5}` | `202 {connectionId, status:'verifying'}` |
| `POST /api/integrations/{id}/rotate` | admin+ | `{apiKey, expectedVersion, confirm:true}` | `202 {status:'verifying'}` |
| `POST /api/integrations/{id}/revalidate` | admin+ | `{}` (1/min) | `202` |
| `PATCH /api/integrations/{id}/settings` | admin+ | `{cjLevel?, maxDailyPointsPct?: 10–80, label?}` | `200 {connection}` (safe fields) |
| `POST /api/integrations/{id}/disconnect` | admin+ | `{confirm:"DISCONNECT", revokeAtProvider: boolean}` | `202 {status:'disconnecting'}` |
| `GET /api/integrations/{id}` *(optional; Realtime preferred)* | member+ | — | safe connection fields |
| `POST /api/sync/definitions` / `PATCH /{id}` / `DELETE /{id}` | admin+ | validated params + `intervalMinutes` + `maxPointsPerRun` | `200 {definition}` |
| `POST /api/sync/jobs` | member+ | `{connectionId, kind:'discovery'\|'refresh', definitionId? \| params}` | `202 {jobId, estimatedPoints}` |
| `POST /api/sync/jobs/{id}/cancel` | member+ | — | `202` |
| `POST /api/sync/jobs/{id}/retry-failed` | member+ | — | `202 {jobId}` |
| `POST /api/catalog/search` | member+ | `{connectionId, keyword?, categoryId?, countryCode?, minPrice?, maxPrice?, orderBy?, pages ≤ 3}` | `202 {jobId, estimatedPoints}` |
| `POST /api/catalog/import` | member+ | `{productIds: uuid[≤50]}` | `202 {jobId, estimatedPoints}` |
| `POST /api/catalog/untrack` | member+ | `{productIds[≤50]}` | `200` |
| `POST /api/webhooks/cj/{connectionId}` | **public** | raw body ≤ 64 KB, header `sign` | **always `200` fast**; inserts `webhook_inbox`; rate-limited per IP/connection |
| `GET /api/budget/summary` *(or direct select)* | viewer+ | — | meters |
| `PATCH /api/budget/caps` | owner | `{pool, cap}` (lower-only) | `200` |
| `POST /api/ai/enrich` *(changed)* | member+ | existing | **A4:** enqueues an `ai_generate` **worker job** that uses the workspace's own Anthropic connection (Session 8); until then template-only |
| `GET /api/health` *(changed)* | public | — | `{ok:true}` only (no global-key flags) |

Reads for lists/status use **Supabase client + RLS + Realtime** (rows contain no secrets), so most screens need no custom GET routes.

---

## 11. Security and testing plan

### 11.1 Threat model

| Threat | Mitigation |
|---|---|
| **Leaked CJ key** (user pastes into the wrong place, screenshot, support ticket) | Masked everywhere; copy warns "treat like a password"; rotate flow; events show only `••••last4` |
| **Stolen session** | Admin actions need a *fresh* session (re-auth if > 15 min old — Supabase `reauthenticate`) for connect/rotate/disconnect; all such actions emit admin-visible events + (Phase 5) email notice |
| **Malicious member escalating** | Role checks in route **and** definer; members can't read secrets, can't connect; owner-only cap changes |
| **Cross-workspace read/write** | §4.3 five layers + pgTAP negatives + mutation test |
| **SSRF** | The worker's CJ host is a **constant** (`developers.cjdropshipping.com`); env override only in test builds and rejected otherwise; no user-supplied URLs are fetched server-side; stored image URLs are only *rendered* by browsers (host allow-list on write); webhook `callbackUrls` are generated by us from `NEXT_PUBLIC_SITE_URL` |
| **Injection** | Parameterised SQL only; zod on every input; `validate_sync_params` in SQL; CJ strings treated as untrusted text (HTML-sanitised, never `dangerouslySetInnerHTML`; description rendered as text) |
| **Webhook forgery / replay / flood** | HMAC verified **in the worker** with `openId`; dedupe by `body_sha256`; hints only (we re-query CJ); size cap; per-IP + per-connection rate limits; no client grants |
| **Abuse / quota farming** | One CJ account ↔ one workspace (fingerprint); budget protocol; connect attempts 5/hour/workspace; worker caps; egress capacity limits |
| **Replay of enqueue** | Idempotency keys; `unique … where running` |
| **Insider/DB access** | Ciphertext only in tables/dumps; decrypt role isolated; read events logged |
| **Poisoned data from CJ** | Length/type validation in `upsert_catalog_batch`; allow-listed URL hosts; description sanitised |

### 11.2 Secret redaction
A single `redact()` (TS in web+worker, SQL twin for definers) removes: CJ keys (`\S+@api@\S+`), JWT-like strings, `sb_secret_…`, `sk-ant-…`, `Bearer …`, IPv4/IPv6 addresses, and any value whose *key name* matches `/key|token|secret|authorization|sign|openid/i`. Applied to **every** message before it is logged, stored in `integration_events`, or sent to Sentry; Sentry `beforeSend` also strips request bodies/headers/cookies. Error objects are never stringified whole. CI test feeds a canary key through every failure path and greps DB, logs, and the client bundle for it.

### 11.3 Automated tests (no real CJ credentials, no real quota)

| Layer | Tool | What |
|---|---|---|
| **DB / RLS / functions** | pgTAP (`npm run db:test`) | Per-table role matrix; no write grants for `authenticated`; **`connection_read_secret` not executable by `service_role`/`authenticated`**; secret created via `connection_store_secret` is absent from every table/view/dump text; `claim_sync_job` never double-claims under 2 concurrent sessions; lease expiry requeues; one-running-per-connection unique index; `reserve_budget` can't exceed the limit under concurrent calls; ledger/event immutability; composite-FK cross-workspace failure; `upsert_catalog_batch` idempotency; Vault rows deleted on cascade |
| **Unit** | Vitest (new dev dep) | CJ client (token cache, 24 h same-token behaviour, refresh-before-expiry, `1600001` → refresh → re-exchange, QPS bucket, 429/`pointsInfo` wait calculation, classification table), backoff math, redaction, zod schemas, job state machine |
| **Integration** | Vitest + a **mock CJ server** (local HTTP, implements getAccessToken/refresh/getCategory/listV2/query/webhook + injectable faults: 429, 1600200, 1600014, timeouts, `one ip limit 3 users`) + local Supabase | Connect→validate→active; sync with injected failures → `partially_failed`; kill the worker mid-job → resume without duplicates; rotate; disconnect cleanup; webhook inbox → verified → refresh |
| **E2E** | Playwright (new dev dep) with the mock CJ | Scenarios: connect (valid/invalid/suspended), sync progress UI, retry failed, disconnect confirm, **budget exhaustion blocks and shows reset time**, **two workspaces cannot see each other's connections/jobs/catalog**, viewer sees read-only card |
| **Security** | script | Canary-secret grep; bundle scan for `sb_secret`/canary; `information_schema` grant audit; mutation test (disable RLS ⇒ red) |
| **Manual** | checklist | §12 per session |

---

## 12. Implementation order (each step: scope → acceptance → rollback)

> Sessions map to the steps; the split is in `06`. Packages are added only where justified.

| # | Step | Files / migrations (high level) | Deps (why) | Acceptance | Manual browser test | Auto tests | Rollback |
|---|---|---|---|---|---|---|---|
| **1** | **Hardening & foundations migration** | `config.toml: auto_expose_new_tables=false`; `…_phase3_foundations.sql`: roles (`cj_worker`), `redact()`, `updated_at` trigger, drop `audit_insert` policy + `audit_write()`, revoke audit insert, `platform_admins` | — | `db:test` green; members can no longer insert `audit_log` | Sign in; approvals still persist | pgTAP additions | Down-migration restores policy |
| **2** | **Connection tables + secret functions** | `…_connections.sql`: `connections`, `connection_secrets`, `worker_nodes`, `integration_events`, `connections_public`, `connection_create/store/read/rotate/request_disconnect/purge`, triggers, grants | — | Secret round-trip works **only** as `cj_worker`; zero client grants; Vault row deleted on cascade | (SQL console) | pgTAP: role matrix, no-leak, cascade | Drop tables; vault rows purged by script |
| **3** | **Queue tables + claim functions** | `…_sync.sql`: `sync_definitions/jobs/job_items/webhook_inbox`, claim/heartbeat/complete/fail/reap, indexes | — | Concurrent-claim test passes | — | pgTAP: concurrency, lease expiry, fencing | Drop tables |
| **4** | **Worker skeleton + CJ client** | `worker/` (Node/TS, own `package.json`, Dockerfile): `cjClient` (typed wrappers + zod response schemas), token manager, QPS/10-rps buckets, redacting logger, claim loop, heartbeat, graceful shutdown | `zod` (already), `postgres` (direct DB driver), `pino` (structured logs + redaction), `vitest` | Worker validates a connection against the **mock CJ** | `npm run worker` + mock | Unit + integration | Stop worker |
| **5** | **Web: connect/rotate/disconnect routes + UI** | `src/app/api/integrations/**`, `src/lib/server/rpc.ts` (user-scoped Supabase client wrapper, `server-only`; **no service key**), Settings → Integrations UI | — | Admin connects against mock CJ; key never in network responses/DOM after submit | Connect, invalid key, rotate, disconnect | Vitest + Playwright | Feature flag off |
| **6** | **Sync engine** | worker job handlers (`discovery`, `hydrate`, `refresh`, `token_refresh`, `disconnect_cleanup`); `upsert_catalog_batch`; catalog tables migration | — | Resume-after-kill, idempotent upserts, partial failure → dead-letter | Sync now; kill worker; retry failed | Integration + pgTAP | Disable cron + drop jobs |
| **7** | **Catalog UI + import/track + webhooks** | `/app/catalog`, import selections, webhook receiver + worker verification | — | Import 10 products from the mock; webhook hint refreshes one | Import, untrack | E2E | Hide route |
| **8** | **Budget manager** | `…_budget.sql` + worker integration (reserve/settle) + Usage UI | — | Concurrent-reserve test; block + reset time shown | Exhaust cap | pgTAP + E2E | Pool checks disabled by flag (never *removed*: fail closed) |
| **9** | **Anthropic BYOK** (reuses secret layer) | `provider='anthropic'` connect UI; `/api/ai/enrich` enqueues an `ai_generate` **worker job** (A4) — the web tier never decrypts | `@anthropic-ai/sdk` (typed usage + streaming) | No `ANTHROPIC_API_KEY` env anywhere | Connect, generate | Unit + E2E | Template-only fallback stays |
| **10** | **Docs & deployment** | `docs/ops-worker.md`, runbook (static IP, Docker, worker role password, DR/PITR + Vault key note), `.env.example` rewrite (no provider keys) | — | A new VPS can run the worker from the doc | — | — | — |

**Deployment checklist (summary):** static-IP VPS · Docker image · worker DB role password in env only · `NEXT_PUBLIC_SITE_URL` for webhook callbacks · `auto_expose_new_tables=false` on the hosted project · PITR on · Vault root-key custody note · Sentry scrubbing verified · alerts on queue age/`waiting_capacity` · remove `CJ_API_KEY`/`ANTHROPIC_API_KEY` from every environment and `.env.example`.

---

## 13. Final deliverables

### 13.1 Table list / ERD (text)

```
workspaces ─┬─< workspace_members
            ├─< connections ──< connection_secrets ──▶ vault.secrets
            │        │  └──▶ worker_nodes
            │        ├─< sync_definitions ─┐
            │        ├─< sync_jobs ◀───────┘ ──< sync_job_items
            │        ├─< catalog_products ─┬─< catalog_variants ──< catalog_inventory
            │        │                     └─< import_selections
            │        └─< webhook_inbox
            ├─< integration_events        ├─< budget_usage / budget_reservations / budget_ledger
            ├─< workspace_budget_caps     └─< audit_log
plan_limits · ai_model_rates · platform_admins · catalog_categories
```
(Composite FKs `(x_id, workspace_id)` everywhere a child references a tenant parent.)

### 13.2 What changes in existing code (BYOK compliance)

| Existing | Problem under BYOK | Change |
|---|---|---|
| `src/lib/cj.ts` + `CJ_API_KEY` env | Global key; runs in the web tier | **Deleted**; replaced by `worker/` CJ client |
| `src/app/api/cj/search/route.ts` | Calls CJ from the web tier with a global key | Replaced by `POST /api/catalog/search` (enqueues a job) |
| `src/app/api/ai/enrich/route.ts` + `ANTHROPIC_API_KEY` | Global LLM key | Session 6: per-workspace Anthropic connection; until then template-only |
| `src/app/api/health/route.ts` | Reports global-key flags | `{ok:true}` |
| Settings "Connections" card + landing/Pipeline copy mentioning env keys | Misleading | Rewritten around Integrations |
| `live_picks` + `cloud-sync` push of live products | Client can forge "live" data | Deprecated; server-written catalog only |
| `audit_log` insert policy | Members can forge audit rows | Dropped (Step 1) |
| `src/lib/rate-limit.ts` (in-memory) | Not shared across instances | Replace with a DB-backed limiter for the connect/enqueue routes in Step 5 (Upstash optional later) |

### 13.3 Definition of Done (Phase 3)

- [ ] No third-party credential exists in any env file, repo, image, or client bundle; `.env.example` lists none.
- [ ] An admin can connect, validate, rotate, and disconnect CJ from the UI; **non-admins cannot**, verified at DB level.
- [ ] Secrets are only ever decryptable by `cj_worker`; pgTAP proves `authenticated`/`service_role` cannot; canary-key grep finds the key in no table, log, event, dump text, or JS bundle.
- [ ] Worker runs on a static IP, validates and syncs against the mock **and** (manually, once) a real CJ account; kill -9 mid-job resumes with no duplicates.
- [ ] Jobs show live progress; failures are reviewable per item; "Retry failed" works; dead-letter visible.
- [ ] Catalog search/import/track works; freshness and offline/archived states visible.
- [ ] Webhook receiver verifies via the worker; forged/duplicate bodies are rejected/ignored.
- [ ] Budget reserve/settle is race-free (tested); hard block shows reset time; owners can lower caps; no client path writes budget tables.
- [ ] All Phase 2 tests still green; new pgTAP + Vitest + Playwright suites green in CI; mutation test red when RLS disabled.
- [ ] Runbook for the worker, Vault key custody, and incident handling written.
- [ ] Clear user-facing copy for every connection/sync/budget state (§9).
