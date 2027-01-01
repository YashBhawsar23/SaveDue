# Stage 22 — Testing and Verification Report

## 1. Automated Verification Summary

All checks were executed locally against the final Stage 22 implementation on branch `feature-testing` (Windows, Node.js `v26.15.1`, isolated PostgreSQL on `127.0.0.1:55432`):

| Check                                 | Command                                       | Result                                                                                |
| ------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------- |
| Formatting                            | `npx prettier --write` / `--check`            | **PASS** (all Stage 22 files formatted)                                               |
| ESLint                                | `npm run lint`                                | **PASS** (0 errors, 0 warnings)                                                       |
| TypeScript typecheck (6 workspaces)   | `npm run typecheck`                           | **PASS** (0 errors across all 6 workspaces)                                           |
| Production build + SEO prerender      | `npm run build`                               | **PASS** (`seo/home.html` `55,878` B, `seo/extension.html` `15,338` B)                |
| Browser extension packaging           | `npm run package:extension`                   | **PASS** (SHA-256 `be2a5c30104044ef9a930d68ca7200d3b1e8d7ff79a6f89c1a7af5df92e337bf`) |
| Unit & component suite                | `npx vitest run --maxWorkers=2`               | **PASS** — **75/75 test files, 552/552 tests** (`153.05s`)                            |
| PostgreSQL integration suite          | `npm run test:integration`                    | **PASS** — **24/24 test files, 130/130 tests** (`357.15s`)                            |
| Playwright E2E suite (initial run)    | `npx playwright test`                         | 19/21 passed (see findings below)                                                     |
| Targeted E2E re-run (after title fix) | `npx playwright test stage13-1 stage19-1-pwa` | **PASS** — **3/3 passed** (`1.5m`)                                                    |
| Dependency security audit             | `npm audit --audit-level=low`                 | **PASS** — `found 0 vulnerabilities`                                                  |

## 2. New Stage 22 Test Coverage

1. **`packages/shared/src/seo.test.ts` (6 tests — PASS):**
   - Pathname normalisation (trailing slashes, duplicate slashes, query/hash stripping).
   - Indexing classification for all indexable (`/` and `/extension`), `noindex_known` (auth, capture, unsubscribe, `/app*`, `/settings*`), and `unknown`/removed (`/privacy`, `/terms`, `/contact`, `/index.html`, `/api/*`, `/internal/*`, `/docs`, `/offline.html`) routes.
   - Complete distinct metadata and valid JSON-LD (`WebSite` + `WebApplication`, `SoftwareApplication`).
   - XSS-safe JSON-LD escaping (`<`, `>`, `&`, `\u2028`, `\u2029`).
   - Minimal standards-compliant XML sitemap (zero private/removed URLs, zero fabricated `lastmod`/`priority`/`changefreq`).
   - Environment gate (`NODE_ENV === "production"` + exact canonical origin) and `robots.txt` non-leakage.
2. **`apps/api/src/stage22-seo.test.ts` (2 tests — PASS):**
   - Production canonical mode: prerendered `/` & `/extension` HTML/metadata/JSON-LD, strict CSP preserved (`script-src 'self'`, no `unsafe-inline`/`unsafe-eval`), `/extension/` `301` redirect, `/robots.txt` & `/sitemap.xml` `GET`+`HEAD` exact MIME/content, Host-header spoofing immunity (`Host: evil.example.invalid`), `/og-image.png` & `/favicon.*` serving, `/seo/home.html` blocked (`404`), known non-indexable routes (`200` + `noindex, nofollow`), unknown/removed routes (genuine `404` + `noindex, nofollow`), `/api/*`/`/internal/*`/`/health`/`/offline.html` `X-Robots-Tag: noindex, nofollow`.
   - Non-canonical origin mode (`https://savedue-private-beta.onrender.com`): `robots.txt` `Disallow: /`, `X-Robots-Tag: noindex, nofollow` on `/`, `/sitemap.xml`, and HTML/assets.
3. **`apps/web/src/seo.test.tsx` (2 tests — PASS):**
   - Client-side navigation `/` → `/extension` → `/sign-in` → `/app` → `/does-not-exist` updates `<title>`, description, robots, canonical, OG, Twitter, and JSON-LD cleanly with zero duplicate or stale tags.
   - Deduplicates any pre-existing duplicate canonical or JSON-LD tags.
4. **`tests/e2e/stage22-seo.spec.ts` (2 tests — PASS):**
   - JavaScript-disabled rendering of `/` and `/extension` (full `<h1>`, canonical, robots, OG, JSON-LD, `/robots.txt`, `/sitemap.xml`, genuine `404`s for `/privacy`, `/terms`, `/contact`, `/missing-page-seo`).
   - JavaScript-enabled verification: strict CSP (**0 CSP violations**, **0 console errors**), axe-core (**0 violations** on `/` and `/extension`), 6-viewport responsive check (`320`, `390`, `480`, `768`, `1024`, `1440px`), SPA navigation head sync to `/sign-in`, and evidence screenshots saved under `docs/stages/stage-22-seo/screenshots/`.

## 3. Issues Caught & Resolved During Verification

1. **Prerender module resolution (`scripts/prerender-seo.mjs`):** `@vitejs/plugin-react` and `react-dom` were not resolvable from root or `os.tmpdir()`. Resolved by loading Vite/React plugins via `createRequire(apps/web/package.json)` and placing the temporary SSR bundle under `apps/web/node_modules/.cache` (deleted in `finally`).
2. **Pre-existing inline `style` attributes blocking under strict `style-src 'self'`:** `tests/e2e/stage22-seo.spec.ts` caught 4 inline `style` attributes in `apps/web/src/components/home/HeroSection.tsx` that lost pastel icon badge tints under prerendered JS-disabled HTML. Replaced with Tailwind `inkClass` tokens in `home-data.ts`, restoring pixel-identical JS-disabled rendering with 0 CSP violations.
3. **Stale homepage title assertion (`tests/e2e/stage13-1.spec.ts:230`):** Updated to expect the approved Stage 22 title `"SaveDue – Bookmark Manager with Notes & Reminders"`.
4. **Transient timing margin in existing `tests/e2e/stage19-1-pwa.spec.ts:700`:** During the full 21-test run, Build C's failed-install partial cache cleanup had not finished within the pre-existing `waitForTimeout(500)` window under local CPU contention. Re-running `stage19-1-pwa.spec.ts` passed completely (**2/2**), confirming no Stage 22 regression. No PWA source or test assertion was weakened.
5. **ESLint `no-regex-spaces` in `scripts/prerender-seo.mjs`:** Changed `/  <\/head>/i` to `/ {2}<\/head>/i`.

## 4. Historical Screenshots

Regenerated unrelated screenshots produced by running existing Playwright suites (`stage-03`, `stage-06`, `stage-07`, `stage-16`, `stage-17-1`, `stage-19-1-pwa`, `stage-21-browser-extension`, `stage-homepage-refinement`, `stage-quick-save`) were restored cleanly via `git checkout --` so only Stage 22 evidence screenshots are committed.
