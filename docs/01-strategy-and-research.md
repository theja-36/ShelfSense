# Arcatic Inventory — Strategy & Research

> Sections 1–6 of the blueprint. Research date: **2026-11-18**. Every external fact is tagged **[verified]** (read on an official or primary page during this research), **[secondary]** (vendor blogs / review sites — treat as indicative) or **[assumption]**. Sources are listed in `04-oss-roadmap-launch.md` → *Sources*.

---

## 1. Executive Summary

**What you described.** An eight-phase pipeline for dropshippers: discover products on CJ Dropshipping → hard-filter risky ones → verify real sales across Amazon/AliExpress/TikTok Shop/Temu/eBay → research competitor ads → analyse demand → score with AI → generate customer personas → generate SEO and media for listing.

**My verdict.** The idea is strong and buildable, and there is a real gap — but three parts of the spec need to change before you build them as written:

| # | Issue in the spec | Why it matters | What I did |
|---|---|---|---|
| 1 | **Viral Score is defined but not in the weighting** (Trend 20 + Hook 20 + Profit 20 + Competition 10 + Satisfaction 15 + Logistics 15 = 100) | A score you compute but never use is confusing | Kept your weights as the default; Viral is shown everywhere and has an opt-in weight + an "Include Viral" preset |
| 2 | **"Competition Score — lower is better"** but it is added into a higher-is-better total | Un-inverted, a *crowded* market raises the total | Competition is stored as *intensity* (0 open → 100 crowded) and weighted as *openness* (100 − intensity) |
| 3 | **Profit = price − (cost + shipping + ads)** | Ignores payment fees (~2.9% + $0.30), refunds/chargebacks, VAT. A "profitable" product can lose money | Profit model adds fees and a refund reserve (configurable) and reports **break-even ROAS** |
| 4 | **"Only products ≥ 80 move on"** | With honest inputs, almost nothing scores 80. In the demo dataset 2 of 54 pass; 9 more sit at 70–79 | Threshold and a *watchlist floor* are settings, not constants. Calibrate against real outcomes (see §6, "Outcome feedback") |
| 5 | **"Supplier rating below 90% → reject"** | CJ's `listV2` response does **not** expose supplier rating, weight or shipping cost **[verified]** (see §2.4) | Unknown rating = *warning, not reject*; rating is fetched/estimated in a second call, and confidence drops |
| 6 | **Data you list as sources** (Facebook Ads Library, TikTok Creative Center, Google Trends, Amazon, Temu) | Several have no usable official API for what you need (§2.4) | Connector layer with a **measured / estimated / unavailable** flag on every number; score *confidence* is shown next to the score |
| 7 | **AI SEO + JSON-LD** | Publishing AI-invented ratings in schema markup violates Google's structured-data rules; mass-generated near-duplicate copy risks the "scaled content" spam policy | JSON-LD never emits `aggregateRating`; copy is grounded in supplied facts only; a uniqueness check is on the roadmap |
| 8 | **AI media (lifestyle images, videos)** | Platform ad policies and consumer-protection law (FTC "deceptive imagery") prohibit images that misrepresent the product | Media Studio ships deterministic templates first (feature highlights, size charts, comparison). Generative lifestyle images are Phase 4 behind a "must resemble the real product" check |

**The wedge (why this can win).** Existing tools answer *"what is trending?"* They are ad-spy databases with a product list on top. Your pipeline answers a harder, more valuable question: ***"What can I actually source, ship fast, sell at a margin after ads, and list this week — and why?"*** Starting from the supplier (CJ) instead of from social virality means every candidate is sourceable on day one, and every score is traceable.

**What is already built (in `web/`).** A working Next.js 16 app, not a mock-up:

- 8-phase pipeline runner, hard-filter engine (8 rules, with reasons), 7-factor explainable scoring with live re-weighting, profit model with break-even ROAS.
- Product detail with radar, drivers per score, supply/profit waterfall, marketplace + ads + 5-year demand, persona, SEO pack, JSON-LD, short-video scripts, and a canvas **Media Studio** (feature-highlight / comparison / size-chart infographics, brightness/contrast/sharpen, watermark, PNG export).
- Shopify-importable CSV export (drafts), JSON-LD export.
- Real server routes: **CJ API 2.0 connector** (token exchange + `listV2`, untested against a live key — see README) and a **Claude enrichment route** with schema validation and automatic template fallback.
- Premium "Glacier" design system, dark/light, command palette, reduced-motion support.

