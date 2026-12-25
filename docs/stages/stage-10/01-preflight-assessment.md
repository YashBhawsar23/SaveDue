# Stage 10 — Preflight Assessment

- **Product:** SaveDue (`saved-resources`)
- **Repository:** `F:\saved-resources` (`https://github.com/YashBhawsar23/SaveDue`)
- **Branch:** `feature-testing`
- **Approved Baseline:** `origin/main` merge commit `6540d51` (PR #9; Stage 09 implementation `b4e9b48`, CI correction `3352dea`)
- **Runtime:** Node.js `26.15.1`, npm `11.21.3`, PostgreSQL `18.6` (local dev/test cluster via `scripts/pg-local.mjs`; system port `5432` untouched)
- **Budget Constraint:** `NFR-COST-001` — ₹0 / \$0 per month recurring infrastructure expenditure

## 1. Repository & Baseline Verification

Before implementing Stage 10:

1. `feature-testing` was fast-forwarded to approved Stage 09 `origin/main` merge commit `6540d51`.
2. Prior approved stages (01–09) and all remote CI runs for Stage 09 (push, PR #9, and post-merge `main`) are completed and passing.
3. Database migrations `0001` through `0010` are preserved byte-for-byte with zero modifications.
4. Pre-existing review archives in `F:\` (`saved-resources-stage-09-r-review.zip` and `saved-resources-stage-09-r2-review.zip`) are preserved intact.

## 2. Preserved Uncommitted Private-Beta Files

Pre-existing uncommitted private-beta deployment preparation work exists in the working tree and is strictly preserved outside Stage 10 scope:

- Modified: `.env.example`, `apps/api/src/app.ts`, `apps/api/src/config.ts`, `apps/api/src/email.ts`, `apps/web/vite.config.ts`, `package.json` (`db:migrate:prod` / `start` scripts), `scripts/review-archive.mjs` (`private-beta` flag branch).
- Untracked: `apps/api/src/beta-access.integration.test.ts`, `apps/api/src/private-beta.test.ts`, `apps/api/src/static-web.ts`, `docs/deployment/`, `render.yaml`, `scripts/db-migrate-prod.mjs`, `scripts/measure-prod-memory.mjs`.

To keep Stage 10 cleanly separable from private-beta work:

- All Stage 10 API endpoints are registered inside a dedicated module `apps/api/src/enrichment-routes.ts`, mounted from `apps/api/src/resources-routes.ts` — avoiding any edits to `apps/api/src/app.ts` or `apps/api/src/config.ts`.
- In `apps/web/vite.config.ts` (which has an unrelated pre-existing private-beta build hunk at lines 42–53), Stage 10 adds only `|ai` to the Vite dev-server `/api` proxy allowlist regex at line 60 so `/api/ai/preferences` keeps its `/api` prefix during local dev and Playwright E2E.
- Zero `AI_API_KEY` environment variables, AI configuration, or provider adapter code live inside `apps/api`; only `apps/worker` loads AI provider configuration and credentials.
- No new npm dependencies were installed; `package.json` (except pre-existing private-beta hunks) and `package-lock.json` remain unchanged from Stage 09.

## 3. Existing Foundation Reused

| Layer                         | Reused Capability                                                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Queue (`Stage 08`)            | `app.background_jobs`, fenced leases (`LeaseFence`), deadline budgets, capacity admission, retry/backoff, cleanup loop                              |
| Extraction (`Stage 09`)       | `app.resource_extractions` (`extracted_title`, `extracted_description`, `site_name`, `language`, `readable_text`, `final_url`, generation tracking) |
| Auth & Isolation (`Stage 03`) | Better Auth sessions, `requireVerifiedAuth`, `enforceOriginCheck`, `app.user_preferences`, PostgreSQL `FORCE ROW LEVEL SECURITY`                    |
| Resources (`Stage 04–05`)     | Optimistic concurrency (`version`), composite ownership FK `(user_id, resource_id)`, categories/tags matching                                       |
| Frontend (`Stage 06–07`)      | TanStack Query, `ConfirmDialog`, session generation checks, `PROTECTED_API_PREFIXES`, accessible design system                                      |
