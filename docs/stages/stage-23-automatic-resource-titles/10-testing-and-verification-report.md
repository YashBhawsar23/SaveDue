# Stage 23 — Testing and Verification Report

## 1. Final Pipeline Summary

All automated verification layers passed on `feature-testing` (PostgreSQL `18.6` local isolated instance, Node.js `v26.15.1`, Chromium via Playwright):

| Check                                        | Command                                           | Result                                                |
| -------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------- |
| Formatting                                   | `npm run format:check` / Prettier on edited files | **PASS**                                              |
| Lint                                         | `npm run lint` / ESLint on edited files           | **PASS** (0 errors, 0 warnings)                       |
| Typecheck (all 6 workspaces)                 | `npm run typecheck`                               | **PASS** (0 errors)                                   |
| Production Build + SEO Prerender + Extension | `npm run build` / `npm run build:extension`       | **PASS**                                              |
| Extension Packaging                          | `npm run package:extension`                       | **PASS**                                              |
| Unit & Component Tests                       | `npx vitest run --maxWorkers=1`                   | **PASS** — `78/78` files, `574/574` tests (`259.71s`) |
| PostgreSQL Integration Tests                 | `npm run test:integration`                        | **PASS** — `25/25` files, `131/131` tests (`294.93s`) |
| Playwright E2E Suite                         | `npx playwright test`                             | **PASS** — `23/23` tests (`6.3m`)                     |
| Dependency Security Audit                    | `npm audit --audit-level=low`                     | **PASS** — `found 0 vulnerabilities`                  |
| Whitespace / Patch Integrity                 | `git diff --check`                                | **PASS**                                              |

## 2. Dedicated Stage 23 Regression Suites

- `packages/shared/src/resource-title.test.ts` (`8` tests): hierarchy precedence (`manual` > `content` > `metadata` > `capture` > `url_slug` > `hostname`), verbatim plain-text preservation for manual titles, XSS/control-character sanitisation on untrusted titles, URL-slug extraction (no query/fragment/tokens/credentials, zero fabricated facts on Aaj Tak URL), quality scoring, generic single-word rejection, site-suffix stripping, and code-point truncation.
- `packages/shared/src/capture-handoff.test.ts` (`9` tests): strict `#url=<val>` / `#url=<val>&title=<val>` parsing, single `decodeURIComponent()`, and `evaluateTitleQuality()` filtering on captured titles.
- `apps/worker/src/extraction/title-extraction.test.ts` (`6` tests): JSON-LD `JobPosting.title` + concise `hiringOrganization.name` suffix preservation (`MS IT Infra Cloud Associate – Network Operations | PwC`), `NewsArticle`/`BlogPosting`/`Product`/`VideoObject` support, `<h1>`/`og:title`/`twitter:title`/Readability/`<title>` ranking, body-text grounding, and error/CAPTCHA/login rejection.
- `apps/extension/tests/extension.test.ts` (`10` tests): includes Stage 23 check confirming active tab title is forwarded strictly for `MENU_ID_SAVE_PAGE` and popup current-page saves, and never leaked to `MENU_ID_SAVE_LINK`.
- `apps/web/src/stage23-titles.test.tsx` (`3` tests): Library/Detail title rendering, subtle provenance text, and `/capture` editable/clearable title state isolation.
- `apps/api/src/stage23-titles.integration.test.ts` (`1` comprehensive PostgreSQL test): summary API `extraction.title` exposure (no N+1 detail calls), `SEARCH_DOC_EXPR` matching extracted title, `TITLE_SORT_EXPR` + cursor pagination via `LEFT JOIN LATERAL`, cross-account isolation, manual title preservation, dashboard preview `extractedTitle`, and URL-change stale-title invalidation.
- `tests/e2e/stage23-titles.spec.ts` (`1` comprehensive Chromium E2E test): immediate URL-slug fallbacks on save, automatic upgrade to structured extracted title, search by extracted title, detail provenance hint, manual edit override, axe-core (`0` violations), and responsive overflow checks across `320`, `390`, `480`, `768`, `1024`, and `1440px`.

## 3. Screenshots Captured & Visually Inspected

- `docs/stages/stage-23-automatic-resource-titles/screenshots/01-library-desktop-1440.png`
- `docs/stages/stage-23-automatic-resource-titles/screenshots/02-library-mobile-390.png`
- `docs/stages/stage-23-automatic-resource-titles/screenshots/03-detail-desktop-1440.png`

Verified clean typography, readable wrapping, hostname subtitles (`jobs-ta.pwc.com`, `aajtak.in`, `docs-example.invalid`), zero raw URL clutter, zero fabricated fallback words, and clear provenance note (`Suggested automatically from the saved page`).

## 4. Intermediate Failures Resolved During Verification

1. **Test-harness signature mismatches in new Stage 23 tests:** `verifyConnectedDatabaseIdentity()` options object, `createEmailAdapter({ nodeEnv: "test", mode: "memory" })`, `loadApiConfig()` rate-limit env keys (`RESOURCE_RATE_LIMIT_WRITE_MAX`/`RESOURCE_RATE_LIMIT_READ_MAX`, `DATABASE_URL`), `failJobAttempt()` options object, and `runWorkerBatch()` options object were aligned with existing integration tests (`stage09r.integration.test.ts`, `jobs-repo.ts`, `engine.ts`).
2. **Playwright strict-mode match in `tests/e2e/stage23-titles.spec.ts`:** Both the resource title link and the Edit button `aria-label` used the extracted title; added `exact: true` to the title link locators.
3. **Three pre-existing E2E tests asserting pre-Stage-23 hostname/raw-slug fallbacks:**
   - `tests/e2e/quick-save.spec.ts`: updated `qs-home-url-only-save` → `Qs Home URL Only Save` and `/qs-long-article-with-context-path/i` → `Qs Long Article with Context Path`.
   - `tests/e2e/stage06.spec.ts`: updated MDN link assertion from `developer.mozilla.org` → `HTTP` (keeping `developer.mozilla.org (opens in new tab)` subtitle link assertion) and bulk checkbox selector `/Select HTTP/i`.
   - `tests/e2e/stage13.spec.ts`: updated Favourites assertion from `example.com` → `s13 e2e Guide` and added cross-account absence check for `s13 e2e Guide`.
4. **Earlier unit/lint/typecheck fixes resolved prior to final 78/78 run:** `no-useless-assignment` in `resource-title.ts`, `exactOptionalPropertyTypes` in `capture.ts`, nullable `normalisedUrl` in `notifications.ts`, preserving `json_ld_job` org suffix in `parser-worker.ts`, preserving `userTitle` verbatim without stripping HTML tags (plain-text React rendering & HTML-escaped email templates), adding `"guide"` to `GENERIC_SINGLE_WORD_TITLES`, and moving extension title isolation test into `apps/extension/tests/extension.test.ts`.
