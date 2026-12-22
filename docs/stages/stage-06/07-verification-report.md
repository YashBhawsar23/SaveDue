# Stage 06 / 06-R / 06-R2 / 06-R3 — Verification Report

## 1. Environment & Baseline

- **Branch:** `feature-testing` (based on approved `origin/main` `50108da`, PR #5 merge of Stage 05 `0c180a7`)
- **Node.js:** `v26.15.1` · **npm:** `11.21.3` · **PostgreSQL:** `18.6` (isolated `.local/pgdata` on `127.0.0.1:55432`, all 5 local DB credentials rotated in Stage 06-R3)
- **Migrations (`saved_resources_dev` and `saved_resources_test`):** `0001`–`0005` applied, `pending: []` (unchanged).
- **Runtime dependency added:** `@tanstack/react-query@5.108.9` (MIT) — zero new dependencies in Stage 06-R, 06-R2, or 06-R3.

## 2. Final Verification Results (Stage 06-R3)

| Gate                                    | Command                                                                                          | Exit | Observed Result                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------- |
| Clean install                           | `npm ci`                                                                                         | `0`  | `391` packages added, `0` vulnerabilities (pre-existing `esbuild@0.28.2` `allowScripts` notice)                                 |
| Formatting                              | `npm run format:check`                                                                           | `0`  | All matched files use Prettier code style                                                                                       |
| Lint                                    | `npm run lint`                                                                                   | `0`  | **0 errors, 0 warnings**                                                                                                        |
| Typecheck                               | `npm run typecheck`                                                                              | `0`  | 5/5 workspaces (`shared`, `database`, `api`, `web`, `worker`)                                                                   |
| Unit & component tests                  | `npm run test`                                                                                   | `0`  | **20/20 files, 175/175 tests** passed (incl. `review-archive.test.ts` 5/5, `stage06r3.test.tsx` 2/2)                            |
| Coverage                                | `npm run test:coverage`                                                                          | `0`  | **20/20 files, 175/175 tests** passed (V8 coverage emitted)                                                                     |
| Production build                        | `npm run build`                                                                                  | `0`  | 5/5 workspaces built cleanly (`index-BL6Vuxcy.js` `461.26 kB` / `123.80 kB` gzip; CSS `28.26 kB` / `6.22 kB` gzip)              |
| Dependency audit                        | `npm audit`                                                                                      | `0`  | **0 vulnerabilities**                                                                                                           |
| Worker smoke lifecycle                  | `npm run dev:worker`                                                                             | `0`  | `worker.stopped`, `status: "completed"`                                                                                         |
| DB migration status (dev & test)        | `npm run db:status`, `npm run db:status:test`                                                    | `0`  | `0001`–`0005` applied, `pending: []` (with rotated credentials)                                                                 |
| PostgreSQL integration suite            | `npm run test:integration`                                                                       | `0`  | **8/8 files, 54/54 tests** passed (with rotated credentials)                                                                    |
| Playwright E2E suite                    | `npm run test:e2e`                                                                               | `0`  | **3/3 passed**: `auth.spec.ts` (`20.9s`), `stage06.spec.ts` main (`26.5s`) + R2 (`7.5s`); Stage 03 screenshots restored cleanly |
| Credential rotation                     | Guarded local rotation on `127.0.0.1:55432`                                                      | `0`  | All 5 old rejected (`28P01`), all 5 new accepted, data & RLS snapshots preserved                                                |
| Safe archive build & independent verify | `node scripts/review-archive.mjs build/verify`                                                   | `0`  | `F:\saved-resources-stage-06-r3-clean-review.zip` — zero forbidden entries, zero secret hits, CRC pass                          |
| Diff hygiene & migrations               | `git diff --check`, `git diff --cached --check`, `git diff --stat packages/database/migrations/` | `0`  | Clean; zero migration edits                                                                                                     |

## 3. Historical Note on Prior Archives

- `F:\saved-resources-stage-06-r2-review.zip` was found during independent review to contain `.env.admin` due to an incomplete hardcoded exclusion list in the ad-hoc Stage 06-R2 packaging script. That archive is **superseded and unsafe** and must be securely removed/quarantined by the project owner. All 5 exposed local DB credentials have been rotated; see [12-final-security-handover-and-verification.md](12-final-security-handover-and-verification.md).
- All 15 earlier archives (`stage-01` through `stage-06-r`) and Git history were verified free of `.env*` leaks.

## 4. Production Web Bundle Progression

| Asset        | Stage 06                        | Stage 06-R                     | Stage 06-R2                    | Stage 06-R3                    |
| ------------ | ------------------------------- | ------------------------------ | ------------------------------ | ------------------------------ |
| `index.html` | `0.65 kB` (`0.39 kB` gzip)      | `0.65 kB` (`0.39 kB` gzip)     | `0.65 kB` (`0.39 kB` gzip)     | `0.65 kB` (`0.39 kB` gzip)     |
| CSS          | `28,386 B` (`~6.16 kB` gzip)    | `28,243 B` (`6.22 kB` gzip)    | `28,267 B` (`6.22 kB` gzip)    | `28,267 B` (`6.22 kB` gzip)    |
| JS           | `428,895 B` (`~114.55 kB` gzip) | `457,214 B` (`122.72 kB` gzip) | `461,265 B` (`123.80 kB` gzip) | `461,265 B` (`123.80 kB` gzip) |

## 5. Unverified Items

- **Remote GitHub Actions Linux CI (`S6-65`)**: `NOT VERIFIED` (pending authorised commit/push).
