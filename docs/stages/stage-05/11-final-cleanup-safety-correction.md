# Stage 05-R2 — Final Database Test Cleanup Safety Correction

- **Date:** 2026-12-22
- **Branch:** `feature-testing` (HEAD `88478c6`, matching `origin/main` PR #4 merge; ahead `1` of `origin/feature-testing` `5b4432b`)
- **Status:** **READY FOR FINAL STAGE 05 APPROVAL** (no commit, push, merge, deployment, or Stage 06 work performed)
- **Scope:** Strictly `FIX-S5R2-01` and `FIX-S5R2-02` — zero production code, schema, migration (`0001`–`0005`), auth, RLS, readiness, frontend, worker, or dependency changes.

---

## 1. Findings & Root Causes

1. **`FIX-S5R2-01` — Fail-Open Playwright E2E Cleanup ([`tests/e2e/auth.spec.ts`](../../../tests/e2e/auth.spec.ts)):**
   - `test.beforeAll` created `pool` and `migPool` and verified both connected identities, but `test.afterAll` ran `DELETE FROM app.*` whenever `pool` was truthy — even if identity verification had failed.
   - `test.beforeAll` also lacked pool closure on partial setup failure before throwing.
2. **`FIX-S5R2-02` — Regression Test Duplication ([`apps/api/src/integration-cleanup.test.ts`](../../../apps/api/src/integration-cleanup.test.ts)):**
   - Previously, `runVerifiedLifecycle()` mirrored the real integration suites' cleanup pattern instead of executing shared logic actually used by the suites.

## 2. Applied Corrections

- Created [`tests/support/verified-test-db.ts`](../../../tests/support/verified-test-db.ts) exporting `createVerifiedTestDbGuard()` (zero runtime package imports; zero `dist/`, `tsconfig.json`, `vitest.config.ts`, or `package.json` changes):
  - `isVerified()` becomes `true` **only** after both runtime and migration connections pass `verifyIdentity(..., { requireRestricted: true })`.
  - Any error during pool creation or identity verification closes already-acquired pools immediately, skips all destructive SQL, and rethrows the original error verbatim.
  - `assertVerified()` blocks destructive setup/test hooks (`beforeEach`, E2E `beforeAll` deletes) unless verified.
  - `cleanup({ closeResources, destructiveCleanup })` always runs `closeResources` (e.g. stopping spawned `webProc`/`apiProc` or closing Fastify `app`), runs `destructiveCleanup` **only** when `isVerified() === true`, closes acquired pools once, and is idempotent across repeated invocations.
- Adopted `createVerifiedTestDbGuard()` across **all 7 real test suites**:
  - `tests/e2e/auth.spec.ts` (temp `outboxDir` removed safely even when DB verification fails; `readLatestOutboxLink` guards `outboxDir` initialization)
  - `apps/api/src/auth.integration.test.ts`
  - `apps/api/src/stage03r.integration.test.ts`
  - `apps/api/src/stage03r2.integration.test.ts`
  - `apps/api/src/resources.integration.test.ts`
  - `apps/api/src/organisation.integration.test.ts`
  - `packages/database/src/database.integration.test.ts` (`keepMigrationPool: true`; nested `DROP TABLE IF EXISTS` guarded by `dbGuard.isVerified()`)
- Rewrote [`apps/api/src/integration-cleanup.test.ts`](../../../apps/api/src/integration-cleanup.test.ts) (`7` tests) to import and exercise `createVerifiedTestDbGuard()` directly:
  1. Valid identities permit cleanup; repeated `cleanup()` is idempotent (no duplicate `DELETE` or pool/resource disposal).
  2. Runtime identity mismatch prevents destructive SQL, preserves error, and closes pools/resources.
  3. Migration identity mismatch prevents destructive SQL and closes both pools.
  4. Unexpected elevated privileges (`rolbypassrls: true`) prevent destructive SQL and close both pools.
  5. Partial pool creation failure closes already-acquired runtime pool and skips destructive SQL.
  6. `keepMigrationPool: true` retains migration pool until `cleanup()` and disposes both pools exactly once.
  7. Integration wiring assertion confirms all 7 real suites import `createVerifiedTestDbGuard` and invoke both `verifyAndAcquire(` and `cleanup(`.

## 3. Final Verification Results

- Targeted `apps/api/src/integration-cleanup.test.ts`: exit `0` — **`7/7` passed** (`23ms`).
- `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`): exit `0` — `0` lint warnings, `5/5` typechecks, **`15/15` unit files (`136/136` tests, `14.58s`)**, `5/5` builds (`apps/web` JS `276.55 kB` / `79.18 kB` gzip).
- `npm run test:coverage` (unit-only V8): exit `0` — `15/15` (`136/136`, `14.35s`); All files `47.76%` Stmts / `48.5%` Branch / `43.03%` Funcs / `48.7%` Lines (`organisation.ts`: `91.66%`, `resource-url.ts`: `91.66%`).
- `npm audit`: exit `0` (`found 0 vulnerabilities`).
- `npm run db:status` (`saved_resources_dev`): `0001`–`0005` applied, `pending: []`.
- `npm run db:status:test` (`saved_resources_test`): `0001`–`0005` applied, `pending: []`.
- `npm run test:integration` (PostgreSQL `18.6`): exit `0` — **`7/7` files, `52/52` tests passed** (`122.95s`).
- `npm run test:e2e` (Chromium `1260` + axe + nav contrast + renewal): exit `0` — **`1/1` passed** (`21.3s` test / `29.9s` total; Stage 03 screenshots restored).
- `git diff --check` & `git diff --cached --check`: exit `0`. Isolated PostgreSQL `18.6` stopped cleanly.

## 4. Known Limitations

- Remote GitHub Actions CI (`S5-67`) remains `NOT VERIFIED` until commit and push are authorised.
- POSIX Linux process-group checks remain covered on Linux GitHub Actions CI.
- Prior Stage 05 performance benchmarks and 5-run concurrency stress verification were not repeated because production repository/locking/migration files were untouched.
