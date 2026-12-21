# Stage 01 — Verification Report (Updated for Stage 01-R)

- **Date:** 2026-12-21
- **Environment:** Windows 10 (`Microsoft Windows NT 10.0.19045.0`), PowerShell `5.1.19041.6456`, Node.js `v22.14.0` (target `.nvmrc`: `22.24.0`, `engines.node`: `>=22.18.0 <23`), npm `10.9.2`
- **Repository:** `F:\saved-resources`

---

## 1. Automated Command Verification Summary

_(Final `npm run check` run recorded after formatting the updated documentation.)_

| Check                | Command                             | Exit | Result   | Evidence / Key Output                                                                                                                                                                                                                                                  |
| -------------------- | ----------------------------------- | ---- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reproducible install | `npm ci`                            | `0`  | **PASS** | `added 311 packages, and audited 322 packages`, `found 0 vulnerabilities`. Zero deprecation warnings (`whatwg-encoding` removed). Three honest `EBADENGINE` warnings (`saved-resources`, `hashery@3.0.6`, `hookified@3.3.0` require `>=22.18.0` vs. local `v22.14.0`). |
| Formatting check     | `npm run format:check`              | `0`  | **PASS** | `All matched files use Prettier code style!`                                                                                                                                                                                                                           |
| Linting              | `npm run lint`                      | `0`  | **PASS** | Zero errors, zero warnings.                                                                                                                                                                                                                                            |
| Type checking        | `npm run typecheck`                 | `0`  | **PASS** | Passed for `shared` (build + check), `api`, `web`, and `worker`.                                                                                                                                                                                                       |
| Automated tests      | `npm run test`                      | `0`  | **PASS** | `5 passed (5)` test files, `21 passed (21)` tests (`scripts`: 5, `shared`: 3, `worker`: 4, `api`: 6, `web`: 3). Zero deprecation warnings.                                                                                                                             |
| Coverage run         | `npm run test:coverage`             | `0`  | **PASS** | `All files`: **92.18%** Stmts, **75.00%** Branch, **84.21%** Funcs, **92.18%** Lines (coverage targets workspace `src/` files).                                                                                                                                        |
| Production build     | `npm run build`                     | `0`  | **PASS** | `shared`, `api`, `worker` compiled via `tsc`; `web` built via Vite 8 (`18 modules`, `index.html 0.64 kB`, `index.css 10.59 kB`, `index.js 222.65 kB` / `69.48 kB` gzip).                                                                                               |
| Full check pipeline  | `npm run check`                     | `0`  | **PASS** | All five non-mutating gates passed sequentially.                                                                                                                                                                                                                       |
| Web bundle hygiene   | Inspect `apps/web/dist/assets/*.js` | `0`  | **PASS** | `Bundle=index-B553dKeI.js Bytes=222655 ContainsZod=False`.                                                                                                                                                                                                             |
| Dependency audit     | `npm audit`                         | `0`  | **PASS** | `found 0 vulnerabilities`.                                                                                                                                                                                                                                             |

## 2. Live Runtime & Combined Launcher Verification (Windows)

