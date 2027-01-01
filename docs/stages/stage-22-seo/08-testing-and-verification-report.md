# Stage 22 / 22-R — Testing and Verification Report

## 1. Automated Verification Summary (Stage 22-R Final)

Executed locally against the final Stage 22-R implementation on branch `feature-testing` (Node.js `v26.15.1`, isolated PostgreSQL on `127.0.0.1:55432`):

| Check                                     | Command                                                  | Result                                                                                                        |
| ----------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Prettier formatting                       | `npx prettier --check` (all Stage 22-R files)            | **PASS** (`All matched files use Prettier code style!`)                                                       |
| ESLint                                    | `npm run lint`                                           | **PASS** (`0` errors, `0` warnings)                                                                           |
| TypeScript typecheck (6 workspaces)       | `npm run typecheck`                                      | **PASS** (`0` errors across all 6 workspaces)                                                                 |
| Production build + prerender validation   | `npm run build`                                          | **PASS** (`seo/home.html` `55,878` B, `seo/extension.html` `15,423` B, pre- & post-write validated)           |
| Browser extension packaging               | `npm run package:extension`                              | **PASS** (SHA-256 `be2a5c30104044ef9a930d68ca7200d3b1e8d7ff79a6f89c1a7af5df92e337bf`)                         |
| Unit & component suite (full)             | `npx vitest run --maxWorkers=1`                          | **PASS** — **75/75 test files, 555/555 tests** (`268.54s`)                                                    |
| PostgreSQL integration suite (full)       | `npm run test:integration`                               | **PASS** — **24/24 test files, 130/130 tests** (`325.45s`)                                                    |
| Repeated PWA deterministic E2E check      | `3× npx playwright test tests/e2e/stage19-1-pwa.spec.ts` | **PASS** — **3/3 runs passed** (`40.1s`, `37.3s`, `33.9s`; Build C `redundant` state `10.9s`/`12.0s`/`11.5s`) |
| Full Playwright E2E suite (uninterrupted) | `npx playwright test`                                    | **PASS** — **22/22 tests passed in one uninterrupted run** (`6.9m`)                                           |
| Accessibility (`axe-core`)                | Included in E2E suite                                    | **PASS** (`0` violations on `/`, `/extension`, and existing tested routes)                                    |
| Dependency security audit                 | `npm audit --audit-level=low`                            | **PASS** (`found 0 vulnerabilities`)                                                                          |
| Whitespace / diff check                   | `git diff --check`                                       | **PASS**                                                                                                      |

## 2. Stage 22-R Remediation Coverage

1. **`FIX-S22R-01` — Non-canonical domain indexing policy:**
   - `packages/shared/src/seo.test.ts`: strict `parseStrictCanonicalCandidateHost()`, `resolveRequestIndexingMode()` across `canonical_production`, `non_canonical_production_host`, and `non_production`, plus all 3 `robots.txt` variants and `applyNoindexToPrerenderedHtml()`.
   - `apps/api/src/stage22-seo.test.ts`: same production config tested with `Host: savedue.online`, `Host: savedue-private-beta.onrender.com`, `Host: www.savedue.online`, `Host: evil.example.invalid`, `Host: savedue.online:8080`, and spoofed `X-Forwarded-Host` values.
   - `apps/web/src/seo.test.tsx`: confirms client-side `applyDocumentSeo()` enforces `noindex, nofollow` on non-canonical hostnames (`savedue-private-beta.onrender.com`, `localhost`).
   - `tests/e2e/stage22-seo.spec.ts`: raw TCP `node:http` checks against live Fastify socket confirming canonical `Host: savedue.online` returns indexable HTML/`sitemap.xml` `200`, while `savedue-private-beta.onrender.com` with spoofed `X-Forwarded-Host: savedue.online` returns `noindex, nofollow` and `sitemap.xml` `404`.
2. **`FIX-S22R-02` — Exact route normalisation & prerendering alignment:**
   - Eliminated duplicate-slash collapsing in `packages/shared/src/seo.ts` (`stripSeoQueryAndHash()`).
   - Fixed `apps/api/src/static-web.ts` to select `prerenderedHtml.get(pathname)` strictly by exact path (never defaulting non-exact paths to `/`).
   - Preserved safe query strings on `/extension/` → `/extension` `301` redirect (verified with `/extension/?utm_source=docs&ref=guide`).
   - Verified `/extension//`, `/extension///`, `//`, `//extension`, `/sign-in/`, `/app/`, `/privacy`, `/terms`, `/contact`, and `/index.html` return genuine HTTP `404` + `X-Robots-Tag: noindex, nofollow` and render the React `Not found` UI.
   - Verified auth/reset/verify/capture/unsubscribe routes keep tokens untouched.
3. **`FIX-S22R-03` — Fail-closed prerender validation:**
   - Added shared `validatePrerenderedRouteHtml()` executed before & after write in `scripts/prerender-seo.mjs` and on startup in `apps/api/src/static-web.ts` (`requirePrerenderedSeo` defaults to `true` in canonical production mode).
   - Negative tests in `apps/api/src/stage22-seo.test.ts` confirm missing `seo/home.html`, missing `seo/extension.html`, corrupt `seo/home.html`, and empty `seo/extension.html` all throw clear startup errors.
4. **`FIX-S22R-04` — Deterministic PWA failed-install wait:**
   - Replaced fixed `waitForTimeout(500)` in `tests/e2e/stage19-1-pwa.spec.ts` with `updatefound` + `statechange` event listeners waiting for Build C to reach the terminal `redundant` state, asserting active Build B controller unchanged, bounded polling for Build C cache deletion, Build B cache retained, and unrelated origin cache untouched.
   - Verified **3/3 consecutive runs** plus full 22/22 uninterrupted Playwright run.
5. **`FIX-S22R-05` — Performance & visual stability:**
   - 3-run desktop & mobile (4× CPU, Slow 4G) comparison against pre-Stage 22 baseline (`c0f48e6`) documented in [06-performance-and-accessibility-report.md](06-performance-and-accessibility-report.md).
   - Verified `0.00 px` `<h1>` shift and `CLS = 0` on `/` between JS-disabled prerendered paint and post-`createRoot()` mount.

## 3. Historical Note on Earlier Transient Runs

During intermediate Stage 22-R verification runs, two unrelated timing failures occurred and were **not** masked or skipped:

- `apps/web/src/stage07.test.tsx:420` timed out at `1,000 ms` waiting for the Dashboard heading under parallel `--maxWorkers=2` load; re-running the full unit suite sequentially (`--maxWorkers=1`) passed **75/75 files, 555/555 tests**.
- `tests/e2e/auth.spec.ts:407` hit `set-cookie: null` on an `/api/me` response during one run; the subsequent uninterrupted full Playwright E2E suite passed **22/22 tests**.

## 4. Historical Screenshots

Unrelated regenerated screenshots from previous stages (`stage-03`, `stage-06`, `stage-07`, `stage-16`, `stage-17-1`, `stage-19-1-pwa`, `stage-21-browser-extension`, `stage-homepage-refinement`, `stage-quick-save`) were restored cleanly via `git checkout --`.
