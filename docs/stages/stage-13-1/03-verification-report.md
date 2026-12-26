# Stage 13.1 / 13.1-R / 13.1-R2 — Verification Report

**Date:** 2026-12-26
**Repository:** `F:\saved-resources` (`feature-testing`, approved Stage 13 `main` baseline: `d8dc78e`)
**Runtime:** Node.js `26.15.1` · PostgreSQL `18.6` (isolated local test instance) · Playwright Chromium

## 1. Automated Verification Results (Stage 13.1-R2)

| Check                  | Command                                                 | Result                                                   |
| ---------------------- | ------------------------------------------------------- | -------------------------------------------------------- |
| Formatting             | `prettier --check .` (via `npm run check`)              | **PASS** — all matched files formatted                   |
| Linting                | `eslint .` (via `npm run check`)                        | **PASS** — 0 errors, 0 warnings                          |
| Type checking          | `npm run typecheck` (5 workspaces, via `npm run check`) | **PASS** — shared, database, api, worker, web            |
| Unit & component tests | `vitest run` (via `npm run check`)                      | **PASS** — **44/44 files, 334/334 tests** (`57.72s`)     |
| Production build       | `npm run build` (5 workspaces, via `npm run check`)     | **PASS** — built in `567ms` (`vite build`)               |
| Dependency audit       | `npm audit --audit-level=low`                           | **PASS** — **0 vulnerabilities**                         |
| PostgreSQL integration | `npm run test:integration`                              | **PASS** — **20/20 files, 110/110 tests**                |
| Prior E2E suites       | `npm run test:e2e` (Stages 03, 06, 06-R2, 07, 09–13)    | **PASS** — **9/9 prior suites**                          |
| Stage 13.1-R2 E2E      | `npx playwright test tests/e2e/stage13-1.spec.ts`       | **PASS** — **1/1 (`21.2s`)** after scroll-reset test fix |

## 2. Production Bundle Comparison (`apps/web`)

| Asset                     | Stage 13-R2 Baseline           | Stage 13.1                     | Stage 13.1-R                   | Stage 13.1-R2                  |
| ------------------------- | ------------------------------ | ------------------------------ | ------------------------------ | ------------------------------ |
| `index.html`              | —                              | `0.72 kB` / `0.43 kB` gzip     | `0.72 kB` / `0.42 kB` gzip     | `0.72 kB` / `0.43 kB` gzip     |
| JavaScript (`index-*.js`) | `542.54 kB` / `147.12 kB` gzip | `597.75 kB` / `161.48 kB` gzip | `601.46 kB` / `162.64 kB` gzip | `602.22 kB` / `162.83 kB` gzip |
| CSS (`index-*.css`)       | `34.08 kB` / `7.10 kB` gzip    | `51.90 kB` / `10.32 kB` gzip   | `53.48 kB` / `10.50 kB` gzip   | `53.53 kB` / `10.52 kB` gzip   |

Delta vs Stage 13.1-R: `+0.76 kB` (`+0.19 kB` gzip) JS, `+0.05 kB` (`+0.02 kB` gzip) CSS. Zero new runtime dependencies.

## 3. Accessibility, Geometry & Edge-Case Matrix (Stage 13.1-R2)

- **axe-core (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) — 0 serious/critical violations across 7 states:** desktop scattered hero, desktop organised hero, organised hero with details, mobile homepage, mobile drawer OPEN, playground, reduced motion.
- **Overflow & card geometry sweep:** 0 horizontal overflow and 0 internal hero card overflow/overlap failures across `320`, `360`, `390`, `430`, `768`, `1024`, `1100`, `1280`, `1440`, `1920`, and `844×390`.
- **Stage 13.1-R2 focused checks:** keyboard skip-link history preservation, mid-flight interrupted WAAPI reversal (`< 2px` delta), reduced-motion marquee control removal, valid 63-char hostname wrapping (`320`, `360`, `390`, `1440px`).
- **Network isolation on `/`:** `unexpectedApiCalls === []` (only normal `/api/me` auth bootstrap).

Historical Stage 03, 06, and 07 screenshots were restored after E2E execution via `git checkout --`.
