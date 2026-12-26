# Arcatic Inventory — UX Plan & Design System

> Sections 7–8. Items marked ✔ are implemented in `web/`; others are specified for later phases.

---

## 7. User Flows and Screen-by-Screen Plan

### 7.1 Information architecture

```
Marketing site (/)                     App (/app) — workspace scoped
├─ Hero · Pipeline · Scoring demo      ├─ Dashboard ✔
├─ What's real · FAQ                   ├─ Pipeline ✔ (run, sources, live CJ pull)
├─ Pricing (Phase 7)                   ├─ Products ✔ (tabs: all / shortlisted / watchlist / scored / rejected / approved)
├─ Legal: Terms · Privacy · DPA        │   └─ Product ✔ (Score · Supply & profit · Market & demand · Audience & SEO · Media)
Auth (Phase 2)                         ├─ Scoring lab ✔
├─ Sign up / Sign in / Reset           ├─ Exports ✔
└─ Onboarding (4 steps)                ├─ Outcomes (Phase 5)
                                       ├─ Settings ✔ → Integrations · Store · Team · Billing (Phase 6) · API keys
                                       └─ Admin (staff only, Phase 5): users, workspaces, usage, jobs, feature flags
```

**Global patterns:** ⌘K command palette ✔ (pages + products by score), sticky glass top bar, left rail (collapses to sheet < 1024px ✔), toasts for every async result ✔, "Demo dataset" badge anywhere modelled data is shown ✔.

### 7.2 State matrix (every screen must define all of these)

| State | Rule | Example |
|---|---|---|
| **Empty** | Icon + one-sentence reason + one primary action | Exports: "Nothing approved yet → Review shortlist" ✔ |
| **Loading** | Skeleton that matches final layout; never a bare spinner > 300ms | Product table skeleton rows (Phase 2, when data is async) |
| **Error** | Say what failed, what is safe, what to do; keep user input | CJ pull: toast "CJ_API_KEY is not configured" ✔; table-level retry panel (Phase 2) |
| **Partial / low-confidence** | Show the data, flag the estimate | "Confidence 55% · modelled inputs" ✔ |
| **Rejected** | Show *why* and the knob that changes it | Rejected banner with failing rules + link to Scoring lab ✔ |
| **Rate-limited / quota** | Show remaining quota and reset time | Usage meter (Phase 6) |

### 7.3 First-run experience

1. **Landing → "Explore the live demo"** opens `/app` with the demo dataset — **no signup wall**. Dashboard shows a "Start here: run your first discovery" card (aurora accent) until the first run completes ✔.
2. **Pipeline page** pre-selects all eight sources; one button; ~10s animated run; phase 1–8 narration with real counts ✔; completion banner → "Review shortlist".
3. **After first run:** the dashboard funnel/KPIs animate in (count-up + staggered bars) ✔.
4. **Phase 2 onboarding (post-signup):** (1) store platform + target market → (2) paste CJ API key (with "where do I find this?" popover) → (3) pick niches (multi-select chips) → (4) pick weighting preset ("As specified / Margin-first / Social-first") → land on a *pre-run* pipeline.
5. **Activation metric:** user approves ≥ 1 product within 24h of signup.

### 7.4 Screens

#### Landing (`/`) ✔
- **Layout:** sticky glass nav → hero (7/5 split on ≥1024: headline left, live funnel card right) → pipeline bento (8 cards, two span-2) → interactive scoring demo → "What's real" → FAQ → CTA.
- **Components:** `Wordmark`, `Funnel`, `ScoreRing`, `ScoreBar`, `Slider`, bento `surface` cards, `<details>` FAQ.
- **Interactions:** hero cards stagger in; floating "Rejected: trademark risk" chip bobs (6s, disabled for reduced-motion); scoring demo sliders re-score the sample product live.
- **Responsive:** hero stacks; bento to 2→1 columns; nav links hide < 768px, CTA stays.
- **Accessibility:** landmarks (`header/main/footer`), `nav aria-label`, visible focus rings, FAQ via native `<details>`, text contrast ≥ 4.5:1 in both themes.
- **Animation:** hero entrance 550ms `cubic-bezier(.22,1,.36,1)`, 80ms stagger; scroll-reveal once; aurora blob drifts 18s (static under `prefers-reduced-motion`).

#### Sign up / Sign in (Phase 2)
- Single column, 400px card, magic-link + Google first, email/password second. Inline validation, no CAPTCHA until abuse. Error copy never reveals whether an email exists. Passkeys later.
- A11y: labels bound to inputs, `autocomplete` tokens, error summary announced via `aria-live="polite"`.

#### Onboarding (Phase 2) — see §7.3 step 4
- Four-step stepper with progress bar; each step skippable except market; state persisted so refresh doesn't lose progress; keyboard-navigable chips (`role="checkbox"`).

