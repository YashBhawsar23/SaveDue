# 10 — Verification Report (Stage 09 / Stage 09-R / Final Privacy Corrections)

## 1. Environment

- **OS:** Windows (`win32`)
- **Node.js:** `v26.15.1` | **npm:** `11.21.3`
- **PostgreSQL (isolated local cluster):** `18.6` (`127.0.0.1:55432`; system port `5432` untouched)
- **Git branch / baseline:** `feature-testing` at approved Stage 08 `origin/main` merge **`bc0246a`** (uncommitted private-beta deployment prep files preserved untouched)

## 2. Final Verification Results (Stage 09-R2 Working Tree)

| Command / Gate                                                           | Exit | Exact Result                                                                                                                                                           |
| ------------------------------------------------------------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Focused privacy regression tests (`fetcher.test.ts`, `stage09.test.tsx`) | `0`  | **`2/2` files, `12/12` tests PASSED** (`fetcher.test.ts`: `9/9`, `stage09.test.tsx`: `3/3`)                                                                            |
| `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`)   | `0`  | **`33/33` unit files, `273/273` tests**, `0` ESLint errors/warnings, `5` workspaces built (`apps/web/dist`: `432.85 kB` raw / `123.60 kB` gzip JS, `6.73 kB` gzip CSS) |
| `npm run test:integration` (all live PG 18.6 suites)                     | `0`  | **`14/14` suites, `76/76` tests PASSED**                                                                                                                               |
| `npm run test:e2e` (Playwright Chromium + `axe-core`)                    | `0`  | **`5/5` specs PASSED** (`auth.spec.ts`, `stage06.spec.ts` ×2, `stage07.spec.ts`, `stage09.spec.ts` in `1.6m`)                                                          |
| `npm audit --audit-level=low`                                            | `0`  | **`found 0 vulnerabilities`**                                                                                                                                          |
| `git diff --check`                                                       | `0`  | Clean (LF/CRLF Git notices only, zero whitespace errors)                                                                                                               |
| `git diff --cached --check`                                              | `0`  | Clean (nothing staged)                                                                                                                                                 |
| `git diff --stat packages/database/migrations/`                          | —    | Empty (`0001`–`0009` byte-for-byte unchanged; `0010` untouched during final privacy corrections)                                                                       |

## 3. Prior Completed Stage 09-R Evidence (Unchanged Scope)

| Check                                                                                                | Exit | Result                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh disposable DB `0001`–`0010` drill (`saved_resources_s9r_fresh`)                                | `0`  | **PASS** (`up`, `0010` `down`, `0010` re-`up`, `10` migrations, `admit_extraction_capacity` `prosecdef: true`, `consent_url_sha256` verified, temp DB dropped cleanly)     |
| `5×` consecutive high-risk unit repeat (`ip-policy`, `fetcher`, `parser`, `engine`, `jobs-deadline`) | `0`  | **5/5 runs, `43/43` each (`215/215` total)**                                                                                                                               |
| `5×` consecutive `stage09r.integration.test.ts`                                                      | `0`  | **5/5 runs, `4/4` each (`20/20` total)**                                                                                                                                   |
| Worker CLI (`smoke`, `inspect`, `batch`)                                                             | `0`  | All 3 modes passed                                                                                                                                                         |
| Sampled peak RSS & event-loop lag (`dist/extraction/parser.js`, `15 ms` interval)                    | `0`  | Normal warm `64.66 MB` / `456.2 ms`, `1 MiB` HTML `122.47 MB` peak (`95.84 MB` post) / `739.6 ms`, 600-deep nested `102.31 MB` / `481.1 ms`, 5× repeat `+0.29 MB` recovery |
| Frontend bundle leak check (`apps/web/dist/assets/*.js`)                                             | `0`  | `WEB_BUNDLE_LEAK_CHECK=CLEAN`                                                                                                                                              |

## 4. Note on Previously Reported Test Timeout

- In the previous Stage 09-R run, `apps/web/src/stage06r2.test.tsx` (`executes bulk category assign/clear...`) once hit Vitest's default `5,000 ms` timeout (`5,251 ms`) under parallel CPU load.
- No tests were disabled, retried, or globally timed out higher. In the final Stage 09-R2 run, the **standard unmodified `npm run check`** command passed cleanly (`33/33` files, `273/273` tests, exit code `0`).

## 5. Unverified Items / Remaining Limitations

- Remote Linux GitHub Actions CI (`S9-33`), pull-request CI, and post-merge CI on `main` (no commit/push authorized).
- Hosted free-tier runtime behavior (Render/Neon free tier).
- Live TLS/DNS/HTTP extraction against arbitrary public websites (automated tests intentionally use injected DNS/transport and controlled local HTTP/HTTPS TLS fixtures).
- Process-local host pacer (`createHostPacer`) coordinates within a single worker process only (no Redis under `NFR-COST-001`).
- `extractionStatus` is currently an API filter (`GET /api/resources?extractionStatus=...`) without a dedicated dropdown in `SearchFilterBar`.
