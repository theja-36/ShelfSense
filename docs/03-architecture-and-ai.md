# Arcatic Inventory — Architecture, Data Model & AI

> **BYOK update (Phase 3, 2026-11-19):** statements in this document about provider keys living in server environment variables (e.g. `ANTHROPIC_API_KEY`, `CJ_API_KEY`) are **superseded**. The platform holds no third-party credentials; each workspace connects its own and they are stored in Supabase Vault. See `05-phase3-byok-cj-plan.md`. Trigger.dev-cloud as the CJ job runner is also superseded (CJ's 3-accounts-per-IP rule requires a static-IP worker).

> Sections 9, 10 and 12. What exists in `web/` today is marked ✔; everything else is the production design for Phases 2–6.

---

## 9. Technical Architecture and Database Design

### 9.1 Stack recommendation (speed · quality · scale · low cost)

| Layer | Choice | License | Why this, not the alternative |
|---|---|---|---|
| Framework | **Next.js 16 (App Router) + React 19 + TypeScript** ✔ | MIT | One codebase for UI + API routes; Vercel-native; huge ecosystem |
| Styling / UI | **Tailwind 4 + shadcn/ui (Base UI primitives)** ✔ | MIT | You own the component code; accessible primitives |
| Motion | **Motion** ✔ | MIT | React-native API, layout animations, reduced-motion hooks |
| Charts | **Recharts** ✔ (+ custom SVG for rings/funnel) | MIT | Small, composable; enough for this app |
| Client state | **zustand** ✔ (persist) → TanStack Query for server state in Phase 2 | MIT | Minimal; no boilerplate |
| Validation | **zod** ✔ | MIT | One schema for API input, model output, forms |
| Database | **Postgres via Supabase** | Apache-2.0 | Auth + RLS + Storage + Realtime in one; pgvector later; portable (it's just Postgres) |
| ORM | **Drizzle** | Apache-2.0 | SQL-first, light, great TS inference. Alternative: supabase-js + generated types if you want zero ORM |
| Background jobs | **Trigger.dev** (cloud or self-host) | Apache-2.0 | Long-running tasks (no serverless timeout), retries, concurrency keys, realtime run progress. Alternative: BullMQ + Redis (MIT) if you self-host a worker |
| Scheduling | Trigger.dev schedules / Vercel Cron | — | Nightly CJ sync, daily trend refresh |
| LLM | **Anthropic API** (direct) via server routes ✔ | commercial | Structured, long-context, strong instruction following (§10) |
| Billing | **Stripe** (Checkout + Customer Portal + metered usage) | commercial | Standard; patterns from `nextjs/saas-starter` (MIT) |
| Email | **Resend + react-email** | MIT (react-email) | Transactional + digest |
| Rate limiting | **Upstash Redis `@upstash/ratelimit`** (in-memory limiter ✔ for dev) | MIT | Serverless-friendly |
| Observability | **Sentry** (errors) + **PostHog** (product analytics, flags) + **Langfuse** (LLM traces, optional) | MIT-core | Cheap, self-hostable |
| Hosting | **Vercel** (app) + **Supabase** (db) + **Trigger.dev** (jobs) | — | ~$0–$60/mo until real traffic. Alternative: one VPS with Docker if you want fixed cost |

**Why not microservices / Kubernetes / a vector DB now:** none of them reduces a single user-visible risk at < 1,000 users. Postgres + a job runner covers everything through v1.0.

### 9.2 System diagram

```
Browser (Next.js client)  ──▶  Next.js route handlers / server actions  ──▶  Supabase Postgres (RLS)
       ▲                              │                                         ▲
       │ Realtime (run progress)      ├─▶ Anthropic API (enrichment, hook)       │
       │                              ├─▶ Stripe (checkout, webhooks)            │
       │                              └─▶ Trigger.dev  ──▶  workers ─────────────┘
       │                                        │
       │                                        ├─ cj.sync        (CJ API 2.0: listV2 → product/query)
       │                                        ├─ intel.market   (AliExpress affiliate API, others)
       │                                        ├─ intel.ads      (licensed vendor / Meta web-UI-compliant source)
       │                                        ├─ intel.demand   (Trends vendor / Keyword Planner)
       │                                        ├─ score.run      (pure TS scoring engine ✔)
       │                                        ├─ ai.enrich.batch(Anthropic Batch API, 50% cost)
       │                                        └─ media.render   (server image/video jobs, Phase 4)
       └── Storage (Supabase): uploads, generated media (signed URLs)
```

**Key principle:** the **scoring engine is a pure TypeScript module** (`src/lib/scoring.ts` ✔) used identically in the browser (live re-ranking) and in workers (batch scoring). Weights are *inputs*, so re-scoring never re-fetches data.

### 9.3 Data flow of one pipeline run

1. User starts a run (`POST /api/runs {sources, scoring_profile_id}`) → row in `pipeline_runs` (status `queued`) → Trigger.dev task `run.pipeline`.
2. **Discovery:** for each source map to `listV2` params (e.g. *new arrivals* → `orderBy=3 (create time) desc`, *fast shipping* → `countryCode=US` + inventory filter, *highest discount* → filter `discountPriceRate` post-fetch). Upsert into global `products`; write a `product_snapshots` row (price, stock, delivery). Budget guard: ≤ N calls per run (each is 50 of 50,000 daily points).
3. **Hard filters:** run rules; write `workspace_products(stage='rejected', reject_reasons[])`.
4. **Detail fetch for survivors only:** `product/query` (10 pts) for weight/dimensions/variants; freight estimate for shipping cost.
5. **Intelligence jobs** fan out per survivor, each writes `observations` with `quality = measured|estimated`.
6. **Score:** compute all 7 scores + overall + confidence with the *workspace's* profile; store the JSON drivers.
7. **AI enrichment** only for shortlist + top-of-watchlist (cost control), via Batch API.
8. Realtime channel `run:{id}` streams phase progress to the Pipeline screen (replaces the timers in the demo ✔).

### 9.4 Database schema (PostgreSQL / Supabase)

> **Phase 2 status ✔** — implemented in `web/supabase/migrations/20261118000001_phase2_tenancy.sql` with pgTAP tests in `web/supabase/tests/rls.test.sql`. What shipped differs from the full design below in four deliberate ways:
> 1. **Tenant tables only.** `profiles, workspaces, workspace_members, workspace_invites, workspace_settings, workspace_products, enrichments, live_picks, audit_log`. The normalised catalog (`products`, `product_snapshots`, `observations`) arrives with the CJ sync in Phase 3; until then `product_id` is an opaque text key (`p001`, `cj-<pid>`).
> 2. **No direct INSERT on `workspaces`.** Workspaces and the owner membership are created by the `create_workspace()` RPC; joins go through `accept_invite()`. This removes the "insert yourself as owner" attack by construction.
> 3. **Admins cannot mint owners** (policy `role <> 'owner'`), and invite tokens are readable only by admins.
> 4. **Settings are one JSON document per workspace** (`workspace_settings.settings`, size-capped) instead of the separate `scoring_profiles` table; named profiles arrive in Phase 5.
>
> The full target schema follows for reference.

```sql
-- ── Tenancy ────────────────────────────────────────────────────────────────
create table workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  plan text not null default 'free' check (plan in ('free','starter','pro','studio')),
  stripe_customer_id text unique,
  store_domain text,
  target_region text not null default 'US' check (target_region in ('US','UK','EU')),
  created_at timestamptz not null default now()
);
create table workspace_members (
  workspace_id uuid references workspaces on delete cascade,
  user_id uuid references auth.users on delete cascade,
  role text not null check (role in ('owner','admin','member','viewer')),
  primary key (workspace_id, user_id)
);
create index on workspace_members (user_id);

-- helper used by every RLS policy (security definer so it can read members)
create function is_member(ws uuid, min_role text default 'viewer') returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from workspace_members m
    where m.workspace_id = ws and m.user_id = auth.uid()
      and array_position(array['viewer','member','admin','owner'], m.role)
        >= array_position(array['viewer','member','admin','owner'], min_role));
$$;

-- ── Global catalog (shared, read-only to tenants) ──────────────────────────
create table products (
  id uuid primary key default gen_random_uuid(),
  cj_pid text unique not null,
  sku text, title text not null, description text,
  category text, subcategory text,
  images text[] not null default '{}', video_count int default 0,
  supplier_name text, supplier_rating numeric(4,1),       -- nullable: not in listV2
  weight_kg numeric(6,3), dims_cm int[],                   -- from product/query
  warehouse text, hits_trademark_list boolean default false,
  first_seen_at timestamptz default now(), last_synced_at timestamptz
);
create index products_title_trgm on products using gin (title gin_trgm_ops);  -- create extension pg_trgm
create index on products (category, warehouse);

create table product_snapshots (          -- time series, partition by month at scale
  product_id uuid references products on delete cascade,
  taken_at timestamptz default now(),
  cost numeric(10,2), previous_price numeric(10,2), discount_pct numeric(5,2),
  inventory int, delivery_min int, delivery_max int, shipping_cost numeric(10,2),
  listed_count int,
  primary key (product_id, taken_at)
);

create type data_quality as enum ('measured','estimated','unavailable');
create table observations (               -- market / ads / demand / social, one row per metric group
  id bigserial primary key,
  product_id uuid references products on delete cascade,
  kind text not null check (kind in ('market','ads','demand','social','feedback')),
  channel text,                           -- amazon | aliexpress | tiktok_shop | temu | ebay | meta | google_trends ...
  payload jsonb not null,                 -- validated by zod per kind
  quality data_quality not null,
  source text not null,                   -- connector id + version
  observed_at timestamptz default now()
);
create index on observations (product_id, kind, observed_at desc);

-- ── Tenant data (RLS on every table) ───────────────────────────────────────
create table scoring_profiles (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces on delete cascade,
  name text not null, is_default boolean default false,
  weights jsonb not null, rules jsonb not null, profit jsonb not null,
  threshold int not null default 80, watchlist_floor int not null default 70,
  version int not null default 1, created_at timestamptz default now()
);
create table pipeline_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces on delete cascade,
  profile_id uuid references scoring_profiles,
  sources text[] not null, status text not null default 'queued',
  phase int default 0, counts jsonb default '{}',
  error text, started_at timestamptz, finished_at timestamptz,
  created_by uuid references auth.users
);
create table workspace_products (         -- per-tenant state of a global product
  workspace_id uuid references workspaces on delete cascade,
  product_id uuid references products on delete cascade,
  run_id uuid references pipeline_runs,
  stage text not null check (stage in ('rejected','scored','watchlist','shortlisted')),
  reject_reasons text[] default '{}',
  scores jsonb,                           -- {trend:{score,drivers[]}, ...}
  overall numeric(5,1), confidence numeric(3,2),
  profit jsonb,                           -- breakdown incl. break-even ROAS
  approved boolean default false, approved_by uuid, approved_at timestamptz,
  notes text,
  primary key (workspace_id, product_id)
);
create index on workspace_products (workspace_id, stage, overall desc);

create table enrichments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces on delete cascade,
  product_id uuid not null references products on delete cascade,
  persona jsonb, seo jsonb, hook jsonb,
  source text not null check (source in ('claude','template')),
  model text, prompt_version text not null,
  input_tokens int, output_tokens int, cost_usd numeric(8,5),
  created_at timestamptz default now()
);
create table media_assets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces on delete cascade,
  product_id uuid references products,
  kind text check (kind in ('upload','infographic','lifestyle','video','gif')),
  storage_path text not null, width int, height int, created_at timestamptz default now()
);
create table outcomes (                   -- the moat: predicted vs actual
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces on delete cascade,
  product_id uuid not null references products,
  predicted_overall numeric(5,1), predicted_profit_unit numeric(8,2),
  sold boolean, units int, revenue numeric(12,2), ad_spend numeric(12,2),
  reported_at timestamptz default now()
);
create table exports (id uuid primary key default gen_random_uuid(), workspace_id uuid not null references workspaces on delete cascade,
  format text, product_ids uuid[], created_by uuid, created_at timestamptz default now());

-- ── Billing / usage / audit ────────────────────────────────────────────────
create table usage_events (               -- metering source of truth
  id bigserial primary key,
  workspace_id uuid not null references workspaces on delete cascade,
  kind text not null check (kind in ('cj_call','scoring','ai_generation','media_render')),
  quantity int not null default 1, cost_usd numeric(8,5), at timestamptz default now()
);
create index on usage_events (workspace_id, kind, at);
create table subscriptions (workspace_id uuid primary key references workspaces on delete cascade,
  stripe_subscription_id text unique, status text, current_period_end timestamptz, price_id text);
create table connections (                -- per-workspace credentials, encrypted
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces on delete cascade,
  provider text not null, secret_ciphertext bytea not null, key_id text not null, last4 text,
  created_at timestamptz default now(), unique (workspace_id, provider));
create table audit_log (id bigserial primary key, workspace_id uuid, actor uuid, action text, target text, meta jsonb, at timestamptz default now());
```

**Row-level security (summary).**

```sql
alter table workspace_products enable row level security;
create policy wp_read   on workspace_products for select using (is_member(workspace_id));
create policy wp_write  on workspace_products for update using (is_member(workspace_id,'member')) with check (is_member(workspace_id,'member'));
-- same pair of policies on: scoring_profiles, pipeline_runs, enrichments, media_assets, outcomes, exports, usage_events (read only), audit_log (read admin+)
-- Global catalog: select for any authenticated user; insert/update ONLY by service role (workers)
alter table products enable row level security;
create policy products_read on products for select to authenticated using (true);
-- connections: no select policy at all — only a SECURITY DEFINER function returns last4; ciphertext is readable by workers only
```

**RLS pitfalls to test:** (1) policies on every table including join tables; (2) `with check` on updates so users can't move rows to another workspace; (3) storage bucket policies keyed on `workspace_id` path prefix; (4) a pgTAP test per table that a user in workspace A sees 0 rows of workspace B.

### 9.5 API design

| Route | Method | Auth | Notes |
|---|---|---|---|
| `/api/runs` | POST | member | Validates sources; checks quota; enqueues job; returns `run_id` ✱ |
| `/api/runs/:id` | GET | member | Status + counts (also Realtime) |
| `/api/products` | GET | member | Cursor pagination, filters (stage, category, q), sort by any score |
| `/api/products/:id/approve` | POST | member | Idempotent; writes audit |
| `/api/ai/enrich` ✔ | POST | member | Zod-validated; rate-limited; falls back to template ✔ |
| `/api/cj/search` ✔ | GET | member | Server-side key; rate-limited ✔ |
| `/api/exports/shopify` | POST | member | Streams CSV |
| `/api/outcomes` | POST | member | Feeds calibration |
| `/api/billing/checkout`, `/portal` | POST | owner | Stripe |
| `/api/webhooks/stripe` | POST | signature | Idempotent by `event.id`; verifies signature; updates `subscriptions`, `workspaces.plan` |
| `/api/health` ✔ | GET | public | Integration status |

**Conventions:** zod on every input; typed error envelope `{error:{code,message,hint}}`; idempotency keys for POSTs that create jobs; `Retry-After` on 429 ✔; no secrets ever returned to the client ✔.

### 9.6 Background jobs, webhooks, caching, rate limits

- **Jobs:** `cj.sync` (hourly/nightly delta by `timeStart`), `run.pipeline`, `intel.*`, `ai.enrich.batch`, `usage.rollup`, `outcome.reminder` (day 14/30 emails). Retries with exponential backoff; **concurrency key per workspace** so one tenant can't starve others; dead-letter view in Admin.
- **Caching:** product snapshots deduped by content hash; observations TTL by kind (market 24h, ads 12h, demand 7d); CDN for generated media; React Query stale-while-revalidate for lists.
- **CJ budget manager:** a single token bucket per CJ API key enforcing **rate by tier (1/2/4/6 req/s)** and a daily **points ledger** (50k free) — jobs wait rather than fail. Surfaced in Settings as "CJ points today: 12,400 / 50,000".
- **Rate limits (users):** 60 req/min API, 20 AI generations/min/workspace ✔ (dev limiter), plan-based monthly caps enforced from `usage_events`.
- **Error handling:** every connector returns `{ok, data, quality, error?}`; a failed connector lowers *confidence*, never crashes a run; partial runs complete with a banner "3 products missing ad data — retry".

### 9.7 Security, privacy, compliance, backups

- **AuthN/Z:** Supabase Auth (email OTP/magic link, Google); roles `owner/admin/member/viewer`; every mutation checked by RLS **and** server action.
- **Secrets:** env vars on the server only ✔. Customer-supplied CJ/Shopify keys encrypted with AES-256-GCM using a KMS-held key (envelope), stored in `connections`, decrypted only inside workers; show `last4` only.
- **Input safety:** zod everywhere; CSV export escapes quotes/newlines ✔ and prefixes `=,+,-,@` cells with `'` to prevent **CSV/formula injection** when opened in Excel (add before launch); product text from suppliers is untrusted → rendered as text, never HTML.
- **Prompt-injection defence:** supplier descriptions are *data*, wrapped in a delimited JSON field; model output is schema-validated; model output can never trigger an action (it only fills fields a human reviews) ✔.
- **Headers:** CSP (no inline scripts besides Next nonce), HSTS, `frame-ancestors 'none'`, `Referrer-Policy: strict-origin-when-cross-origin`.
- **Privacy/GDPR/CCPA:** you process account data and store credentials, not end-customer PII → controller for account data, processor for nothing sensitive. Provide: Privacy Policy, Terms, DPA template, data export + delete (hard-delete workspace job), sub-processor list (Supabase, Vercel, Anthropic, Stripe, PostHog, Resend). Anthropic: request zero-data-retention only if your tier needs it (some models require 30-day retention — check per model).
- **Scraping & ToS:** prefer official APIs and licensed vendors; do **not** build a scraper for Meta/TikTok/Amazon pages inside the product without legal review. Respect robots.txt; log source and quality per observation.
- **Content/IP:** never auto-use supplier images commercially without checking CJ's terms; trademark filter ✔ (extend with EUIPO/USPTO lookup in Phase 4); keep a visible "AI-generated" provenance chip ✔.
- **Backups/DR:** Supabase PITR (7 days on Pro), weekly logical dump to a separate bucket, quarterly restore drill; RPO 15 min, RTO 4 h.
- **Monitoring:** Sentry (errors, source maps), PostHog (funnel: landing → run → approve → export), uptime check on `/api/health` ✔, Trigger.dev run alerts, LLM spend dashboard (§10.7), Stripe webhook failure alert.
- **Deployment:** GitHub → Vercel preview per PR → migrations via `drizzle-kit` / Supabase CLI in CI → production on tag. Feature flags via PostHog. Zero-downtime migrations (expand → backfill → contract).

---

## 10. AI Architecture and Prompt Strategy

### 10.1 Where AI is used (and where it is not)

| Task | Engine | Why |
|---|---|---|
| Hard filters, profit, logistics, trend/competition math | **Deterministic code** ✔ | Auditable, free, reproducible |
| **Hook score** | Heuristic ✔ → **Claude refinement** (on shortlist) ✔ | Genuinely subjective ("grab attention in 3 seconds") |
| Persona, SEO pack, video script | **Claude** ✔ (template fallback ✔) | Language generation |
| Review/complaint mining (Satisfaction) | Claude classification over *collected review text* (Phase 4) | Turns text into complaint/refund ratios |
| Trademark/restricted screening | Rules ✔ + Claude second opinion (Phase 4) | Rules catch brands; model catches phrasing |
| Weights suggestion | Plain regression on outcomes (Phase 5) | Don't use an LLM for statistics |

**Rule:** the LLM never produces a *number the user relies on for money* except Hook (and Hook is a minority weight, shown with its rationale).

### 10.2 Model selection (prices from the Anthropic skill table, cached 2026-11-03 — confirm before budgeting)

| Model | ID | Input / Output per 1M tokens | Use here |
|---|---|---|---|
| Haiku 5.5 | `claude-haiku-5-5` | **$0.10 / $0.50** (prompts ≤ 100K) | Bulk classification, hook pre-screen, trademark second opinion, template-quality copy for free tier |
| **Sonnet 5.5** | `claude-sonnet-5-5` | **$2 / $10** (cache reads $0.10) | **Default for persona + SEO** ✔ (`ANTHROPIC_MODEL`) |
| Opus 5.5 | `claude-opus-5-5` | **$4 / $20** (cache reads $0.20) | Studio-tier "premium copy", complex reasoning, evaluation judge |

Batch API = **50% of standard cost**, asynchronous — use for nightly/queued enrichment.

**API facts that shaped the code ✔:** Sonnet 5.5 / Opus 5.5 **reject non-default `temperature`/`top_p`** (400) and **always think** — effort is the only dial → the route sends `output_config:{effort:"low"}` (structured extraction needs little reasoning); **forced `tool_choice` is rejected**, so structured output is done with a JSON-only system prompt + zod validation (or native structured outputs when you adopt the SDK).

### 10.3 Cost model **[assumption — measure in Phase 4]**

Per product: ~1.2K input tokens (system prompt + brief), ~2.5K visible output, ~1K thinking at low effort.

| Model | ≈ cost / product | 1,000 products/mo | With Batch (−50%) |
|---|---|---|---|
| Haiku 5.5 | $0.002 | **$2** | $1 |
| Sonnet 5.5 | $0.04 | **$40** | $20 |
| Opus 5.5 | $0.08 | $80 | $40 |

Even at Sonnet pricing, AI cost per scored product is cents. The larger cost risk is **data vendors** (ads/trends), not tokens.

### 10.4 Prompt design (versioned: `prompt_version` stored with every enrichment)

- **System prompt** ✔ (`SYSTEM_PROMPT` in `src/lib/enrich.ts`): role, hard rules (*use only supplied facts; no invented certifications/ratings/awards; no unverifiable superlatives; meta lengths; Markdown shape*), and the exact JSON shape. Stable across calls → eligible for **prompt caching** (cache only helps once the stable prefix exceeds the model's minimum cacheable size — 512–4,096 tokens depending on model — so batch many products per cache window or pad with a style guide).
- **User message:** a single JSON brief ✔ (`productBrief`): supplier features, trimmed description (≤ 600 chars), expected price, shipping window, dimensions, variants, top complaints, demand volume, and *other catalog titles* (for related/cross-sell).
- **Output contract:** JSON only → `extractJson` → **zod `ModelOutputSchema`** ✔ → `mergeModelOutput` overlays on the template pack so any missing field still has a safe value; fields the model must not control (`jsonLd`, canonical host) are re-derived server-side ✔.
- **Few-shot:** 2 gold examples per category kept in the repo (Phase 4) and injected as cached prefix.

### 10.5 Context / memory strategy

- **Per-product, stateless calls** — no chat memory needed; the brief is the whole context. Keeps cost flat and results reproducible.
- **Workspace brand profile** (Phase 5): tone, banned words, store niche, shipping policy text → injected as a cached prefix so copy stays on-brand across hundreds of products.
- **Outcomes → prompt:** top-3 winning products' titles/angles per niche are added to the brief ("what has worked for this store") — retrieval by SQL, no vector DB. Add `pgvector` only if you build "find similar products".

### 10.6 Streaming, fallbacks, limits

- **Streaming:** UI streams the SEO pack field-by-field when you move to the SDK's streaming API (Phase 4 polish); the MVP returns one JSON (≈ 5–20 s) with a spinner ✔.
- **Fallback ladder ✔ (first two):** Claude → (on error/timeout/invalid JSON) **template generator** with an explicit note in the toast and a "Template output" chip → (Phase 4) retry once on a second model; also enable Anthropic's server-side refusal `fallbacks` for Sonnet/Opus 5.5 (safety classifiers can return `stop_reason: "refusal"` — always check it).
- **Limits:** per-workspace monthly caps by plan; per-minute limiter ✔; `max_tokens` 4,000; 55 s timeout ✔; one in-flight generation per product.
- **Cost controls:** enrich only shortlist + top-5 watchlist; skip if inputs unchanged (hash of brief); Haiku for free tier; Batch for bulk; hard monthly budget alarm on `usage_events.cost_usd`.

### 10.7 Evaluation & safety

- **Golden set:** 50 products × (category, price band, hook/no-hook) with human-approved outputs. Automated checks per run: JSON validity, meta lengths, banned-claim regex (`clinically|doctor|#1|guarantee|cure`), no invented numbers (every number in output must exist in the brief), reading level, duplicate-text similarity across the workspace (prevents scaled-content spam).
- **Judge:** an Opus-class LLM-as-judge scores groundedness/tone 1–5 on a sample nightly; alert on drift; version-gate prompt changes behind the golden set (PR check).
- **Human-in-the-loop:** nothing publishes automatically; approvals are explicit ✔.
- **Safety:** prompt-injection hardening (supplier text is data), PII scrubbing (no user PII goes to the model — briefs contain only product data), compliance filters for health/medical claims and restricted categories, refusal handling, and log retention aligned with your Privacy Policy.

---

## 12. Build vs. Reuse Decision

| Area | Decision | Justification |
|---|---|---|
| **App foundation** | **Built on `create-next-app` + shadcn/ui ✔** (not a SaaS starter) | Your differentiator is the decision engine and UX. Starters (next-forge, ixartz, nextjs/saas-starter) bring opinionated auth/i18n/monorepo choices you'd fight. We borrow *patterns* from them instead (below) |
| **Auth + multi-tenancy + billing** | **Reuse patterns, don't fork:** Supabase Auth + RLS (above); Stripe webhooks/portal patterns from **`nextjs/saas-starter`** (MIT, teams + Stripe + Drizzle); roles/permissions ideas from **`ixartz/SaaS-Boilerplate`** (MIT) | Saves ~1 week of design thinking; avoids Clerk lock-in and monorepo overhead. *If you'd rather not design auth/billing at all*, fork **`vercel/next-forge`** (MIT) and port `web/src/lib` + `app/app` into it — a valid alternative, ~2–3 days of rework |
| **UI components** | **Reuse (copy-paste, you own):** shadcn/ui ✔, plus selected Magic UI / motion-primitives pieces | Premium feel without writing primitives |
| **Animation** | **Reuse:** Motion ✔ | — |
| **Scoring engine, rules, profit model** | **Build ✔** | Core IP |
| **CJ connector** | **Build ✔** (thin) | No maintained OSS client worth depending on; API is small |
| **Marketplace / ad / trend data** | **Buy/connect, don't scrape** (vendor or official API per source) | ToS, maintenance, and anti-bot costs dwarf licence fees |
| **Scraping (if ever)** | **Crawlee** (Apache-2.0) + Playwright, isolated worker, legal sign-off | Mature; only for sources whose ToS allow it |
| **Jobs** | **Reuse Trigger.dev** (Apache-2.0) | Long tasks + realtime progress out of the box |
| **LLM** | **Reuse Anthropic API directly**; add **Vercel AI SDK** (Apache-2.0) only if you need provider-agnostic streaming UI; **Langfuse** for traces if you need them | Fewer layers = fewer failure modes |
| **Media** | **Build templates ✔**; **reuse** satori (MPL-2.0) for server-rendered OG/infographics; AI providers behind an adapter | Templates are deterministic and free |
| **Billing** | **Reuse Stripe** | Don't build billing |
| **Admin panel** | **Build minimal** with the same design system; take layout inspiration from `satnaing/shadcn-admin` (MIT) | Admin needs are small and specific |