What is **not** built: auth, database, billing, real marketplace/ad/trend connectors, background jobs. Those are Phases 2–6 below; the schema and architecture are specified in `03-architecture-and-ai.md`.

---

## 2. Market and Competitor Research

### 2.1 Direct competitors (product-research / spy tools)

| Tool | Pricing found | Position | Strengths | Weaknesses / complaints | Confidence |
|---|---|---|---|---|---|
| **Sell The Trend** | Essential **$39.97/mo** | "Most features per dollar", product discovery + store tools | Broad feature set, cheap entry, strong Shopify-app reviews | Data accuracy: one Shopify reviewer says it is "sometimes not fully accurate"; a competitor blog claims accuracy has declined; described as a shortlist generator that does not guarantee product-market fit or supplier reliability | secondary |
| **Minea** | **$49/mo** after a trial with 200 credits | Social-ad tracking (Meta/TikTok/Pinterest) | Multi-network ad coverage | Credit system "can make it costly over time"; Trustpilot **4.1 / 308 reviews**, one recent reviewer calls marketing "extremely misleading" | secondary |
| **Dropship.io** | **$39 / $59 / $99 per mo** | Product database + competitor store research | Store-level revenue estimates | Store estimates are modelled | secondary |
| **Pipiads** | **$49 / $99 / $900 per mo** | TikTok/Meta ad library | Ad-creative depth | Ads-centric, not supplier-centric | secondary |
| **Kalodata** | 7-day free trial; **price behind login** | TikTok Shop analytics | TikTok Shop sales estimates | Price opaque | secondary |
| **AutoDS** | Sources conflict: **$12.90** (Capterra) to **$26.90** start; research add-on **$14.97** | Automation + import, research as an add-on | Order automation | Pricing varies by channel and product volume | secondary |

### 2.2 Indirect alternatives

- **Free tools stitched together:** Google Trends, TikTok Creative Center, Meta Ad Library (web UI), Amazon Best Sellers, AliExpress "sold" counts. Cost: hours per product, no scoring.
- **Spreadsheet + ChatGPT/Claude prompts:** what many solo sellers do today. Cost: no data feed, hallucinated demand numbers.
- **Supplier-native dashboards:** CJ's own trending/new lists — supply-aware but no demand, competition or profit logic.
- **Shopify-native AI (Magic, Sidekick):** copy generation without sourcing/demand intelligence. *(not researched in depth)*

### 2.3 What users complain about (themes)

1. **"Winning products" are already saturated** by the time a database shows them.
2. **Black-box scores and estimates** with no way to see why.
3. **Credits / usage meters** that punish exploration.
4. **Data accuracy** (sales and revenue estimates).
5. **No link to sourcing:** you find a product, then discover it ships in 25 days or the supplier is unreliable.

### 2.4 Data-source reality check (this decides the architecture)

| Source you named | What actually exists | Status |
|---|---|---|
| **CJ Dropshipping** | API 2.0. Auth: `POST /authentication/getAccessToken {apiKey}` → access + refresh token, **180-day** lifetime, token endpoint **1 call/sec**. `GET /product/listV2` (Elasticsearch-backed): `page ≤ 1000`, `size ≤ 100`, **`totalRecords` capped at 6,000**; filters for keyword, category, price, warehouse country, inventory, video, create time; sort by listing count/price/create time/inventory. Rate limits by tier: **1 / 2 / 4 / 6 req/s** (Free / Plus / Prime / Advanced). **Points quota: 50,000/day free**; `listV2` = 50 pts, `product/query` = 10 pts, image search = 1,000 pts. | **[verified]** |
| …CJ gaps | `listV2` returns `deliveryCycle`, `warehouseInventoryNum`, `sellPrice/nowPrice/discountPriceRate`, `supplierName`, `listedNum`, `isVideo`, `createAt` — but **not** supplier rating, weight, dimensions, shipping cost or tracking. Those need `product/query` and the freight API. | **[verified]** |
| **Meta (Facebook) Ads Library** | The official **Ad Library API is scoped to political and social-issue ads**; commercial-ad data via API is limited/by region, returns bucketed impressions/spend, and needs identity-verified access. Browsing commercial ads works in the *web UI*; programmatic access means scraping or a licensed data vendor. | **[secondary]** — confirm on Meta's docs before building |
| **Google Trends** | Official **Trends API is an invite-only alpha** (announced 2025-07-24; still applications-only per late-2026 sources). `pytrends` was archived 2025-04-17. Alternatives: paid third-party APIs, or Google Keyword Planner via Google Ads API (needs an Ads account). | **[secondary]** + Google blog |
| **Amazon** | PA-API 5 is retired in favour of the **Creators API** (OAuth), which needs an approved Associates account and (per several sources) **≥10 qualified sales in 30 days**; sources disagree on exact dates. Sales rank / "bought in past month" are not in the API. | **[secondary]** — conflicting |
| **AliExpress** | Open Platform **affiliate API** (`aliexpress.affiliate.product.query`, signed requests) gives product, price, orders; dropship/order APIs need separate approval. | **[secondary]** |
| **TikTok Creative Center / TikTok Shop** | No official public API for Top Products found; Creative Center UI may have changed (Top Products may have moved). Third-party scrapers exist (ToS risk). TikTok Shop affiliate API not verified. | **[unverified]** |
| **Temu** | No public product API found. | **[unverified]** |
| **Reddit / YouTube / Pinterest** | Reddit API (paid tiers), YouTube Data API (quota), Pinterest API (approval) — all official, all rate/quota-limited. | **[assumption]** |