| Scenario                                                     | Result                                 | Evidence                                                                                                                                                                                               |
| ------------------------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Worker smoke mode (`node apps/worker/dist/index.js`)         | **PASS**                               | Exit `0`; structured JSON emitted `worker.starting`, `worker.smoke_complete` (`queueConfigured: false`, `processedJobs: 0`), `worker.stopped`.                                                         |
| Worker invalid config (`WORKER_MODE=SECRET_BAD_MODE`)        | **PASS**                               | Exit `1`; error logged `Invalid worker configuration: WORKER_MODE: Invalid input: expected "smoke"` (raw secret value not echoed).                                                                     |
| API invalid config (`API_PORT=SECRET_BAD_PORT`)              | **PASS**                               | Exit `1`; error logged `Invalid API configuration: API_PORT: Invalid input: expected number, received NaN` (raw secret value not echoed).                                                              |
| Live API `GET http://127.0.0.1:3001/health` & `/nonexistent` | **PASS**                               | `/health` HTTP `200`, `{"status":"ok","service":"api"}`; `/nonexistent` HTTP `404`.                                                                                                                    |
| Combined `npm run dev` normal startup                        | **PASS**                               | `PORTS_READY=True`, `DEV_STILL_RUNNING=True` after worker exited `0`, API `/health` `200`, web `http://127.0.0.1:5173/` `200`, proxy `/api/health` `200`, zero stderr errors, zero `DEP0190` warnings. |
| Combined `npm run dev` shutdown & restart                    | **PASS**                               | Both ports `3001` and `5173` released (`False`); second `npm run dev` start succeeded (`RESTART_PORTS_READY=True`) and stopped cleanly (`False`, `False`).                                             |
| Combined launcher non-watch child failure (`exit 1`)         | **PASS**                               | `[dev:failing-worker] smoke run failed (code=1, signal=none)` → launcher exited `1`; sibling Vite server killed and port `5173` released (`False`).                                                    |
| Combined launcher with `dev:api` invalid port / busy port    | **PARTIAL (expected watch behaviour)** | `tsx watch` logged fatal API startup error cleanly, but stayed open waiting for file changes rather than exiting. Documented in `docs/operations/local-development.md`.                                |

## 3. Real-Browser Verification (Headless Microsoft Edge via CDP)

Verified against the built `apps/web/dist` served via `vite preview` (`http://127.0.0.1:4173/`). Screenshots saved in `docs/stages/stage-01/screenshots/`.

| Viewport     | Overflow (`scrollWidth > innerWidth`) | Header/Main/Footer Overlap | Clipped Text | `<h1>` Visible | Title / Landmarks                  |
| ------------ | ------------------------------------- | -------------------------- | ------------ | -------------- | ---------------------------------- |
| `320 × 568`  | `false` (`320 / 320`)                 | `false` / `false`          | None (`[]`)  | `true`         | Valid (`header`, `main`, `footer`) |
| `390 × 844`  | `false` (`390 / 390`)                 | `false` / `false`          | None (`[]`)  | `true`         | Valid (`header`, `main`, `footer`) |
| `768 × 1024` | `false` (`768 / 768`)                 | `false` / `false`          | None (`[]`)  | `true`         | Valid (`header`, `main`, `footer`) |
| `1440 × 900` | `false` (`1440 / 1440`)               | `false` / `false`          | None (`[]`)  | `true`         | Valid (`header`, `main`, `footer`) |

- **Console errors / runtime exceptions:** `[]` / `[]` (initial spurious `/favicon.ico` 404 resolved by adding `<link rel="icon" href="data:," />` in `apps/web/index.html`).
- **Measured contrast ratios (canvas-sampled sRGB from computed `oklch()`):**
  - `h1` (`30px`/`36px`): **17.04:1**
  - `tagline` (`16px`/`26px`): **9.90:1**
  - `body-card` (`14px`/`22.75px`): **10.36:1**
  - `badge` (`12px`/`16px`): **9.45:1**
  - `footer` (`12px`/`16px`): **7.58:1**
- **Keyboard & skip-link behaviour:** First `Tab` focuses `<a href="#main-content">Skip to main content</a>` (`visible: true`, `2px solid` outline, crisp dark-on-light contrast); `Enter` moves focus to `<main id="main-content">` (`#main-content`).
- **Screenshots captured:** `mobile-320x568.png`, `mobile-390x844.png`, `tablet-768x1024.png`, `desktop-1440x900.png`, `desktop-skip-link-focused.png`.

## 4. Verification Limitations (Not Verified)

- **System-wide Node.js upgrade to `>=22.18.0`:** **BLOCKED (user action required)** — workstation currently has Node `v22.14.0` installed system-wide without a user-space version manager; upgrading requires administrator approval.
- **Automated `axe-core` rule-engine audit:** **NOT VERIFIED** — `axe-core` / Playwright are intentionally deferred until Stage 06; this stage does **not** claim full WCAG 2.2 AA compliance.
- **Remote GitHub Actions CI execution:** **NOT VERIFIED** — no remote repository is configured and nothing was pushed.
- **POSIX `SIGTERM` live termination test:** **NOT VERIFIED** on Windows (covered via `AbortController` unit tests and Windows process-tree cleanup tests).
