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

### 8.1 Direction — "Glacier"

**Brand personality:** precise, calm, quietly confident — a scientist's instrument panel with warmth, not a crypto dashboard. Arctic metaphor: *clarity under pressure, sorting signal from noise.*

**How it avoids the generic-AI look**

1. **Serif display accent** (Instrument Serif, italic for emphasis) against a neutral grotesque — no purple-gradient-on-black cliché; the aurora gradient is used *only* for one hero glow, one CTA card and the logo mark.
2. **Numbers are the hero.** Tabular numerals, big score rings, mono for SKUs; chrome stays quiet.
3. **Colour means something:** the only saturated colours are the four score bands (mint / cyan / amber / rose). Everything else is ink and ice.
4. **Honest empty/low-confidence states** instead of fake polish.

**Layout style:** left rail + glass top bar; 1400px max content width; 24–32px page gutters; cards on a 1px border with a faint inner highlight (no heavy drop shadows).

### 8.2 Colour tokens (as implemented in `globals.css`, OKLCH)

| Token | Light | Dark | Use |
|---|---|---|---|
| `--background` | `oklch(.985 .006 230)` frost | `oklch(.15 .028 258)` deep ink | Page |
| `--card` | `oklch(1 0 0)` | `oklch(.19 .03 258)` | Surfaces |
| `--foreground` | `oklch(.2 .03 255)` | `oklch(.96 .01 230)` | Text |
| `--muted-foreground` | `oklch(.5 .03 250)` | `oklch(.72 .03 240)` | Secondary text (≥ 4.5:1) |
| `--primary` | `oklch(.52 .13 228)` glacier blue | `oklch(.84 .12 205)` ice cyan | Actions, focus, active nav |
| `--border` | `oklch(.9 .015 240)` | `oklch(1 0 0 / 8%)` | Hairlines |
| `--score-great` | `oklch(.6 .15 160)` | `oklch(.82 .17 160)` | ≥ 80 |
| `--score-good` | `oklch(.58 .12 225)` | `oklch(.82 .12 215)` | 70–79 |
| `--score-mid` | `oklch(.7 .15 75)` | `oklch(.83 .15 82)` | 55–69 |
| `--score-low` | `oklch(.6 .2 20)` | `oklch(.72 .17 20)` | < 55 / rejected |
| `--aurora` | cyan → violet → mint gradient | same, lighter | Rare accent only |

Dark is the default (`next-themes`, `defaultTheme="dark"`, system-aware, toggle in top bar ✔).

### 8.3 Typography

| Role | Font | Notes |
|---|---|---|
| UI | **Geist** (variable) | Body 14–15px / 1.5 |
| Display | **Instrument Serif** (regular + italic) | Page titles, big numbers, marketing headlines; `letter-spacing:-0.01em` |
| Data | **Geist Mono** | SKUs, JSON, CSV, code |

**Scale:** 11 (meta) · 12 (caption) · 13–14 (body) · 16 (lead) · 20 · 24 · 30 (h2 app) · 36–40 (h1 app, serif) · 48–72 (marketing, serif). Numerals use `tabular-nums` everywhere numbers align.

### 8.4 Spacing, radius, elevation, borders

- **Spacing:** 4px base — 4, 8, 12, 16, 20, 24, 32, 48, 64, 80.
- **Radius:** `--radius: 0.75rem`; derived sm 0.6× · md 0.8× · lg 1× · xl 1.4× (cards) · 2xl 1.8× (hero card) · full (pills, rings).
- **Elevation:** `--shadow-card` = 1px top inner highlight + a soft, wide, low-opacity drop. Popovers/modals use the popover surface + 1px border; no stacked shadows.
- **Borders:** 1px `--border`; focus ring 3px `--ring` at 50% opacity (WCAG 2.2 focus appearance).
- **Glass:** `backdrop-blur(14px) saturate(1.2)` on top bar and the hero funnel card only.

### 8.5 Components (shadcn/ui on Base UI primitives, owned in `src/components/ui`)

