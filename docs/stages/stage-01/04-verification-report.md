# Stage 01 — Verification Report

- **Date:** 2026-12-21
- **Environment:** Windows 10 (`Microsoft Windows NT 10.0.19045.0`), PowerShell `5.1.19041.6456`, Node.js `v22.14.0`, npm `10.9.2`
- **Repository:** `F:\saved-resources`

---

## 1. Command Execution Summary

| Check                | Command                             | Exit | Result   | Evidence / Key Output                                                                                                                                                                                                            |
| -------------------- | ----------------------------------- | ---- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reproducible install | `npm ci`                            | `0`  | **PASS** | `added 311 packages, and audited 322 packages in 43s`, `found 0 vulnerabilities`. Warnings: `EBADENGINE` on `hashery@3.0.6` / `hookified@3.3.0` (`>=22.18`), deprecated `whatwg-encoding@3.1.1` (transitive via `jsdom@26.1.0`). |
| Formatting check     | `npm run format:check`              | `0`  | **PASS** | `All matched files use Prettier code style!`                                                                                                                                                                                     |
| Linting              | `npm run lint`                      | `0`  | **PASS** | Zero errors, zero warnings.                                                                                                                                                                                                      |
| Type checking        | `npm run typecheck`                 | `0`  | **PASS** | Passed for `shared` (build + check), `api`, `web`, and `worker`.                                                                                                                                                                 |
| Automated tests      | `npm run test`                      | `0`  | **PASS** | `4 passed (4)` test files, `16 passed (16)` tests (`shared`: 3, `worker`: 4, `api`: 6, `web`: 3). Zero deprecation warnings.                                                                                                     |
| Coverage run         | `npm run test:coverage`             | `0`  | **PASS** | `All files`: **92.18%** Stmts, **75%** Branch, **84.21%** Funcs, **92.18%** Lines.                                                                                                                                               |
| Production build     | `npm run build`                     | `0`  | **PASS** | `shared`, `api`, `worker` compiled via `tsc`; `web` built via Vite 8 (`18 modules`, `index.html 0.61 kB`, `index.css 10.52 kB`, `index.js 222.62 kB` / `69.47 kB` gzip).                                                         |
| Full check pipeline  | `npm run check`                     | `0`  | **PASS** | All five non-mutating gates (`format:check`, `lint`, `typecheck`, `test`, `build`) passed sequentially.                                                                                                                          |
| Web bundle hygiene   | Inspect `apps/web/dist/assets/*.js` | `0`  | **PASS** | `Bundle=index-DIaT422I.js Bytes=222624 ContainsZod=False`.                                                                                                                                                                       |
| Dependency audit     | `npm audit`                         | `0`  | **PASS** | `found 0 vulnerabilities`.                                                                                                                                                                                                       |

## 2. Live Runtime Smoke Tests

| Check                                                          | Result   | Evidence                                                                                                                                  |
| -------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Worker smoke mode (`node apps/worker/dist/index.js`)           | **PASS** | Exit `0`; JSON logs emitted `worker.starting`, `worker.smoke_complete` (`queueConfigured: false`, `processedJobs: 0`), `worker.stopped`.  |
| Worker invalid config (`WORKER_MODE=SECRET_BAD_MODE`)          | **PASS** | Exit `1`; error logged `Invalid worker configuration: WORKER_MODE: Invalid input: expected "smoke"` (raw secret value not echoed).        |
| API invalid config (`API_PORT=SECRET_BAD_PORT`)                | **PASS** | Exit `1`; error logged `Invalid API configuration: API_PORT: Invalid input: expected number, received NaN` (raw secret value not echoed). |
| Live API `GET http://127.0.0.1:3001/health`                    | **PASS** | HTTP `200`, `Content-Type: application/json; charset=utf-8`, body `{"status":"ok","service":"api"}`.                                      |
| Live API unknown route `GET http://127.0.0.1:3001/nonexistent` | **PASS** | HTTP `404`.                                                                                                                               |
| Live Vite frontend `GET http://127.0.0.1:5173/`                | **PASS** | HTTP `200`, HTML `<title>Saved Resources — Engineering Foundation</title>` present.                                                       |
| Live Vite proxy `GET http://127.0.0.1:5173/api/health`         | **PASS** | HTTP `200`, body `{"status":"ok","service":"api"}`.                                                                                       |

> Note: PowerShell 5.1 `Invoke-WebRequest` displayed the UTF-8 em-dash `—` in `<title>` using the console's legacy Windows-1252 codepage (`â€”`); the source file `apps/web/index.html` is valid UTF-8.

## 3. Coverage Details (`@vitest/coverage-v8`)

| File                               | % Stmts | % Branch | % Funcs | % Lines | Uncovered Lines |
| ---------------------------------- | ------- | -------- | ------- | ------- | --------------- |
| `All files`                        | 92.18   | 75.00    | 84.21   | 92.18   | —               |
| `apps/api/src/app.ts`              | 92.85   | 41.17    | 100.00  | 92.85   | 66              |
| `apps/api/src/config.ts`           | 100.00  | 100.00   | 100.00  | 100.00  | —               |
| `apps/web/src/App.tsx`             | 100.00  | 100.00   | 100.00  | 100.00  | —               |
| `apps/web/src/config.ts`           | 90.00   | 100.00   | 50.00   | 90.00   | 30              |
| `apps/worker/src/config.ts`        | 100.00  | 100.00   | 100.00  | 100.00  | —               |
| `apps/worker/src/logger.ts`        | 75.00   | 33.33    | 66.66   | 75.00   | 21, 31, 47      |
| `apps/worker/src/worker.ts`        | 100.00  | 100.00   | 100.00  | 100.00  | —               |
| `packages/shared/src/constants.ts` | 100.00  | 100.00   | 100.00  | 100.00  | —               |
| `packages/shared/src/index.ts`     | 100.00  | 50.00    | 100.00  | 100.00  | 35              |

## 4. Verification Limitations (Not Verified in Stage 01)

- **Remote GitHub Actions CI execution:** **NOT VERIFIED** — no remote repository is configured and nothing was pushed. Equivalent checks ran locally via `npm ci` and `npm run check`.
- **Interactive headless/real browser rendering & narrow-viewport overflow / axe-core audit:** **NOT VERIFIED** — Playwright and `axe-core` are intentionally deferred until Stage 06. Visual/DOM verification relied on React Testing Library (`jsdom@26`), Vite build, and HTTP smoke responses.
- **Full `SIGINT`/`SIGTERM` live process signal test on Windows:** Worker signal abort path is verified in unit tests via `AbortController`; Windows `taskkill` was used in the PowerShell smoke wrapper (POSIX signal termination will also be exercised in Linux CI / Stage 08).
- **Live PostgreSQL / external services / WCAG 2.2 AA full compliance:** **NOT APPLICABLE** to Stage 01 (deferred to future stages).
