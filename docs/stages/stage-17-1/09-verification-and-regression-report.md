# Stage 17.1 — Verification and Regression Report

## 1. Automated Verification Results

| Check                                                 | Result   | Details                                                                                                              |
| ----------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------- |
| `npm run format:check`                                | **PASS** | Prettier clean across repository                                                                                     |
| `npm run lint`                                        | **PASS** | ESLint 0 errors, 0 warnings                                                                                          |
| `npm run typecheck`                                   | **PASS** | All 5 workspaces (`shared`, `database`, `api`, `web`, `worker`)                                                      |
| `npm run test` (unit + safety + web + worker)         | **PASS** | 54/54 files, 380/380 tests (fixed 2 initial failures below and re-verified)                                          |
| `npm run build`                                       | **PASS** | All workspaces compiled cleanly                                                                                      |
| `npm audit --audit-level=low`                         | **PASS** | 0 vulnerabilities                                                                                                    |
| `npm run db:bootstrap-roles` (×2 idempotency)         | **PASS** | Provisioned & updated `saved_resources_owner` and `saved_resources_test_owner` with 8 distinct passwords             |
| `npm run db:migrate` & `db:status`                    | **PASS** | `0001`–`0017`, `pending: []`                                                                                         |
| `npm run db:migrate:test` & `db:status:test`          | **PASS** | `0001`–`0017`, `pending: []`                                                                                         |
| `node scripts/verify-migration-history.mjs`           | **PASS** | Fresh `0001`–`0017`, `0017` down/up, `0016` forward-only refusal, `0014`–`0006` row preservation, quota backfill     |
| `owner.integration.test.ts` ×3 consecutive clean runs | **PASS** | 3/3 tests each (10.5s, 8.6s, 9.0s) — least-privilege ACLs, auth matrix, `429`, delete+recreate, 10k scale & EXPLAIN  |
| Full `npm run test:integration` (all 23 suites)       | **PASS** | **23/23 files, 123/123 tests** (241.69s)                                                                             |
| Full `npm run test:e2e` (all Playwright E2E + axe)    | **PASS** | **14/14 tests** (3.6m), including Stage 17.1 desktop + 320px mobile, 0 axe violations, 0 horizontal overflow         |
| Bundle leak scan (`apps/web/dist`)                    | **PASS** | 0 hits for owner IDs, emails, DB URLs, passwords, or role names                                                      |
| `git diff --check`                                    | **PASS** | Zero whitespace/conflict errors                                                                                      |
| Historical screenshots restored                       | **PASS** | Stages `03`, `06`, `07`, `13-1`, `16` restored; Stage `17-1` screenshots captured fresh with synthetic accounts only |

## 2. Defects Caught and Fixed During Self-Verification

1. **ESLint `react-hooks/set-state-in-effect` in `OwnerDashboardPage.tsx`:** Moved revocation latch (`purgeAndLatchRevoked`) out of `useEffect` into the async `queryFn` error path so there are zero cascading renders.
2. **TypeScript subpath import & Alert tone in `OwnerDashboardPage.tsx`:** Replaced unexported `@saved-resources/shared/owner` import with local `pageSize = 25` (keeping Zod out of the browser bundle) and switched `Alert` tone from `"danger"` to `"error"`.
3. **Concurrent `401` refetch storm in `OwnerDashboardPage.tsx`:** Caught by `stage17-1.test.tsx` (`clearAccount` called 74 times). Added `handleExpiryOnce` (`authExpiredRef` + `authExpired` state) so the first `401`/`409` disables both queries immediately and triggers redirect at most once.
4. **OpenAPI contract test (`apps/api/src/api.test.ts`):** Added `"Owner"` tag, `"/api/owner/overview"`, `"/api/owner/users"`, and negative leak assertions for `DATABASE_OWNER_URL`, `OWNER_USER_ID`, and `OWNER_EXPECTED_EMAIL`.
5. **Vite dev/preview proxy rewrite (`apps/web/vite.config.ts`):** Caught by real-browser Stage 17.1 E2E test — `owner` was missing from the `/api/*` proxy regex, causing `/api/owner/overview` to be rewritten to `/owner/overview` (`404`). Added `|owner` to the regex.
6. **Windows NTFS `DROP DATABASE` timeout (`scripts/verify-migration-history.mjs`):** Increased the disposable verification client's `query_timeout` from `15000` ms to `45000` ms after confirming `DROP DATABASE ... WITH (FORCE)` hit the 15s read timeout on NTFS teardown.
7. **Historical tip-migration tests (7 integration suites):** Updated `enrichment`, `extraction`, `notifications`, `reminders`, `search`, `stage17`, and `jobs` integration suites to roll back `0017`, assert `0016`'s forward-only refusal, and restore `0017` in a `finally` block (preventing `0017` rollback from revoking `saved_resources_test_owner` grants during later suites).
8. **Mobile email wrapping polish (`OwnerDashboardPage.tsx`):** Switched `break-all` to `[overflow-wrap:anywhere]` so emails wrap cleanly at hyphens/boundaries on 320px screens while still preventing overflow.
9. **E2E test setup (`tests/e2e/stage17-1.spec.ts`):** Seeded the non-ASCII synthetic email directly into `app.users` (Better Auth rejects non-ASCII local-parts on sign-up), cleared `app.rate_limits` before test sign-ups, and used `{ exact: true }` for the password input locator.

## 3. Screenshots Captured (Synthetic Accounts Only)

- `docs/stages/stage-17-1/screenshots/owner-overview-desktop.png` (1280×800)
- `docs/stages/stage-17-1/screenshots/owner-overview-mobile-320.png` (320×740)

Both screenshots were visually inspected and confirm clear layout, badge contrast, privacy boundary disclosure, UTC timestamps, graceful email wrapping, and zero horizontal overflow.
