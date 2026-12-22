# Verification report · Windows, 22 December 2026

## Preflight

Git fetch origin and git merge --ff-only 88478c6 exited 0. Node --version v26.15.1, npm --version 11.21.3 and postgres.exe --version 18.6 succeeded. Stopped the previously launched project dev tree. npm ci installed 389 packages, audited 401 and exited 0. npm warned about esbuild's install-script approval status. No global installation or dependency changes. Baseline npm run check, npm run test:coverage, npm run db:status, npm run db:status:test, npm run test:integration, npm run test:e2e, npm run dev:worker and npm audit each exited 0. 115 unit, 40 live, one browser passed. No reported vulnerabilities. Both targets began at 0004.

## Stage 05

All final commands below exited 0. Report 09 records the two earlier failing runs and fixes. The npm ci install remained in place because both manifests and lockfile were unchanged.

| Command                                            | Observed outcome                                                                                                                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm run db:local:start                             | Existing project cluster running on 127.0.0.1 port 55432                                                                                                                                    |
| npm run db:migrate and npm run db:status           | saved_resources_dev applied 0005, five migrations, zero pending                                                                                                                             |
| npm run db:migrate:test and npm run db:status:test | saved_resources_test applied 0005, repeat up idempotent, zero pending                                                                                                                       |
| npm run check                                      | 97.60 s. Executes npm run format:check, npm run lint, npm run typecheck, npm test and npm run build with short-circuit failure. Each succeeded. No lint warnings or errors.                 |
| npm test inside check                              | 14 files, 129 passed, 0 failed, 14.44 s                                                                                                                                                     |
| npm run test:coverage                              | 129 passed, 0 failed, 17.06 s test duration                                                                                                                                                 |
| npm run build inside check                         | TypeScript shared, database, API and worker succeeded. Vite 8.4.5 transformed 28 modules in 382 ms. HTML 0.64 kB, CSS 18.23 kB and JS 276.55 kB. Gzip 0.39, 4.37 and 79.18 kB respectively. |
| npm run test:integration                           | 7 files, 49 passed, 0 failed, 119.91 s test duration. Includes original lock timeout regression.                                                                                            |
| npm run test:e2e                                   | One Chromium authentication, isolation, responsiveness and axe journey passed in 25.2 s. NO_COLOR warning only. Restored seven generated Stage 03 screenshots.                              |
| npm run dev:worker                                 | Smoke completed with no queue and zero jobs, 6.43 s including build                                                                                                                         |
| npm audit                                          | Zero vulnerabilities reported                                                                                                                                                               |
| git diff --check and git diff --cached --check     | Both clean                                                                                                                                                                                  |

Vitest reported no skipped tests. Platform-specific Linux process groups still require Linux CI. The Windows launcher suite ran under the repository's existing platform conditions. No CI workflow or timeout changes.

V8 unit coverage across configured workspaces was 47.63% statements, 48.41% branches, 43.03% functions and 48.56% lines. Shared organisation validation reached 91.66% statements. This report excludes live integration and browser runs. Repository SQL, RLS, contention and account cascade paths have little or no unit instrumentation. Live tests exercise them directly. No combined coverage percentage is inferred.

Additional command run five times before and five times after the owner SQL correction, each against the isolated test role, with verbose test-only query plans:

```
node_modules\.bin\vitest.cmd run --config vitest.integration.config.ts organisation.integration.test.ts --silent=false --reporter=verbose
```

All repetitions exited 0 and passed eight tests each. Post-fix durations were 14.24, 13.99, 13.64, 13.70 and 13.47 seconds. EXPLAIN execution times were 0.450, 0.422, 0.374, 0.376 and 0.496 ms. The first post-fix plan used ix_resources_user_created_id and scanned only 26 resource rows. See 08 for an earlier plan on the same fixture.

npm run db:local:stop exited 0. Only the isolated cluster was stopped. No remote checks run. Archive path, size, entry count and checksum are provided externally to keep the hash reproducible for the delivered file.

## Stage 05-R Remediation Reverification (22 December 2026)

See [`10-independent-review-remediation.md`](10-independent-review-remediation.md) for full details of `FIX-S5R-01`–`FIX-S5R-05` and two additional minor logging fixes.

| Command                                 | Stage 05-R observed outcome                                                                                                                                 |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run db:status` & `db:status:test`  | Both targets applied `0001`–`0005`, `pending: []`                                                                                                           |
| Targeted `organisation.integration`     | `11/11` passed (`21.44s`); `EXPLAIN` `Execution Time: 0.361 ms`, `Buffers: shared hit=188`                                                                  |
| `npm run check`                         | exit `0` — `format:check`, `lint` (`0` warnings), `5/5` typechecks, **`15/15` unit files (`134/134` tests, `11.75s`)**, `5/5` builds (`276.55 kB` JS)       |
| `npm run test:coverage` (unit-only V8)  | `134/134` (`13.18s`); All files `47.76%` Stmts / `48.5%` Branch / `43.03%` Funcs / `48.7%` Lines (`organisation.ts`: `91.66%`, `resource-url.ts`: `91.66%`) |
| `npm audit`                             | exit `0` (`found 0 vulnerabilities`)                                                                                                                        |
| `npm run test:integration`              | exit `0` — **`7/7` files, `52/52` tests passed** (`106.17s`)                                                                                                |
| `npm run test:e2e`                      | exit `0` — **`1/1` passed** (`19.6s` test / `26.1s` total); Stage 03 screenshots restored                                                                   |
| `npm run dev:worker`                    | exit `0` (`worker.smoke_complete`, `processedJobs: 0`)                                                                                                      |
| `git diff --check` / `--cached --check` | Both exit `0`; isolated PG `18.6` stopped cleanly                                                                                                           |

## Stage 05-R2 Final Cleanup Safety Reverification (22 December 2026)

See [`11-final-cleanup-safety-correction.md`](11-final-cleanup-safety-correction.md) for `FIX-S5R2-01` and `FIX-S5R2-02` (shared `tests/support/verified-test-db.ts` adopted across all 6 Vitest integration suites and `tests/e2e/auth.spec.ts`).

| Command                                 | Stage 05-R2 observed outcome                                                                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Targeted `integration-cleanup.test.ts`  | exit `0` — **`7/7` passed** (`23ms`) exercising real `createVerifiedTestDbGuard()`                                                                    |
| `npm run check`                         | exit `0` — `format:check`, `lint` (`0` warnings), `5/5` typechecks, **`15/15` unit files (`136/136` tests, `14.58s`)**, `5/5` builds (`276.55 kB` JS) |
| `npm run test:coverage` (unit-only V8)  | `136/136` (`14.35s`); All files `47.76%` Stmts / `48.5%` Branch / `43.03%` Funcs / `48.7%` Lines                                                      |
| `npm audit`                             | exit `0` (`found 0 vulnerabilities`)                                                                                                                  |
| `npm run db:status` & `db:status:test`  | Both targets applied `0001`–`0005`, `pending: []`                                                                                                     |
| `npm run test:integration`              | exit `0` — **`7/7` files, `52/52` tests passed** (`122.95s`)                                                                                          |
| `npm run test:e2e`                      | exit `0` — **`1/1` passed** (`21.3s` test / `29.9s` total); Stage 03 screenshots restored                                                             |
| `git diff --check` / `--cached --check` | Both exit `0`; isolated PG `18.6` stopped cleanly                                                                                                     |