**Consequence — the "Confidence" rule.** Every number in the product carries `measured | estimated | unavailable`. The Overall score shows a **confidence %** (demo data: 55%). A score built mostly from estimates is labelled as such, so users never mistake modelled demand for observed demand. This is also your honesty advantage over tools that present estimates as facts.

### 2.5 Missing opportunities in the market

1. **Supplier-first discovery** (start from what's sourceable).
2. **Margin-true scoring** (fees, refunds, break-even ROAS).
3. **Explainable scores** (every point has a reason).
4. **Rejection transparency** ("rejected: ships in 14 days") — competitors only show survivors.
5. **Product → listing in one flow** (copy, schema, infographics, video script).
6. **Outcome feedback** (nobody shows predicted-vs-actual): store owners mark what sold; the model recalibrates weights per niche.

### 2.6 Pricing hypothesis **[assumption]**

The research-tool band is **$39–$99/mo**. Hypothesis: **Starter $29** (1 store, 300 product-scorings/mo, template copy), **Pro $79** (3 stores, 2,000 scorings, AI copy, media), **Studio $199** (agency, 10 seats, API, white-label exports). Metered AI generations with soft caps (no "credits" language — that is the market's top complaint). Validate in Phase 0 with 10 pre-sale interviews.

---

## 3. Product Strategy and Differentiation

**Vision.** *Every dropshipper can tell, in ten seconds and with receipts, whether a product is worth their ad budget.*

**Positioning statement.** For solo and small-team dropshippers who source from CJ, Arcatic Inventory is the product-research workbench that finds products you can actually source, proves demand and margin after ads, and hands you listing-ready copy and media — unlike trend databases that show you what's viral but not whether you can profit from it.

**Differentiators (ranked by defensibility).**

1. **Outcome-calibrated scoring** — predicted vs. actual sales feed per-niche weights. Compounds with usage; competitors can't copy the data.
2. **Supplier-native** — CJ stock, warehouse and shipping are first-class inputs, not an afterthought.
3. **Explainability + confidence** — trust as a feature.
4. **Product-to-listing pipeline** — fewer tools in the workflow.
5. *(Not a moat)* UI polish and AI copy. Competitors can match these in a quarter; do not rely on them.

**Single most important use case.** *"Give me five products I can list this week, with a margin and shipping time I can defend."* Everything in the MVP serves that sentence.

---

## 4. Target Users and Jobs-to-be-Done

### Ideal early customer segment (ICP)

Shopify dropshippers sourcing from CJ, running paid social (TikTok/Meta), **$0–$30k/month** revenue, selling to US/UK/EU, who currently spend **5+ hours/week** on product research with spreadsheets and spy tools and have been burned by saturated or slow-shipping products. Reach them via dropshipping YouTube/Discord/Reddit and CJ-adjacent communities.

### Personas

| | **Nadia — the side-hustle starter** | **Marcus — the scaling operator** | **Priya — the sourcing agent** |
|---|---|---|---|
| Profile | 26, full-time job, 1 store, $0–3k/mo, $300/mo budget | 33, 3–6 stores, $20–100k/mo, 1 VA | 30, finds products for 5–15 clients |
| Pain | Doesn't know why products fail; wastes ad budget on duds | Needs volume and speed; trusts data over gut | Needs a defensible method and client-ready reports |
| Job | "Pick a product I won't regret" | "Test 10 products/week with known downside" | "Deliver a shortlist with reasons" |
| Workflow | Runs pipeline weekly → reviews 2–3 shortlisted → approves one → exports | Tunes weights per niche → reviews watchlist → bulk-approves → team comments | Shares scored reports per client; white-label export |
| Success | First product breaks even | Cuts research time 70% | Wins retainers with transparent method |

### Core jobs-to-be-done

1. *When I have an ad budget to place, I want a ranked list of sourceable products, so I don't gamble on gut feel.*
2. *When a product looks hot, I want to know if it's already saturated and what margin I'd really keep.*
3. *When I pick a winner, I want listing copy, schema and creatives immediately, so I launch the same day.*
4. *When a product fails, I want to know why, so my next pick is better* (feeds outcome calibration).

### Core user journey (first visit → success)

`Landing → try demo (no signup) → connect CJ key (optional) → run pipeline → review shortlist → open a product, read "why" → generate copy → tweak media → approve → export CSV → import to Shopify as draft → (week later) mark outcome: sold / didn't.`

First "aha" target: **< 3 minutes** from landing to a scored shortlist.

---

## 5. Advanced MVP Scope (MoSCoW)

**Principle:** advanced in *UX and decision quality*, ruthless about *infrastructure*.

### Must have (built in `web/` unless noted)

- Eight-phase pipeline UI with per-phase narration ✔
- CJ connector (live search) ✔ *(needs your key to verify)*
- Hard filters with visible reasons ✔
- Seven explainable scores + confidence ✔
- Live weight/threshold/profit-model tuning ✔
- Product detail: score drivers, supply, market, demand, ads ✔
- Persona + hook + full SEO pack (Claude with template fallback) ✔
- Media Studio templates + script generator ✔
- Approve → Shopify CSV / JSON-LD export ✔
- Auth, workspaces, Postgres persistence, RLS — **Phase 2**
- Real demand connector (≥1 of Google Trends vendor / Keyword Planner) — **Phase 4**
- Real marketplace price/sales connector (AliExpress affiliate API first) — **Phase 4**

### Should have

- Background jobs with progress (Trigger.dev) — Phase 3/4
- Stripe billing + usage metering — Phase 6
- Outcome feedback ("it sold / it didn't") — Phase 5
- Saved views, notes, team comments — Phase 5
- Meta/TikTok ad intelligence via a licensed vendor — Phase 4

### Could have

- Generative lifestyle images (gated by "resembles product" check)
- In-browser background removal (check model license — see `04`)
- Chrome extension: score any AliExpress/CJ page
- Shopify app (OAuth push instead of CSV)

### Won't have (MVP)

- Auto-publishing to stores, order automation (AutoDS territory), ad-account management, a proprietary scraper farm, mobile app, white-label, multi-language UI.

---

## 6. Complete Feature Roadmap

| Release | Theme | Key features |
|---|---|---|
| **v0.1 (today)** | Decision workbench | Everything marked ✔ above, demo dataset |
| **v0.5** | Real accounts, real data | Auth, workspaces, Postgres, CJ sync job, saved runs, AliExpress affiliate connector, Google-Trends-vendor connector |
| **v1.0** | Paid beta | Billing, metering, AI copy at scale (batch), outcome feedback, team seats, admin panel, analytics, onboarding |
| **v1.5** | Calibration | Per-niche weight suggestions from outcomes, saturation alerts ("a product you approved now has 3× ads"), watchlist notifications |
| **v2.0** | Distribution | Shopify app, Chrome extension, public API, agency white-label reports, generative media |

**Outcome feedback (the moat).** Add a lightweight loop: after export, prompt at day 14/30 — *"Did {product} sell?"* with units/revenue/ad spend optional. Store `predicted_overall` snapshot vs `outcome`. After ~200 labelled outcomes, fit a simple logistic regression per niche to suggest weights; show *"Your Pet niche rewards Hook 2× more than the default."* This is the one feature that turns a research tool into a compounding asset.
