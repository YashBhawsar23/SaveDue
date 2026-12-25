# 10 — Verification Report (Stage 08-R3 Final)

## 1. Environment

- **OS:** Windows (`win32`)
- **Node.js:** `v26.15.1` | **npm:** `11.21.3`
- **PostgreSQL (isolated local cluster):** `18.6` (`127.0.0.1:55432`; system port `5432` untouched)
- **Git branch / baseline:** `feature-testing` at `9000965`

## 2. Final Verification Results (Same Final Source State)

| Command / Gate                                                         | Exit | Exact Result                                                                                                     |
| ---------------------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------- |
| `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`) | `0`  | `28/28` unit files, **`248/248`** tests, `0` ESLint errors/warnings, `5` workspaces built                        |
| Clean checkout (`apps/worker/dist` absent) `engine.test.ts`            | `0`  | `1/1` file, **`20/20`** tests (`FIX-S8R3-02` TS-source child supervisor passed in `1365 ms`)                     |
| Repeat 1/5 – 5/5 (`jobs-deadline.test.ts` + `engine.test.ts`)          | `0`  | **5/5 consecutive runs `2/2` files, `27/27` tests PASSED**                                                       |
| `npx vitest run --coverage --testTimeout=15000`                        | `0`  | `28/28` files, **`248/248`** tests; `All files`: `61.13%` stmts, `57.15%` branch, `64.42%` funcs, `62.87%` lines |
| `npm run test:integration` (all 12 live PG 18.6 suites)                | `0`  | **`12/12` files, `69/69` tests PASSED** (incl. real PG 80 ms lock-deadline test)                                 |
| `npm run test:e2e` (Chromium Playwright + `axe-core`)                  | `0`  | **`4/4` tests passed** in `1.3m` (`121.79 kB` gzip web JS; tracked screenshots restored cleanly)                 |
| `node scripts/benchmark-queue.mjs` (100 / 1,000 jobs)                  | `0`  | Engine batch `159.7` / `187.3 jobs/sec`, `0` duplicate/stale invocations, RSS `81.4` / `136.8 MB`, `2` PG conns  |
| `npm audit`                                                            | `0`  | `found 0 vulnerabilities`                                                                                        |
| `git diff --check` & `git diff --cached --check`                       | `0`  | Clean                                                                                                            |
| `git diff --stat packages/database/migrations/`                        | —    | Empty (`0001`–`0008` unmodified byte-for-byte)                                                                   |
| `git diff --stat package-lock.json`                                    | —    | `1 insertion` only (original Stage 08 `@saved-resources/database` workspace link; zero new deps)                 |
| `node scripts/pg-local.mjs status`                                     | —    | `stopped` (`running: false`)                                                                                     |

_(Unchanged dependencies and migrations mean `npm ci` and clean-from-zero `0001`–`0008` migration verification from Stage 08-R remain applicable.)_

## 3. Unverified Items

- Remote Linux GitHub Actions CI (`S8-53`), pull-request CI, and post-merge CI on `main`.
- Hosted free-tier scheduler execution (e.g. Cloudflare Workers Cron Triggers) and Render/Neon cloud runtime behaviour.