| Component | Spec |
|---|---|
| **Button** | 4 sizes (xs 24 / sm 28 / md 32 / lg 36px), variants *default* (primary), *outline*, *secondary*, *ghost*, *destructive*, *link*; press = 1px down; icons 16px at 4px gap |
| **Input / Select / Textarea / Slider / Switch** | 32px height, 1px border, ring on focus, error state = destructive border + `aria-invalid` |
| **Card (`.surface`)** | 12–20px radius, 1px border, inner highlight, 16–24px padding |
| **Table** | Sticky header, 12px uppercase labels optional, row hover tint, sortable headers with `aria-sort`, horizontal scroll container < 1024px |
| **Tabs** | Pill segmented control; wraps (`h-auto!`) on narrow screens |
| **Dialog / Sheet / Command** | Base UI portal, focus trap, ESC, `aria-labelledby` required; sheet used for mobile nav |
| **Toast (Sonner)** | Bottom-right, one-line, success/info/error icons |
| **ScoreRing** | SVG circle, stroke 4–7px, colour by band, animates 900ms, `role="img"` with label |
| **ScorePill / StageBadge** | Tinted background `color-mix(… 14%)`, never colour-only: always numeric/word |
| **Funnel** | Bars scale to first step; each bar shows value and % drop |
| **Empty state** | 48px icon disc, h3, ≤ 2 lines, one primary action |
| **KPI card** | Label + icon, serif 36–40px value with count-up, hint line |

### 8.4 Dashboards & data viz rules

- One accent per chart; semantic colours only for score bands.
- Direct labels over legends; every chart has a numeric equivalent.
- Histogram bins = 10 points; funnel steps always monotonic; radar uses the 7 short codes (TRD/VIR/HOK/PRF/CMP/SAT/LOG).

### 8.6 Motion principles

| Principle | Rule |
|---|---|
| **Purposeful** | Motion explains cause/effect (a phase completing, a score changing) — not decoration |
| **Durations** | 120–180ms micro (hover/press) · 250–400ms layout/enter · 800–900ms data reveal · ≥ 6s ambient |
| **Easing** | `cubic-bezier(.22,1,.36,1)` (out-expo-ish) for entrances; springs (stiffness 500, damping 40) for the nav pill ✔ |
| **Stagger** | 60–80ms between siblings, max 6 items |
| **Reduced motion** | Every animation checks `useReducedMotion()` / `prefers-reduced-motion`; data still appears, instantly ✔ |
| **Performance** | Animate `transform`/`opacity`; SVG `stroke-dashoffset` for rings; no layout-thrashing animations |

**Library choices:** **Motion** (`motion/react`) for everything above ✔. **GSAP** only if you need timeline-driven scroll storytelling (marketing site) — now free incl. plugins under its Standard "No Charge" license, but restricted for no-code animation tools. **Lenis** for smooth scroll on the landing page only. **Auto-Animate** for list add/remove (e.g. approvals). Avoid 3D (react-three-fiber) unless the landing hero genuinely needs it — it's a heavy dependency.

### 8.7 Micro-interactions catalogue

1. Nav pill glides between items (shared `layoutId`) ✔
2. Score rings sweep to value ✔; funnel bars grow ✔; KPI count-up ✔
3. Phase dots morph *icon → spinner → check* ✔
4. Copy buttons appear on hover/focus; toast confirms ✔
5. Approve button flips label/variant with a check ✔
6. Slider drag re-ranks list live (no debounce needed) ✔
7. Tab content cross-fades (120ms) — Phase 5 polish
8. Confetti-free success: a calm green completion banner with the numbers ✔ (delight through clarity, not gimmicks)

### 8.8 Accessibility checklist (WCAG 2.2 AA target)

- Contrast ≥ 4.5:1 text, ≥ 3:1 UI; verified for both themes in token design.
- Visible focus on every interactive element; no focus traps except modals.
- All icon-only buttons have `aria-label` ✔; charts have text equivalents.
- Respect `prefers-reduced-motion` ✔; no auto-playing media.
- Forms: associated labels, `aria-invalid`, error summary, 24×24px minimum target (WCAG 2.2).
- Test with VoiceOver + keyboard-only pass before each phase demo (checklist in `04`).

### 8.9 Iconography & illustration

- **Icons:** Lucide (ISC) at 16/20px, 1.5px stroke, inherits `currentColor`.
- **Product art:** generated gradient tiles + category glyph (never real photos until the user uploads) ✔.
- **Illustration:** none in-app; marketing uses the live product UI as the illustration (funnel, rings) — more credible than stock art.
- **Logo:** hexagonal ice-crystal "A" with aurora stroke ✔ (`components/brand.tsx`).
