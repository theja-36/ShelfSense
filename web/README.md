# Arcatic Inventory — web app

AI-assisted product research for CJ Dropshipping sellers: discover → hard-filter → verify → score (explainably) → persona → SEO → media → export.

## Run it

```bash
npm install
npm run dev          # http://localhost:3000
```

**BYOK:** there are no provider keys in this project. Workspace admins connect their own CJ / Anthropic accounts in Settings → Integrations (stored in Supabase Vault, read only by the sync engine). Without a CJ connection the app runs on a modelled **demo dataset** (66 products). Demo copy comes from a deterministic template generator. CJ products get factual copy, and a member can ask Claude (the workspace’s own key) for a draft that is exported only after someone approves it. All are labelled in the UI.

```bash
npm run build && npm start   # production build
npm run lint
```

## Accounts & database (Phase 2)

Supabase is optional. **Without** `NEXT_PUBLIC_SUPABASE_*` the app is the open local demo (no login, `localStorage`).
**With** it: `/app` requires sign-in, each user gets a workspace, and settings / approvals / generated copy / live CJ picks are stored in Postgres behind row-level security.

```bash
npm run db:start      # local Supabase (Docker). Ports are 54421 (API) / 54422 (DB) / 54423 (Studio) / 54424 (mail)
                      # so it can coexist with another Supabase project on the default 5432x ports.
# copy the printed API URL + publishable key into .env.local:
#   NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54421
#   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
npm run db:test       # pgTAP: tenant isolation (18) + grant audit (32) + connection custody (64)
npm run db:leak-check # canary credentials through the real write path; scans logs, dump, tables
npm run db:types      # regenerate src/lib/supabase/database.types.ts after a migration
npm run db:reset      # re-apply migrations from scratch
npm run db:stop
```

Flow: `/login` (password, create account, email link) → `/onboarding` (workspace, market, scoring preset) → `/app`. `/demo` enters a no-account demo (cookie `arcatic-demo`). Team invites are links created in Settings → Team (emailing them arrives with Resend in Phase 5).
No route spends a provider credential: `/api/ai/enrich` is template-only (it never reads a workspace’s Anthropic key), and the old server-side CJ route was removed.

## Suppliers
The screens read `src/lib/suppliers/registry.ts`; a test keeps it equal to the engine's adapters. CJ is the only supplier shipped. See `../docs/08-adding-a-supplier.md` and `../docs/09-data-model.md`.

## What is real vs. modelled

| Real | Modelled / not yet built |
|---|---|
| Scoring engine (`src/lib/scoring.ts`), hard filters, profit model, break-even ROAS | Marketplace, ad and trend numbers in the demo catalog (`src/lib/seed.ts`) |
| Persona / SEO / hook generation from templates via `src/app/api/ai/enrich` | Billing, background jobs, real data connectors (Phases 3–6 in `../docs`) |
| Secret custody (Supabase Vault, node-bound decrypt, tests + leak experiment) — see `supabase/` | Real marketplace / ads / trends connectors |
| Canvas Media Studio, Shopify CSV + JSON-LD export (CSV-injection safe) | Generative images / video |

## Map

```
src/lib/        types · scoring · seed · enrich (prompts, local generator) · export · store (zustand) · cloud-sync · workspace · supabase/*
supabase/       config.toml · migrations/ (schema + RLS) · tests/ (pgTAP)
src/app/        / (landing) · /app (dashboard, pipeline, products, products/[id], scoring, exports, settings) · api/{ai/enrich,health}
src/components/ app-shell · score · charts · media-studio · product-art · command-menu · ui/* (shadcn, Base UI primitives)
```

## Notes

- Next.js 16 / React 19 / Tailwind 4. Read `node_modules/next/dist/docs` before relying on older Next conventions.
- shadcn's current CLI generates Base UI components (`render` prop, not `asChild`). Its generated `cn` import was replaced with `clsx` + `tailwind-merge` in `src/lib/utils.ts`.
- Local/demo state lives in `localStorage` (`arcatic-inventory:v1`). In signed-in mode localStorage is never read or written, so one user's data cannot leak to the next person on the same browser.
- The demo is dated **2026-11-18** (`AS_OF_MONTH` in `scoring.ts`) so SSR and client render identical scores.
