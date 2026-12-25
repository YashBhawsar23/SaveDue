# 01 — Preflight Assessment (Stage 09)

## Repository & Environment State

- **Local repository:** `F:\saved-resources`
- **Remote:** `https://github.com/YashBhawsar23/SaveDue.git`
- **Starting baseline:** `feature-testing` fast-forwarded cleanly to approved Stage 08 `origin/main` merge commit **`bc0246a`** (PR #8, feature commit `e847096`).
- **Runtime:** Node.js `v26.15.1`, npm `11.21.3`, isolated local PostgreSQL `18.6` (`127.0.0.1:55432`; system port `5432` untouched).
- **Pre-existing uncommitted work preserved untouched:** Private-beta deployment prep files (`render.yaml`, `scripts/db-migrate-prod.mjs`, `scripts/measure-prod-memory.mjs`, `apps/api/src/{static-web,private-beta.test,beta-access.integration.test}.ts`, `docs/deployment/`, and unstaged hunks in `apps/api/src/{app,config,email,index}.ts`, `apps/web/vite.config.ts`, `.env.example`, `package.json`, `scripts/review-archive.mjs`).

## Reusable Infrastructure Identified

- Stage 04–07 `app.resources`, `resources-repo.ts`, `resources-routes.ts`, `validateAndNormalizeResourceUrl()`.
- Stage 08 `app.background_jobs`, `enqueueJob()`, `withDeadlineTransaction()`, `verifyLeaseOwnershipTx()`, `createJobHandlerRegistry()`, `TransientJobError` / `PermanentJobError`, `superviseWorkerRun()`.
- Stage 03 `app.rate_limits` (`checkAndIncrementRateLimit()`).
- Existing `tests/support/verified-test-db.ts` fail-closed database verification & cleanup guard.
- Existing `apps/web` design system (`Badge`, `Button`, `Alert`, `ConfirmDialog`, TanStack Query, `response-guards.ts`).

## Dependency Evaluation

- `linkedom@0.18.15` (ISC, Node `>=16`) initially pulled vulnerable `htmlparser2@10.1.0` → `domutils@3.2.2` (3 high advisories: GHSA-42h4-gpjh-8xhf, GHSA-qx47-vpjg-465w, GHSA-f3vc-4w2g-4762, GHSA-5pwf-qwq7-cwxj, GHSA-pvqx-4ghw-x6gp, GHSA-67qx-9g9r-35qr).
- `@mozilla/readability@0.6.0` (Apache-2.0, Node `>=14`, zero runtime deps).
- **Resolution:** Added top-level `"overrides": { "htmlparser2": "^12.0.0" }` in root `package.json` — removes 5 duplicate packages, dedupes onto `domutils@4.1.2`, and achieves **`0 vulnerabilities`** in `npm audit`.