#### Dashboard (`/app`) ✔
- **Layout:** header with serif title + actions → 5 KPI cards (2-col mobile, 5-col desktop) → funnel (1.25fr) + score histogram (1fr) → top opportunities (1.6fr) + rejection reasons (1fr).
- **Components:** `CountUp`, `Funnel`, Recharts `BarChart` coloured by score band, product rows with `ScoreRing`.
- **Interactions:** rows are links; funnel labels reflect live thresholds; rejection reasons show counts.
- **A11y:** charts have text equivalents (counts beside bars); colour is never the only signal (labels + numbers).
- **Animation:** 60ms stagger of sections; bars grow 800ms; count-up 900ms; all collapse to instant under reduced-motion.

#### Pipeline (`/app/pipeline`) ✔
- **Layout:** left rail (sources with counts + live CJ pull), right timeline of 8 phases.
- **Interactions:** run → each phase flips *idle → active (spinner) → done (check)* with one narrated line using real counts; "Run again"; completion card routes to Products.
- **Edge cases:** zero sources selected disables Run; results narrate "demo dataset: modelled" so nobody mistakes it for scraped data.
- **Phase 3 upgrade:** replace timers with SSE/Realtime progress from a background job; per-phase "view details" drawers.

#### Products (`/app/products`) ✔
- **Layout:** tab strip with counts → filter row (search, category) → sortable table. Mobile hides score columns and keeps product + overall + stage.
- **Interactions:** sort by any score (aria-sort), rejected rows show the exact reason inline, approved items show a check.
- **Phase 2:** server-side pagination, saved views, column chooser, bulk approve/reject, keyboard row navigation (`j/k`, `Enter`).

#### Product detail (`/app/products/[id]`) ✔
- **Header:** art, stage badge, title, key facts, large `ScoreRing`, **Approve** and **Generate with AI**.
- **Tabs:** *Score* (radar + 7 driver cards) · *Supply & profit* (stats, price-split bar, variants, Phase-1 checklist) · *Market & demand* (5 channels, 5-yr curve, regional bars, ad stats) · *Audience & SEO* (persona, hook, copyable SEO fields, FAQ, keywords, JSON-LD) · *Media* (studio).
- **Interactions:** copy buttons on every field (hover/focus reveal), "Template preview vs Generated by Claude" provenance chip, regenerate.
- **A11y:** radar has `role="img"` + label; price-split has aria-label and `title` per segment; tabs are real `role="tab"`.

#### Media Studio ✔
- **Layout:** canvas preview (left, 1fr) + adjust panel (340px) + script card below.
- **Interactions:** 4 templates × 4 aspect ratios × 4 backgrounds; upload (PNG/JPG/WebP ≤ 12MB, type-checked); brightness/contrast/sharpen (pixel-level, so it works in Safari); watermark corner/center/tiled; PNG export. Video script switches TikTok/Reels/Shorts and copies.
- **Privacy:** all image processing is local — nothing is uploaded.

#### Scoring lab ✔
- **Layout:** weights (sliders, normalised % shown) → thresholds → hard rules → profit model; sticky **Live ranking** column.
- **Interactions:** drag a weight → ranking re-sorts instantly; presets; reset to spec; amber note when Viral weight is 0.
- **Phase 5:** "Compare to baseline" rank-change arrows, save named profiles, share profile with team.

#### Exports ✔
- Approved list → Shopify CSV (drafts) / JSON-LD / full JSON; preview of first CSV rows; checklist "before you import". Empty state offers "Include shortlisted".

#### Settings ✔
- Integration status cards (connected / not configured) read from `/api/health`; store domain + target market; export settings; reset local data (confirm). Phase 2 adds Team, API keys, Notifications.

#### Billing (Phase 6)
- Plan card, usage meters (scorings, AI generations, media), Stripe Customer Portal button, invoices. Soft-cap banner at 80%, hard-cap modal with upgrade at 100%. Never silently throttle.

#### Admin (Phase 5, staff only)
- Tables: workspaces, users, plan, last run, usage; job queue health (Trigger.dev), failed jobs with retry; feature flags; impersonation **read-only** with audit log; kill-switch for AI generation.

### 7.5 Interaction rules

- Optimistic UI for approve/unapprove; roll back with toast on failure.
- Anything > 1s shows progress; anything > 10s becomes a background job with a notification.
- Destructive actions confirm and describe the consequence ("Clears approvals and generated copy stored in this browser").
- Keyboard: `⌘K` palette ✔; `g d / g p / g s` navigation and `a` to approve (Phase 5).

---

## 8. Design System and Visual Direction

Rewritten 2026-12-01 for the Stockroom redesign (replaces "Glacier"). Source of truth: `web/src/app/globals.css`, `web/src/components/art/`, `web/src/components/ui/`.

### 8.1 Direction — "Stockroom"

- **Product.** Dropshippers connect their own suppliers, filter out risky products, score the rest with reasons, and export store-ready listings.
- **Character.** Sturdy, cheerful, exact.
- **World.** A well-run stockroom: kraft crates, steel shelving, packing tape, shipping labels, hi-vis orange.
- **Moments.** One illustrated piece of the stockroom per screen (shelves on the landing page, a conveyor on sync and pipeline, a scale in the scoring lab, a loading dock for integrations, a pallet meter for budgets, a parcel for exports). Everything around it stays quiet.
- **Signature.** The kraft stock tag (`SkuTag`), used only for product ids, SKUs and supplier names on products.

