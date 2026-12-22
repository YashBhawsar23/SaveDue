# Stage 04-R2 — Database Readiness Deadline Race Correction

- **Date:** 2026-12-22
- **Branch:** `feature-testing` (fast-forwarded from `706b682` to `origin/main` `0833dc0` — PR #3 merge)
- **Scope:** Isolated fix in `packages/database/src/health.ts` + deterministic regression tests in `packages/database/src/database.test.ts` (zero schema, migration, dependency, or Stage 05 changes)

## 1. Confirmed Root Cause

In `packages/database/src/health.ts` (`waitForProbeWithTimeout()`):

1. The timer callback checked `if (Date.now() >= probe.deadline)` before setting `probe.expired = true`. When the timer fired while wall-clock `Date.now()` was `1 ms` short of the recorded deadline, callers received `{ ready: false, reason: "timeout" }` while `probe.expired` stayed `false`.
2. Reproduced locally pre-fix via controlled clock (`Date.now() = t0 + 59` on a `60 ms` timer):
   - Caller returned `{ ready: false, reason: "timeout" }`.
   - After `SELECT 1 AS ok` resolved, the probe executed: `BEGIN READ ONLY` → `SET LOCAL statement_timeout = 60` → `SELECT 1 AS ok` → `SELECT stage_version FROM app.foundation_metadata WHERE id = 1` → `COMMIT`.
3. Joining callers with shorter timeouts shared the same code path that could mutate `probe.expired`.
4. There was no post-metadata expiry check before executing `COMMIT`.

## 2. Implementation Correction ([`packages/database/src/health.ts`](../../../packages/database/src/health.ts))

- Switched deadline tracking from `Date.now()` to monotonic `performance.now()` (`deadlineMs: performance.now() + timeoutMs`).
- Separated **probe-owned deadline timer** (`isOwner = true`, stored on `activeProbe.ownerTimer`) from **joining-caller timeout** (`isOwner = false`):
  - When the underlying probe's own timer fires, `probe.expired = true` is set **unconditionally** without a second wall-clock comparison.
  - A shorter-timeout joining caller only resolves its own timeout response and **never** expires the shared probe.
  - `ownerTimer` is cleared in both `waitForProbeWithTimeout().finally()` and `probeWork.finally()`.
- Added `isProbeExpired(activeProbe)` checks after `SELECT stage_version FROM app.foundation_metadata WHERE id = 1` (preventing `COMMIT` when expired during metadata retrieval) and after `COMMIT` completes (`inTx = false` prevents unsafe duplicate `ROLLBACK`, while ensuring an expired probe is never reported as ready).
- Removed unused `ReadinessTimeoutError`.
- Preserved single-flight registration until cleanup completes, zero SQL after expired delayed acquisition, `BEGIN READ ONLY` + `SET LOCAL statement_timeout`, safe `ROLLBACK`, healthy client preservation, `release(true)` on uncertain state/errors, and graceful shutdown.

## 3. Regression Tests Added ([`packages/database/src/database.test.ts`](../../../packages/database/src/database.test.ts))

Original failing test preserved unchanged; added 4 deterministic regression tests (20 total in `database.test.ts`):

1. Owner timer fires while mocked `Date.now()` **and** `performance.now()` are `1 ms` short of deadline → skips metadata SQL and `COMMIT`, runs `ROLLBACK` exactly once, releases client once (`undefined`), next readiness call recovers `{ ready: true }`.
2. Short-timeout joining caller (`50 ms`) joining an active `500 ms` probe receives timeout without expiring the shared probe; owner completes cleanly with `COMMIT` and `{ ready: true }`.
3. Expiry during metadata retrieval skips `COMMIT`, executes `ROLLBACK` once, releases client once (`undefined`), recovers `{ ready: true }`.
4. Expiry after `COMMIT` has started returns timeout without executing unsafe `ROLLBACK`, denies replacement `connect()` while finishing, and releases client once (`undefined`).

All fake timers and clock spies are restored in `finally` blocks; zero arbitrary sleeps added.

## 4. Verification Results

- **Repeated targeted suite (`packages/database/src/database.test.ts`):** **`25/25` consecutive runs passed** (`20/20` tests each; `500/500` total executions).
- **`npm run check`** (`format:check`, `lint`, `typecheck`, `test`, `build`): exit `0` — `0` lint warnings, `5/5` typechecks, **`13/13` unit files (`115/115` tests)**, `5/5` builds.
- **`npm audit`:** exit `0` (`found 0 vulnerabilities`).
- **`npm run test:integration`** (isolated PostgreSQL `18.6`): exit `0` — **`6/6` files, `40/40` tests passed** (`78.54s`).
- **`npm run test:e2e`** (Chromium `1260` + axe + nav contrast + renewal): exit `0` — **`1/1` passed** (`19.8s` test / `26.2s` total).
- **`git diff --check`:** exit `0`. Isolated PostgreSQL `18.6` stopped cleanly.

## 5. Remaining Limitations

- Remote GitHub Actions workflow status for this fix cannot be verified from this host because `gh` CLI is not installed; inspect [GitHub Actions](https://github.com/YashBhawsar23/SaveDue/actions) after push.
- `main` merge remains gated on passing remote CI and explicit project-owner approval.
