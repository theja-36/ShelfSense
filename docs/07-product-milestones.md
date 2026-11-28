# Arcatic Inventory — product milestones

Written 2026-11-27. Replaces the remaining S9 sessions. Milestone 1 was approved on 2026-11-27 and built; later milestones are **not** approved for coding.

## 1. Rules for every milestone

1. **Your own keys only (BYOK/BYOC).** Each workspace connects its own CJ, Anthropic and later supplier credentials in the product. There are no shared platform credentials.
2. **No real external calls** until the validation phase. Work runs against local mocks.
3. **Say where a fact came from.** Mock data and supplier behaviour are marked *recorded* (seen in a real answer), *documented* (from the supplier's documents) or *invented*.
4. **Unknown is not zero** and not a guess. A value the supplier did not give is shown, stored and exported as unknown.
5. **Edge cases do not block work** when a fallback or an "unknown" state is safe. A real recording is asked for only if a security or data-loss problem cannot be settled without it.
6. **A milestone is a finished piece of product:** database, engine, screens, tests, documents and a way to roll back. Each needs your approval before coding. Deploying needs its own approval.

## 2. What is known about CJ

Source: the two recordings in `cj-recordings/` (kept on this computer only); details in `06-phase3-review-and-sessions.md` §9.25.

| Behaviour | Status | What the product does |
|---|---|---|
| Sign-in, token renewal, category list, wrong key | Recorded | As built |
| Search, price filter, product details, "not found" (charged) | Recorded | As built |
| Category names in search | Recorded: only when asked for | Asked for |
| Stock in product details | Recorded: **absent** | Stock unknown |
| Newest-first ordering | Recorded: **does not work** | Results are "CJ catalog results" |
| Supplier name, delivery time | Recorded: absent from search | Unknown |
| Separate stock lookup | Documented, unverified | Not used |
| Listing-date and new-product search | Documented, unverified | Not used |
| Empty search result, rate limit, out of points | Documented, unverified | Cautious handling as built |
| Change alerts (webhooks) | Documented, unverified | Built against the mock |

Anthropic: no real request has been made. Everything about it is unverified.

## 3. Where the product stands

Built and tested against mocks: sign-up and login, workspaces and roles, invite links, CJ and Anthropic key connection with encrypted storage, sync queue and engine, catalog search and details, shortlist and tracking, saved and scheduled searches, points budget, pipeline and scoring, Claude drafts with approval, exports.

Main gaps:
- CJ is built into the database, engine and screens by name. A second supplier would mean changing all three. *(Milestone 1 removed this for the database and engine; screens still show one supplier.)*
- Two product worlds: Phase 2 demo data and the live CJ catalog sit side by side.
- Onboarding never asks you to connect anything. No password reset, account or workspace settings, notifications or admin screens.
- No plan or billing structure, error and loading pages, security headers, CI or web deployment setup.
- Shopify export writes **0** for unknown stock. *(Fixed in milestone 1.)*

## 4. Milestones

| # | Milestone | You can then |
|---|---|---|
| 1 | Supplier platform | Rely on one supplier-neutral catalog, with CJ plugged into it |
| 2 | Catalog, import and selection | Go from connected supplier to chosen products in one flow |
| 3 | AI workflow and budgets | Generate, edit, approve and use copy within a budget |
| 4 | Product experience | Onboard a new team without help |
| 5 | Admin and billing-ready | Run the service and add paid plans later |
| 6 | Deployment readiness | Put it on a server safely |
| 7 | Further integrations | Add the other integrations you choose |
| V | Live validation, then closed beta | Trust it with real accounts |

**1. Supplier platform.** Detailed in section 5.

**2. Catalog, import and selection.** One product world: signed-in screens use the real catalog, demo data stays on the public demo. Import flow from search to product details to shortlist to pipeline, with cost in points shown first. Bulk selection. Sync jobs with progress, cancel and retry. Isolation between workspaces tested for every table and action.
*Done when:* a new workspace with a mock supplier reaches an export without using a demo product, and one workspace cannot read or change another's data.

**3. AI workflow and budgets.** AI connected through the same connection system as suppliers. Draft, edit, approve, reject, with history. Bulk drafting with a total cost shown first. One usage view for supplier points and AI spend, with limits.
*Done when:* every exported AI text was approved by a named person, and no action can pass a budget limit.

**4. Product experience.** Onboarding that connects a supplier. Dashboard of what needs attention. Integrations, settings (account, password reset, workspace), team (roles, invites), in-app notifications. Empty, loading and error states, phone layout, accessibility.
*Done when:* a new person completes sign-up to first export in a browser test with no instructions, on desktop and phone sizes.

**5. Admin and billing-ready.** Plans, limits and usage metering with no payment taken. Admin screens for workspaces, engine health and failed jobs, with no access to anyone's keys. Audit log view. Account and workspace deletion.
*Done when:* limits are enforced from plan data and deletion removes data and stored keys.

**6. Deployment readiness.** Security headers, environment setup, CI, logs and health checks, backups and a restore rehearsal, runbooks, current README files.
*Done when:* a clean machine can be set up from the documents and every check runs with one command. No deployment.

**7. Further integrations.** Whichever you name by then (candidates in the early documents: a second supplier, market or demand data, direct Shopify publishing).

**V. Live validation, then closed beta.** The deferred checks with your own keys: CJ stock lookup, new-product search, limits and alerts; a real Claude draft and its cost; a test import into a real store. Then a hosted environment and a closed beta.

## 5. Milestone 1 — Supplier platform (for approval)

**Goal:** CJ becomes the first plug-in of a supplier system, on a catalog that does not depend on CJ.

### Included, in this order

**A. Safety corrections**
- Export: for unknown stock, no quantity is written and no stock tracking is claimed. The product imports as an unpublished draft, and the export screen lists the affected products and asks you to confirm. Shopify's published CSV rules are checked first; if they would still read a blank as zero, those columns are handled another way and you are told.
- Saved searches stop forcing the ordering that does not work. "Newest" and "Latest products" become "CJ catalog results". "New" means only "first seen by your workspace".
- The screen says that scheduled searches re-read CJ's results and may not find new listings.

**B. Supplier-neutral data**
- Catalog, variant, inventory, selection, tracking, pipeline and AI draft records identify a supplier and its product id instead of `cj_…` columns.
- Stock is stored as known or unknown, with where it came from and when.
- A supplier registry replaces the fixed list of two providers. Names in the database and engine that mean "any supplier" stop saying CJ.
- Existing local data is carried over, with a tested rollback.

**C. Supplier adapter**
- One contract: check credentials, renew access, search, product details, and optionally stock, change alerts and ordering.
- Each adapter declares what it can do and what each call costs. Screens and jobs follow that instead of asking "is this CJ?".
- CJ is moved behind the contract. Its key is still entered in the product and stored encrypted.

**D. Proof and tests**
- A made-up second supplier, used only in tests and never shown in the product, runs connect, search, details and pipeline.
- A contract test every adapter must pass.
- Mock data is labelled recorded, documented or invented; an unlabelled file fails the tests.
- Database tests for access and workspace isolation on the changed tables.

**E. Documents:** how to add a supplier, the data model, rollback.

### Done when
- No job or screen reads a CJ response field; only the CJ adapter does.
- The made-up supplier works with no change to jobs or database.
- No path shows, stores or exports unknown stock as zero.
- Nothing claims newest-first ordering.
- Local data survives the change, and rollback restores the previous structure.
- Database, web, engine, type, lint and build checks pass.

### Not included
Redesigning screens, a real second supplier, AI changes, deployment, any real CJ or Anthropic call.

### Size and risk
This is a large change: it renames things across the database, the engine and about 70 web files. It is done now because there is no production data yet. The existing tests and the rollback are the protection.

### One choice to confirm
Export of products with unknown stock. **Proposed:** export as drafts without stock tracking, after you confirm. A draft cannot sell until you publish it, so set stock first. If you import over a product already in your store, this could switch off its stock tracking; the screen will warn about that. **Alternative:** leave those products out until you type a quantity yourself. That is safer, but today it applies to every real CJ product.

## 6. Decisions for later (not needed to start)

| When | Question | Assumed unless you say otherwise |
|---|---|---|
| Milestone 4 | Email notifications need a sending account owned by the platform. Is that allowed under your keys rule? | In-app notifications only |
| Milestone 5 | Taking payments needs your own payment account. | Plan structure only, no processor |
| Milestone 7 | Which further integrations count as "planned"? | None beyond CJ and Anthropic until you name them |