Chrome is paper and graphite with one accent. Colour lives in the art and in the four score bands.

### 8.2 Colour tokens

| Token | Light (day shift, default) | Dark (night shift) | Use |
|---|---|---|---|
| `--background` | `#f6f4f0` | `#161513` | Page |
| `--card` | `#ffffff` | `#1c1a18` | Surfaces |
| `--raised` | `#efece6` | `#262421` | Inputs, active rows, track fills |
| `--foreground` | `#1c1915` | `#efe9de` | Primary text; `ink` button fill |
| `--muted-foreground` | `#6f675c` | `#a39b8f` | Secondary text and icons |
| `--primary` | `#cf4510` safety orange (4.6:1 with white) | `#ff7a2e` with dark text | Primary action, selection, the one key figure |
| `--border` | ink at 9% | text at 8% | Hairlines |
| `--score-great/good/mid/low` | `#23804f` `#3c6898` `#a86a12` `#c83a30` | `#4cc38a` `#7fa8d9` `#e0a93b` `#e5534b` | Score bands only |
| Art palette | `--kraft*`, `--tape`, `--label`, `--steel*`, `--shelf`, `--hivis*`, `--pallet`, `--floor` | dimmed versions | Illustrations only |

No gradients between hues, no glows, no glass. Light is the default theme; the toggle switches to night shift.

### 8.3 Typography

| Role | Font | Notes |
|---|---|---|
| Interface and headlines | **Figtree** 400 / 500 (600 rare) | Hierarchy from size and colour, not weight |
| Figures and identifiers | **Geist Mono** | Scores, points, money, SKUs; always `tabular-nums` |

Scale: 12 meta · 13–14 secondary · 14–15 body · 16 wordmark · 28–32 page title · 56–72 landing headline. Sentence case everywhere: no uppercase tracked labels, no italic, no exclamation marks.

### 8.4 Spacing, radius, elevation

- 4px grid: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64.
- Radius: tags 4–6 · controls 8–10 · cards 14 · panels 18. Nested radius = outer − padding.
- Light: `--shadow-card` (1px, 5%) on cards, `--shadow-float` on popovers. Dark: surface steps and hairlines only.
- Sidebar 248px, header 56px, content capped at 1440px.

### 8.5 Components

| Component | Spec |
|---|---|
| **Button** | xs 28 · sm 32 · default 36 · lg 44px. Variants `default` (orange), `ink` (text colour fill), `outline`, `secondary`, `ghost`, `destructive`, `link`. Press scales to 0.98; named transitions only |
| **Inputs** | 36px, 10px radius, card fill, orange focus ring at 20% |
| **Card / `.surface`** | 14px radius, hairline, 20px padding |
| **ScorePill** | Mono figure with a band-coloured dot; never colour alone |
| **StageBadge** | Raised tag with a dot and the stage word |
| **SupplierBadge** | `SkuTag` with the supplier name from the registry (`@/lib/suppliers/registry`) |
| **ProductThumb / ProductArt** | Real supplier photo when one exists; otherwise a crate stamped with the category icon |
| **PageHeader** | Optional muted eyebrow, 28–32px title, optional small art |
| **EmptyState / StatusScreen** | A stockroom illustration, a plain title, one line, one action |
| **Funnel** | Kraft steps fading toward the track, the last step in the accent |

### 8.6 Illustrations (`web/src/components/art/`)

Drawn in SVG from shared primitives (`Crate`, `ShelfUnit`, `Pallet`, `Forklift`, `ShippingLabel`, `Barcode`), coloured only by theme variables so they follow both themes.

| Scene | Used for | Motion |
|---|---|---|
| `StockroomScene` | Landing, sign-in | Crates drop onto the shelves once |
| `ConveyorArt` | Supplier sync, pipeline | Belt and crates run only while a job runs |
| `ScaleArt` | Scoring | Needle swings to the score |
| `DockArt` | Integrations, onboarding | Doors roll up when a connection is live |
| `PalletMeterArt` | Usage and budgets | Crates stack up to the capacity line |
| `ParcelArt` | Exports | Parcels drop in once |
| `EmptyShelfArt` | Empty states | None |
| `LoadingStackArt` | `loading.tsx` | Crates stack while loading |
| `LostCrateArt`, `SpilledCratesArt` | 404, errors | None |

### 8.7 Motion

- One curve, `--ease` = `cubic-bezier(0.22, 1, 0.36, 1)`. Hover 120–180ms, menus 160–220ms, entrances 300–500ms.
- Motion must say something true: something is running, a value changed, content arrived. No floating, parallax, shimmer or bouncy springs.
- `prefers-reduced-motion` stops every illustration animation and transition (`globals.css`).

### 8.8 Accessibility checklist (WCAG 2.2 AA target)

- Text contrast ≥ 4.5:1 in both themes; the light primary was darkened to `#cf4510` for white text.
- Visible focus ring on every control; icon-only buttons carry `aria-label`.
- Illustrations are `aria-hidden` unless they carry meaning, then `role="img"` with a label.
- Score and stage never rely on colour alone.
- Every route has loading, error and not-found states.
