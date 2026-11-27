# Arcatic Inventory — Open-Source Stack, Roadmap, Launch

> **BYOK update (Phase 3, 2026-11-19):** statements in this document about provider keys living in server environment variables (e.g. `ANTHROPIC_API_KEY`, `CJ_API_KEY`) are **superseded**. The platform holds no third-party credentials; each workspace connects its own and they are stored in Supabase Vault. See `05-phase3-byok-cj-plan.md`. Trigger.dev-cloud as the CJ job runner is also superseded (CJ's 3-accounts-per-IP rule requires a static-IP worker).

> Sections 11, 13, 14, 15, 16 + sources. Repository stars / licences / last-push dates were pulled from the **GitHub API on 2026-11-18** (`gh api repos/...`). "NOASSERTION" in GitHub's UI means the licence is non-standard or multi-part; I read the actual LICENSE text for those and report it below.

---

## 11. Recommended Open-Source Repositories and Libraries

Legend — **Use:** `direct` = add as dependency · `copy` = shadcn-style copy-paste into your repo · `fork` · `inspire` = ideas only, don't take code.

### 11.1 SaaS starters / boilerplates

| Repo | What it does | Licence · ★ · last push | Fit | Verdict & risks |
|---|---|---|---|---|
| **[nextjs/saas-starter](https://github.com/nextjs/saas-starter)** | Next.js + Postgres + Drizzle + Stripe + teams + shadcn/ui, official Vercel example | MIT · 16.3k · 2025-12-11 | Good Stripe/webhook/teams patterns | **inspire / lift snippets.** Last push ~11 months ago; custom JWT auth (we'd use Supabase) |
| **[ixartz/SaaS-Boilerplate](https://github.com/ixartz/SaaS-Boilerplate)** | Next.js + Tailwind + shadcn, auth, **multi-tenancy, roles & permissions**, i18n, Drizzle, logging, tests | MIT · 7.5k · 2026-11-01 | Strong on tenancy/roles; actively maintained | **inspire** for RBAC. Depends on Clerk (paid beyond free tier) |
| **[vercel/next-forge](https://github.com/vercel/next-forge)** | Turborepo monorepo: auth, payments, email, analytics, observability, docs, CMS | MIT · 7.8k · 2026-05-28 | Most production-complete | **fork only if** you want a monorepo; moving our code in ≈ 2–3 days. Heavier than needed solo |
| **[Blazity/next-enterprise](https://github.com/Blazity/next-enterprise)** | Enterprise-grade Next.js template: CI, testing, perf budgets | MIT · 7.5k · 2026-11-16 | CI/test setup ideas | **inspire** for GitHub Actions + Playwright + bundle budgets |
| **[satnaing/shadcn-admin](https://github.com/satnaing/shadcn-admin)** | Admin dashboard UI (Vite + shadcn) | MIT · 16.8k · 2026-09-10 | Admin panel layout reference | **inspire / copy** table + layout patterns |
| **[midday-ai/midday](https://github.com/midday-ai/midday)** | Polished SaaS (finance) — excellent UX reference | **AGPL-3.0** · 15.1k · 2026-06-13 | UX inspiration | **inspire only — do not copy code** (AGPL would force you to open-source your SaaS) |
| vercel/nextjs-subscription-payments | Stripe + Supabase template | MIT · 7.7k · **2025-01-23 (stale)** | — | Skip; superseded |

**Decision:** *don't fork a starter.* Use Supabase Auth + RLS (schema in `03`) and lift the Stripe webhook handling from `nextjs/saas-starter`. If you want auth + billing + email + analytics wired in **one afternoon** instead, fork `next-forge` — it is the best-maintained complete option.

### 11.2 UI components and copy-paste systems

| Repo | What | Licence · ★ · push | Use & notes |
|---|---|---|---|
| **[shadcn-ui/ui](https://github.com/shadcn-ui/ui)** ✔ | The component system we use (CLI + registry); new CLI generates **Base UI** primitives | MIT · **128.5k** · 2026-11-18 | **direct (copy)** — you own the code. Note: generated imports used an unfamiliar `cn` npm package; I replaced it with `clsx` + `tailwind-merge` (see `src/lib/utils.ts`). Re-check after future `shadcn add` runs |
| **[magicuidesign/magicui](https://github.com/magicuidesign/magicui)** | Animated shadcn-compatible components (number ticker, marquee, shimmer, border beam, dock…) | MIT · 23.4k · 2026-11-17 | **copy** 3–5 pieces for landing (e.g. number ticker, border beam). Don't import wholesale |
| **[ibelick/motion-primitives](https://github.com/ibelick/motion-primitives)** | Motion-based primitives (text effects, transitions, morphing) | MIT · 7.0k · 2026-09-28 | **copy** text-effect + animated-group |
| **[DavidHDev/react-bits](https://github.com/DavidHDev/react-bits)** | 100+ animated backgrounds/text/interactions | **MIT + Commons Clause** · 52.3k · 2026-11-16 | **caution:** Commons Clause forbids *selling* the software itself; using a component inside your own SaaS is generally fine, but have counsel read it. Prefer MIT sources for anything central |
| **[sadmann7/diceui](https://github.com/sadmann7/diceui)** | shadcn-compatible data table, file upload, combobox, kanban | MIT · 2.1k · 2026-11-18 | **copy** data-table (server-side filters) + file-upload for Phase 2 |
| **[TanStack/table](https://github.com/TanStack/table)** | Headless table (sorting, filtering, virtualisation-ready) | MIT · 28.6k · 2026-11-18 | **direct** when the product table moves to server pagination |
| **[recharts/recharts](https://github.com/recharts/recharts)** ✔ | Charts | MIT · 27.7k · 2026-11-18 | **direct** ✔ |
| tremorlabs/tremor | Dashboard blocks | Apache-2.0 · 3.7k · 2025-10-10 | Skip (slower cadence); Recharts is enough |
| apache/echarts | Heavy-duty charts | Apache-2.0 · 67.8k · 2026-10-13 | Only if you need maps/large time series |
| **[dip/cmdk](https://github.com/dip/cmdk)** ✔ | Command palette | MIT · 13.2k · 2025-10-29 | **direct** ✔ (stable, small) |
| **[emilkowalski/sonner](https://github.com/emilkowalski/sonner)** ✔ | Toasts | MIT · 13.2k · 2026-08-10 | **direct** ✔ |
| **[lucide-icons/lucide](https://github.com/lucide-icons/lucide)** ✔ | Icons | ISC · 25.8k · 2026-11-18 | **direct** ✔; **[pqoqubbw/icons](https://github.com/pqoqubbw/icons)** (MIT, 8.3k) for animated Lucide variants |
| **[pmndrs/zustand](https://github.com/pmndrs/zustand)** ✔ / **[colinhacks/zod](https://github.com/colinhacks/zod)** ✔ | State / validation | MIT · 58.9k / 44.3k | **direct** ✔ |
| [birobirobiro/awesome-shadcn-ui](https://github.com/birobirobiro/awesome-shadcn-ui) | Curated list of shadcn-compatible libraries | MIT · 20.8k · 2026-11-18 | **discovery list** |
| shadcnblocks/kibo | Composed shadcn components | MIT · 4.0k · 2026-05-04 | optional copy source |

### 11.3 Animation and motion

| Library | Licence · ★ | Best for | Notes |
|---|---|---|---|
| **[Motion](https://github.com/motiondivision/motion)** ✔ | MIT · 35.3k | Everything in-app: layout animations, gestures, `AnimatePresence`, `useReducedMotion` | **direct** ✔ — package name `motion`, import from `motion/react` |
| **[GSAP](https://github.com/greensock/GSAP)** | **Not OSI** — Webflow's "Standard No-Charge" licence; 30.9k | Timeline / ScrollTrigger storytelling on the marketing site | Free for commercial use **including former club plugins** (effective 2025-04-30) **[secondary]**; **forbidden** inside products that compete with Webflow-style visual animation builders. Fine for this app. Read gsap.com/standard-license before shipping |
| **[Lenis](https://github.com/darkroomengineering/lenis)** | MIT · 17.4k | Smooth scrolling on the landing page only | Disable under reduced-motion; don't use inside the app |
| **[auto-animate](https://github.com/formkit/auto-animate)** | MIT · 14.0k | One-line list add/remove animation | Good for approvals list |
| **[react-three-fiber](https://github.com/pmndrs/react-three-fiber)** | MIT · 33.8k | 3D hero (optional) | **Avoid** unless 3D is the pitch — heavy, hurts mobile LCP |
| CSS `@starting-style` / scroll-driven animations | native | Light enter effects, scroll reveals | Zero JS; progressive enhancement |

### 11.4 Animated component sources — what to take

| Need | Take from | Use |
|---|---|---|
| Number ticker / count-up | Magic UI (or our `CountUp` ✔) | copy |
| Animated border / spotlight on cards | Magic UI | copy 1 effect for the landing CTA |
| Text reveal / blur-in headings | motion-primitives | copy |
| Marquee (integrations/trust) | Magic UI | copy |
| Animated backgrounds | react-bits (Commons Clause — caution) or our CSS aurora ✔ | prefer our own |
| Loaders / skeletons | shadcn `Skeleton` ✔ | direct |
| Mobile nav / modals | shadcn Sheet/Dialog ✔ | direct |

### 11.5 AI / LLM open-source tools

| Repo | What | Licence · ★ | Use |
|---|---|---|---|
| **[vercel/ai](https://github.com/vercel/ai)** | AI SDK: streaming, tool calls, provider-agnostic | **Apache-2.0** (GitHub shows NOASSERTION; text verified) · 28.1k | **direct in Phase 4** if you want streaming UI hooks; today we call the Messages API directly |
| **[langfuse/langfuse](https://github.com/langfuse/langfuse)** | LLM tracing, prompt versions, evals | MIT core + `ee/` directories under a separate licence · 37.6k | **direct (self-host or cloud)** for cost/quality dashboards; keep to MIT parts |
| **[BerriAI/litellm](https://github.com/BerriAI/litellm)** | Model router / proxy | MIT, `enterprise/` dir separate · 63.5k | Only if you add non-Anthropic fallbacks; otherwise unnecessary |
| **[pgvector/pgvector](https://github.com/pgvector/pgvector)** | Vector search in Postgres | PostgreSQL licence · 23.7k | **direct** when you build "similar products" |
| **[huggingface/transformers.js](https://github.com/huggingface/transformers.js)** | In-browser ML (Apache-2.0 · 16.4k) | Background removal / embeddings client-side | **Check each model's licence:** popular background-removal models (e.g. Bria RMBG) are **non-commercial** — verify before shipping |
| **[danielgatis/rembg](https://github.com/danielgatis/rembg)** | Background removal (Python) | MIT · 25.6k · 2026-11-06 | **direct** in a media worker; confirm the model weights' licence |
| xinntao/Real-ESRGAN | Image upscaling | BSD-3 · 37.6k · **last push 2024-08-06** | Works, but unmaintained — evaluate a hosted upscaler instead |
| **[remotion-dev/remotion](https://github.com/remotion-dev/remotion)** | Programmatic video in React | **Custom Remotion licence** · 74.1k | Great for templated TikTok/Reels clips; **a paid company licence applies above small-team thresholds — read it first** |
| ffmpegwasm/ffmpeg.wasm | FFmpeg in the browser | MIT wrapper (FFmpeg core is LGPL/GPL) · 18.0k | GIF/video transcoding client-side; mind LGPL obligations |
| **[vercel/satori](https://github.com/vercel/satori)** | HTML/CSS → SVG/PNG | **MPL-2.0** · 14.2k | **direct** for server-rendered infographics/OG images; MPL is file-level copyleft — don't modify its files |
| agent frameworks (LangChain, CrewAI…) | — | — | **Not needed.** Pipeline is deterministic code + one structured LLM call per product |

### 11.6 Backend and infrastructure

| Repo | Role | Licence · ★ · push | Verdict |
|---|---|---|---|
| **[supabase/supabase](https://github.com/supabase/supabase)** | Postgres, Auth, RLS, Storage, Realtime | Apache-2.0 · 115.1k · 2026-11-18 | **direct** |
| **[drizzle-team/drizzle-orm](https://github.com/drizzle-team/drizzle-orm)** | SQL-first ORM + migrations | Apache-2.0 · 36.3k | **direct** |
| **[better-auth/better-auth](https://github.com/better-auth/better-auth)** | Self-hosted auth library | MIT · 30.8k | Alternative to Supabase Auth if you want auth in your own code |
| **[triggerdotdev/trigger.dev](https://github.com/triggerdotdev/trigger.dev)** | Long-running jobs, retries, realtime | Apache-2.0 · 16.8k | **direct** |
| **[taskforcesh/bullmq](https://github.com/taskforcesh/bullmq)** | Redis queue | MIT · 9.6k | Alternative if self-hosting a worker |
| inngest/inngest | Durable workflows | **SSPL + "Apache 2.0 Future License"** (not OSI) · 6.1k | **Avoid** for a commercial SaaS you may self-host — licence terms are restrictive |
| **[apify/crawlee](https://github.com/apify/crawlee)** | Crawling framework | Apache-2.0 · 26.5k | Only for sources whose ToS permit it |
| **[microsoft/playwright](https://github.com/microsoft/playwright)** | E2E tests + browser automation | Apache-2.0 · 100.5k | **direct** for tests (Phase 1+) |
| **[upstash/ratelimit-js](https://github.com/upstash/ratelimit-js)** | Serverless rate limits | MIT · 2.1k | **direct** in Phase 2 (replaces `src/lib/rate-limit.ts`) |
| **[resend/react-email](https://github.com/resend/react-email)** | Email templates | MIT · 20.0k | **direct** |
| **[getsentry/sentry-javascript](https://github.com/getsentry/sentry-javascript)** | Error tracking SDK | MIT · 8.8k | **direct** |
| **[PostHog/posthog](https://github.com/PostHog/posthog)** | Product analytics, flags, replays | MIT core + `ee/` · 40.9k | **direct (cloud free tier)** |
| **[Shopify/shopify-app-js](https://github.com/Shopify/shopify-app-js)** | Shopify app SDK | MIT · 548 · 2026-11-18 | **direct** in v2 for OAuth push; (`shopify-api-js` is stale since 2024-04) |
| **[payloadcms/payload](https://github.com/payloadcms/payload)** | Headless CMS | MIT · 45.9k | Optional for blog/docs; MDX in-repo is simpler |

### 11.7 Design inspiration (**not reusable code** — reference only)

Linear, Vercel dashboard, Stripe Dashboard, Raycast (density, command palette, restraint) · Midday (AGPL — look, don't copy) · Mobbin / Page Flows (onboarding flows) · Awwwards / Godly (landing pages) · Refactoring UI (colour, hierarchy). I did not verify these sites' current state; treat as a starting reading list.

---

## 13. Phase-by-Phase Execution Roadmap

Estimates assume **one solo founder using AI coding tools, ~6 focused hours/day**. ✔ = already delivered in `web/`.

### Phase 0 — Research, validation, product definition, architecture · **3–4 days** *(documents ✔, interviews are yours)*

1. **Goal:** de-risk the idea before more build. 2. **Tasks:** (a) run 10 interviews with CJ dropshippers (script: "walk me through how you picked your last 3 products"); (b) pre-sell 5 founding seats at $29/mo with a refund promise; (c) get a CJ API key and run the connector against it; (d) check Meta/Trends/AliExpress access you'd realistically get; (e) legal skim of CJ API terms; (f) pick the 2 niches for launch.
3. **Files:** `docs/*` ✔, `web/.env.local`. 4. **Tools:** CJ API, Notion/Sheets for interview notes. 5. **DB/API:** none. 6. **Screens:** none. 7. **Acceptance:** ≥ 7/10 interviewees describe the pain unprompted; ≥ 3 pre-sales or 30 waitlist emails; CJ key returns products via `/api/cj/search`. 8. **Testing:** call `listV2` with `size=100`, check pagination to page 60 (6,000 cap), measure points consumed. 9. **Mistakes:** building before talking to users; trusting vendor-blog data without checking official docs; assuming APIs exist. 10. **Time:** 3–4 days. 11. **Demoable:** this document set + running demo.

### Phase 1 — Design system, brand, UI foundations, app shell · **3–4 days** *(✔ done)*

1. **Goal:** premium, coherent UI before features multiply. 2. **Tasks ✔:** scaffold, tokens, fonts, theme toggle, shell, command palette, score components, product art, page header/empty state. 3. **Files ✔:** `src/app/globals.css`, `components/{app-shell,brand,score,charts,product-art,page-header,command-menu}.tsx`, `components/ui/*`. 4. **Commands ✔:** `npx create-next-app@latest web --ts --tailwind --eslint --app --src-dir`, `npx shadcn@latest init -d -y`, `npx shadcn@latest add badge card dialog input … -y`, `npm i motion recharts lucide-react zod zustand clsx tailwind-merge`. 5. **DB/API:** none. 6. **Screens:** shell, landing, dashboard. 7. **Acceptance:** Lighthouse a11y ≥ 95; no horizontal scroll at 375px ✔; dark/light parity; reduced-motion respected ✔. 8. **Testing:** keyboard-only pass; VoiceOver on shell; 375/768/1280 screenshots. 9. **Mistakes:** importing whole animation libraries; colour-only status; skipping empty states. 10. **Time:** 3–4 days. 11. **Demo:** landing + app shell on Vercel preview.

### Phase 2 — Auth, onboarding, workspaces, core data model · **5–7 days** *(✔ delivered — see `web/README.md`; Upstash rate limiter, TanStack Query and pagination deferred to Phase 3)*

1. **Goal:** real users, real persistence, strict tenant isolation. 2. **Tasks (in order):** (1) `npx supabase init && npx supabase start`; (2) paste schema from `03` into `supabase/migrations/0001_init.sql`; (3) enable RLS + policies + `is_member`; (4) pgTAP tests (A cannot see B); (5) `npm i @supabase/supabase-js @supabase/ssr drizzle-orm drizzle-kit postgres`; (6) Supabase SSR clients in `src/lib/supabase/{server,client}.ts`; (7) sign-in/up pages + middleware→`proxy.ts` session refresh (Next 16 renamed middleware to proxy — check `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md`); (8) workspace creation on first login; (9) onboarding (4 steps, §7.3); (10) move `settings/approved/enrichments` from localStorage to tables via TanStack Query; (11) seed demo dataset into `products` for a "Demo workspace"; (12) swap `rate-limit.ts` for Upstash.
3. **Files:** `src/lib/supabase/*`, `src/db/schema.ts`, `src/app/(auth)/*`, `src/app/app/onboarding/page.tsx`, `supabase/migrations/*`, `src/proxy.ts`. 4. **Packages:** Supabase, Drizzle, TanStack Query, `@upstash/ratelimit`. 5. **DB/API:** §9.4 tables; `/api/products`, `/api/products/:id/approve`. 6. **Screens:** sign in/up, onboarding, workspace switcher, team invite (basic). 7. **Acceptance:** two test accounts cannot read each other's rows (automated); refresh keeps state; onboarding < 90s; approvals persist across devices. 8. **Testing:** pgTAP per table; Playwright: sign-up → onboarding → approve → reload. 9. **Mistakes:** forgetting RLS on one table; using the service key in the browser; `with check` omitted on updates. 10. **Time:** 5–7 days. 11. **Demo:** deployed app with login and a persistent demo workspace.

### Phase 3 — Core workflow: the single most valuable feature · **5–7 days**

*(The feature = **"scored shortlist from live CJ data"**.)* 1. **Goal:** replace the demo timers with a real CJ-backed run. 2. **Tasks:** (1) set up Trigger.dev (`npx trigger.dev@latest init`); (2) task `cj.sync` — `listV2` per source mapping (§9.3), upsert `products` + `product_snapshots`; (3) CJ budget manager (token bucket per tier + points ledger); (4) `run.pipeline` task: hard rules → `product/query` for survivors → score → write `workspace_products`; (5) Realtime channel for progress; (6) wire Pipeline UI to `/api/runs`; (7) estimated (not scraped) market/ad/demand intel stays *flagged estimated* until Phase 4; (8) "confidence" and "estimated" chips everywhere live data is partial; (9) re-score button (no refetch). 3. **Files:** `trigger/*.ts`, `src/lib/cj/budget.ts`, `src/app/api/runs/route.ts`. 4. **Packages:** `@trigger.dev/sdk`. 5. **DB/API:** `pipeline_runs`, `usage_events(cj_call)`; `/api/runs`, `/api/runs/:id`. 6. **Screens:** Pipeline (live), Run history. 7. **Acceptance:** a 300-product run completes < 3 min within the 50k-points/day budget; failed CJ call retries with backoff; run resumable; UI never shows modelled data as measured. 8. **Testing:** contract tests against recorded CJ responses; chaos test (429 mid-run); budget test (never exceeds daily points). 9. **Mistakes:** calling `product/query` for every item (10 pts × 6,000); ignoring the 6,000-record cap (partition by category/price instead); token refresh races (1 call/sec). 10. **Time:** 5–7 days. 11. **Demo:** *"Pull 300 live CJ products, filter, score, review."* — your first real sales demo.

### Phase 4 — AI features, integrations, automation, advanced interactions · **10–14 days**

1. **Goal:** real intelligence behind Phases 2–5 of your spec. 2. **Tasks:** (1) **AliExpress affiliate connector** (signed requests) → `observations(market)`; (2) **demand connector** — choose by access: Google Keyword Planner via Ads API, or a Trends vendor, or apply to the Trends API alpha; (3) **ads intelligence** via a licensed vendor / permitted source (decide after Phase 0); (4) social/viral signals (YouTube Data API, Reddit API where allowed); (5) switch enrichment to **Batch API** for bulk + Haiku pre-screen; (6) streaming SEO pack; (7) review-mining classifier for Satisfaction; (8) trademark second-opinion; (9) generative lifestyle images behind adapter + "resembles product" check; (10) Remotion/ffmpeg short-clip worker; (11) golden-set eval + CI gate (§10.7); (12) Langfuse tracing. 3. **Files:** `src/connectors/{aliexpress,demand,ads}.ts`, `trigger/intel.*.ts`, `evals/golden/*.json`. 4. **Packages:** `@anthropic-ai/sdk`, `ai` (optional), `langfuse`, `rembg` worker. 5. **DB/API:** `observations`, `enrichments`, `media_assets`. 6. **Screens:** Product → Market tab shows measured vs estimated chips; Media gallery. 7. **Acceptance:** ≥ 60% of fields on shortlisted products are *measured*; AI copy passes golden-set checks ≥ 95%; cost per enriched product < $0.05; every connector failure degrades confidence, not the run. 8. **Testing:** connector contract tests; prompt regression; red-team supplier text (prompt injection). 9. **Mistakes:** scraping against ToS; letting the model compute numbers; shipping AI images that don't match the product. 10. **Time:** 10–14 days. 11. **Demo:** a product with measured marketplace + demand data and Claude-written listing.

### Phase 5 — Dashboard, analytics, settings, notifications, collaboration, admin · **7–10 days**

1. **Goal:** make it a daily-use tool and start the feedback loop. 2. **Tasks:** outcomes capture + day-14/30 email reminders; saturation alerts (watchlist re-score nightly, email via Resend); notes/comments; saved views; named scoring profiles; PostHog funnels; admin panel (users, usage, jobs, flags, AI kill-switch, read-only impersonation + audit); notification centre. 3. **Files:** `src/app/app/outcomes`, `src/app/admin/*`, `trigger/alerts.ts`, `emails/*.tsx`. 4. **Packages:** `resend`, `@react-email/components`, `posthog-js`. 5. **DB/API:** `outcomes`, `audit_log`; `/api/outcomes`. 6. **Screens:** Outcomes, Notifications, Admin. 7. **Acceptance:** ≥ 30% of exported products get an outcome report within 30 days (pilot users); admin can disable AI globally in < 1 min. 8. **Testing:** email render tests; admin RBAC tests; load test dashboard queries (p95 < 300ms with 50k rows). 9. **Mistakes:** admin without audit; alert spam (add digest + thresholds). 10. **Time:** 7–10 days. 11. **Demo:** "we alert you when a product you approved gets saturated" + admin tour.

### Phase 6 — Billing, usage limits, security, performance, polish · **7–10 days**

1. **Goal:** safe to charge money. 2. **Tasks:** Stripe products/prices; Checkout + Customer Portal; webhook handler (signature + idempotency by `event.id`); usage meters from `usage_events`; soft cap 80% / hard cap 100% flows; CSP/HSTS headers; CSV formula-injection guard; dependency audit; Sentry; performance pass (bundle analysis, `next/image`, route-level code splitting for Media Studio); load test; backup restore drill; Terms/Privacy/DPA. 3. **Files:** `src/app/api/webhooks/stripe/route.ts`, `src/lib/billing/*`, `next.config.ts` headers. 4. **Packages:** `stripe`. 5. **DB/API:** `subscriptions`, plan limits table. 6. **Screens:** Billing, upgrade modals, usage meters. 7. **Acceptance:** failed webhook replays safely; a free user cannot exceed quota via parallel requests (test); Lighthouse perf ≥ 90 on landing; OWASP ASVS L1 checklist green. 8. **Testing:** Stripe CLI webhook fixtures; concurrency test on quota; `npm audit` + `semgrep`; pen-test checklist. 9. **Mistakes:** trusting the client's plan; non-idempotent webhooks; no proration plan. 10. **Time:** 7–10 days. 11. **Demo:** upgrade flow end-to-end in Stripe test mode.

### Phase 7 — Landing, SEO, launch assets, demo data, docs, deployment · **5–7 days**

1. **Goal:** convert strangers. 2. **Tasks:** pricing page; programmatic SEO page type **"Is {product} worth selling?"** (public scorecards from the demo/own data — *only with unique analysis, not thin AI copy*); OG images via satori; MDX docs (`/docs`: connecting CJ, how scoring works, FAQ); 90-second demo video (Remotion or screen recording); changelog; sitemap/robots/JSON-LD (Organization, SoftwareApplication — no fake ratings); cookie banner (analytics opt-in); status page. 3. **Files:** `src/app/(marketing)/*`, `src/app/docs/*`, `src/app/opengraph-image.tsx`. 4. **Packages:** `@next/mdx`, `satori`. 5. **DB/API:** none. 6. **Screens:** Pricing, Docs, Changelog. 7. **Acceptance:** LCP < 2.5s on 4G; sitemap indexed; demo video < 90s; waitlist → first-run conversion measured. 8. **Testing:** Lighthouse CI; link checker; schema validator. 9. **Mistakes:** mass-producing thin pages (scaled-content spam); claiming results you can't prove. 10. **Time:** 5–7 days. 11. **Demo:** public launch page + docs.

### Phase 8 — Post-launch iteration, feedback, metrics, growth · **ongoing**

1. **Goal:** retention and calibration. 2. **Tasks:** weekly 5-user calls; NPS in-app after 3rd export; cohort retention in PostHog; per-niche weight suggestions from outcomes (logistic regression); Shopify app; Chrome extension ("score this CJ/AliExpress page"); public API; agency white-label reports. 3–5. per feature. 7. **Acceptance:** week-4 retention ≥ 30%; ≥ 200 labelled outcomes → calibrated weights beat defaults on holdout AUC by ≥ 5 pts. 9. **Mistakes:** adding features instead of fixing activation. 10. **Time:** continuous. 11. **Demo:** "your niche's weights" calibration card.

---

## 14. First 7-Day Action Plan ("Start Building Today")

| Day | Do | Done when |
|---|---|---|
| **1** | Run the app: `cd web && npm install && npm run dev`. Read `docs/01`. Get a **CJ API key**; create `web/.env.local` from `.env.example`; run a live pull from Pipeline → "Pull live from CJ". Confirm token + `listV2` work and note the response fields that differ from the types in `src/lib/cj.ts`. | A real CJ product appears in Products |
| **2** | Book 10 interviews (CJ dropshipper communities, Reddit r/dropship respecting rules, Discord). Write the 8-question script. Draft a one-page pre-sale offer ($29 founding seat). | 10 calls scheduled |
| **3** | Add `ANTHROPIC_API_KEY`; generate AI copy for 5 products; compare to template output; tune `SYSTEM_PROMPT`. Decide default model (Sonnet 5.5 vs Haiku 5.5) from quality/cost. | You can say which copy you'd publish |
| **4** | Decide data sources: apply for Google Trends API alpha **and** price one vendor each for ads and trends; test AliExpress affiliate API signup. Update `docs/01 §2.4` with what you actually get. | A written "data source decision" |
| **5** | Create Supabase project; run schema from `docs/03`; enable RLS; write 3 pgTAP tests. Deploy `web/` to Vercel (preview). | Preview URL live, DB migrated |
| **6** | Implement auth + workspace creation (Phase 2 steps 5–8). Move approvals + settings to the DB. | Two users, isolated data |
| **7** | Run 2 interviews with the live preview in hand; log what confused them in the first 3 minutes; fix the top 3 papercuts; set up PostHog funnel *landing → run → approve → export*. | Funnel visible; backlog ranked |

---

## 15. Risks, Costs, and Mitigations

### 15.1 Risks

| Risk | Likelihood · Impact | Mitigation |
|---|---|---|
| **Data access** (Meta commercial ads, Trends, TikTok, Amazon) unavailable or ToS-restricted | High · High | Connector abstraction + `measured/estimated` flags; licensed vendors; ship value with CJ + AliExpress + estimates first |
| **Score isn't predictive** (the product's core promise) | Medium · High | Outcome loop from day one; show confidence; never claim "winning product" — claim "evidence-ranked" |
| **Saturation lag** (data is already stale when shown) | High · Medium | Rank by *growth rate* and *ad-age distribution* (✔ in competition), alerts on newly-saturating items |
| **CJ API limits** (50k pts/day; 6,000-record cap; 1 token call/sec) | Medium · Medium | Budget manager; partition queries; cache snapshots; upsell to higher CJ tiers (rate limits 1→6 req/s) |
| **Legal:** trademark, restricted goods, scraping, AI-claims, FTC endorsement rules | Medium · High | Rule filters ✔ + counsel review of Terms; no fabricated reviews/ratings ✔; keep "what's real" honesty ✔ |
| **Platform dependence** (CJ changes API/terms) | Medium · High | Adapter interface so AliExpress/Zendrop/Spocket can be added; contractual contact at CJ |
| **AI cost/abuse** | Low · Medium | Plan caps, rate limits ✔, Batch API, kill-switch (Phase 5), spend alarms |
| **Prompt injection via supplier text** | Medium · Medium | Data-only fields, schema validation ✔, human approval ✔ |
| **Churn** (research tools are used in bursts) | High · Medium | Alerts + outcome loop + watchlists give a reason to return weekly |
| **Competitor response** | Medium · Medium | Moat = calibrated data + supplier-native workflow, not UI |
| **Solo-founder overload** | High · High | Stay in the MoSCoW; buy data, don't scrape; defer mobile/Shopify app |

### 15.2 Monthly cost at launch **[assumption — verify each vendor's current pricing]**

| Item | Estimate |
|---|---|
| Vercel Pro | ~$20 |
| Supabase Pro | ~$25 |
| Trigger.dev | $0–$30 |
| Anthropic (1k–5k enrichments, Sonnet 5.5, some batched) | $20–$200 (§10.3) |
| Data vendors (ads + trends) | **$50–$300** — the largest unknown |
| Sentry / PostHog / Resend (free tiers) | $0 |
| Domain, email, legal templates | ~$15 |
| **Total** | **≈ $130–$600 / mo** before revenue; break-even ≈ 5–15 paying users at $29–$79 |

---

## 16. Launch and Growth Plan

**Positioning line:** *"Find products you can actually source, ship fast, and profit from — with the reasons shown."*

**Pre-launch (weeks 1–4):** landing + waitlist (✔ page exists); 10 interviews; 5 founding-seat pre-sales; "Is this product worth selling?" public scorer as lead magnet (email-gated report).

**Launch assets:** 90-second demo (hero: run pipeline → shortlisted → explain score → export), 3 case-style walkthroughs (a rejected product *and why*, a watchlist product, a shortlisted one), comparison page vs Sell The Trend / Minea / Dropship.io (factual: pricing, transparency, supplier-native; avoid unverifiable claims), docs, changelog, founder story post.

**Channels (ranked):** (1) dropshipping YouTube/TikTok creators — give 10 creators free Pro for honest reviews (disclosure required); (2) Reddit/Discord communities — answer questions, show scorecards, follow self-promo rules; (3) SEO: guides ("how to calculate break-even ROAS", "CJ shipping times by warehouse"); (4) Product Hunt / Indie Hackers on launch week; (5) CJ-adjacent partnerships/affiliate.

**Growth loops:** *shareable scorecards* (public link to a product's score with watermark → traffic back); *outcome reports* ("3,214 products scored; 11% reached watchlist…") as data-journalism content; referral credit (1 free month per paid referral).

**Pricing experiments:** Starter $29 / Pro $79 / Studio $199 (§2.6); annual 2 months free; free tier = demo + 5 scorings/mo; never "credits" language.

**Metrics:** Activation (approve ≥ 1 product in 24h) · Weekly active · products scored per user · export rate · outcome-report rate · NPS · gross margin after data + AI · CAC by channel. **North-star:** *approved products per active workspace per week.*

**30/60/90:** 30 — private beta (20 users), fix activation; 60 — paid beta, billing live, outcome loop; 90 — public launch, 100 paying target, first calibrated-weights release.

---

## Sources (research date 2026-11-18)

**Primary / official**
- CJ API 2.0 — Authentication: https://developers.cjdropshipping.com/en/api/api2/api/auth.html
- CJ API 2.0 — Product endpoints (`listV2`, `query`): https://developers.cjdropshipping.com/en/api/api2/api/product.html
- CJ API 2.0 — Access frequency limits: https://developers.cjdropshipping.com/en/api/api2/standard/limit.html
- CJ API 2.0 — Points rules: https://developers.cjdropshipping.com/en/api/api2/standard/points.html
- Google — Trends API (alpha) announcement: https://developers.google.com/search/blog/2025/07/trends-api
- Amazon — PA-API v5 deprecation / Creators API: https://affiliate-program.amazon.com/creatorsapi/docs/en-us/paapiv5-deprecation
- GSAP Standard "No Charge" license: https://gsap.com/community/standard-license/ · Webflow announcement: https://webflow.com/blog/gsap-becomes-free
- GitHub repository metadata and LICENSE files: GitHub REST API (`gh api repos/<owner>/<repo>[/license]`), queried 2026-11-18
- Anthropic model IDs and prices: Claude API reference (cached 2026-11-03)

**Secondary (vendor blogs, review sites — indicative only)**
- Product-research tool pricing: https://productlair.com/dropshipping-product-research-tool-pricing · https://www.outfy.com/blog/best-product-research-tool-for-dropshipping/ · https://www.sellthetrend.com/blog/sell-the-trend-vs-dropship-io
- Complaints: https://apps.shopify.com/sellthetrend/reviews · https://ie.trustpilot.com/review/minea.com · https://www.trendtrack.io/blog-post/minea-review-2026
- Meta Ad Library API scope: https://winninghunter.com/blog/facebook-ad-library-api-limitations · https://metapi.io/compare/facebook-ad-library-api
- Google Trends API state: https://dev.to/esteban_ortega/pytrends-is-dead-heres-how-to-get-google-trends-data-in-2026-1a18 · https://konabayev.com/blog/google-trends-api-landscape-2026/
- AliExpress API: https://zuplo.com/blog/2024/10/02/aliexpress-api-guide
- TikTok Creative Center: https://ads.tiktok.com/help/article/creative-center?lang=en-GB

> **Verify before you rely on it:** Meta commercial-ad API scope, Amazon Creators API thresholds/dates, TikTok Top Products availability, Temu API existence, all competitor prices, Remotion's licence thresholds, and any model licence for background removal.
