# Stage 13.1-R2 — Final Homepage Edge-Case Corrections

**Date:** 2026-12-26
**Repository:** `F:\saved-resources` (`feature-testing`, approved Stage 13 `main` baseline: `d8dc78e`)
**Previous archives preserved:**

- `F:\saved-resources-stage-13-1-review.zip` (`82c3d62242624f5cda7c5687e1249336c6bb59d25d4a88fefdef402a0fe40a77`)
- `F:\saved-resources-stage-13-1-r-review.zip` (`d3fbc2bb94afa18d5fba04016a0e453cd1fdf911a7dffea4e9920bd6dc54054c`)
  **Final Status:** **READY FOR FINAL STAGE 13.1 APPROVAL**

---

## 1. Four Corrections Implemented

| Finding                                             | Root Cause                                                                                                                                                                                                                       | Correction                                                                                                                                                                                                                                                                                                                                                                                                                      | Verification                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **FIX-S13.1R2-01** — Skip-link history integrity    | Native `<a href="#main-content">` bypassed `replaceState`, allowing unindexed fragment history entries.                                                                                                                          | Added `handleSkipToMain` in [`HomePage.tsx`](file:///F:/saved-resources/apps/web/src/pages/HomePage.tsx) calling `event.preventDefault()`, `window.history.replaceState(window.history.state, "", "${pathname}${search}#main-content")`, scrolling smoothly (respecting reduced motion), and focusing `#main-content` with `preventScroll: true`.                                                                               | Unit test (`stage13-1.test.tsx`) verifies `pushState` not called, `__srIdx` preserved, hash updated, and `#main-content` focused. Playwright (`stage13-1.spec.ts`) verifies keyboard `Enter` activation preserves both `window.history.length` and `__srIdx`. Stage 06/06-R2 & Stage 07 E2E regressions pass.                                  |
| **FIX-S13.1R2-02** — Interrupted hero animation     | Reversing mid-flight concatenated the in-flight computed `transform` onto `translate(dx, dy) scale(dw, dh)` using `transformOrigin: "top left"`, double-applying transforms and risking end-of-animation snaps on rotated cards. | Updated [`HeroSection.tsx`](file:///F:/saved-resources/apps/web/src/components/home/HeroSection.tsx) to capture each card's **current visible center** and dimensions before toggling, call `cancelActiveAnimations()` **before** measuring resting `lastRect` and static CSS `endTransform`, and animate pure center-to-center delta with `transformOrigin: "center center"` without concatenating prior in-flight transforms. | Playwright (`stage13-1.spec.ts`) interrupts the 540ms transition at `120ms`, reverses, waits for settle, and asserts canvas-relative resting `left`, `top`, and `width` match within `< 2px` with healthy card geometry.                                                                                                                       |
| **FIX-S13.1R2-03** — Reduced-motion marquee control | Pause/Play button remained visible and keyboard-focusable under `prefers-reduced-motion: reduce` even though marquee animation was disabled.                                                                                     | Added runtime `usePrefersReducedMotion()` listener in [`CategoryMarquee.tsx`](file:///F:/saved-resources/apps/web/src/components/home/CategoryMarquee.tsx). When reduced motion is active, the duplicate `aria-hidden` list and the Pause/Play button container are omitted entirely, updating live if the user toggles OS motion preferences.                                                                                  | Unit test (`stage13-1.test.tsx`) verifies button & duplicate omitted under reduced motion; Playwright (`stage13-1.spec.ts`) confirms `animationName === "none"`, `0` Pause/Play buttons, and refreshed [`07-desktop-reduced-motion.png`](file:///F:/saved-resources/docs/stages/stage-13-1/screenshots/07-desktop-reduced-motion.png).         |
| **FIX-S13.1R2-04** — Long sample URL presentation   | Locally generated titles include the full hostname; a valid 63-char hostname label could overflow card/detail containers without breaking rules or `min-w-0` grid track constraints.                                             | Added `min-w-0` on both playground grid columns and `break-words [overflow-wrap:anywhere]` on titles and `break-all` on URLs in [`PlaygroundSection.tsx`](file:///F:/saved-resources/apps/web/src/components/home/PlaygroundSection.tsx). Shared `validateAndNormalizeResourceUrl` and underlying resource values remain untouched.                                                                                             | Playwright (`stage13-1.spec.ts`) submits `https://${"w".repeat(63)}.example/resource`, checks zero document and zero internal detail-panel overflow at `320`, `360`, `390`, and `1440px`, and captures [`11-mobile-long-url-playground.png`](file:///F:/saved-resources/docs/stages/stage-13-1/screenshots/11-mobile-long-url-playground.png). |

## 2. Verification Note

During the full `npm run test:e2e` run, `stage13-1.spec.ts` initially reported a `79px` vertical difference on the interrupted-animation check because the immediately preceding `FIX-S13.1R2-01` smooth-scroll skip-link test shifted `window.scrollY` while `restingScattered` was measured against the viewport. Resetting scroll (`behavior: "instant"`) and measuring card rects relative to `[data-hero-canvas]` fixed the test measurement cleanly, and the re-run passed in `21.2s`.

## 3. Final Verification Results

| Check                                                  | Command                                           | Result                                                             |
| ------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------ |
| Format, lint, typecheck, unit tests & build            | `npm run check`                                   | **PASS** — **44/44 files, 334/334 unit tests**, 5 workspaces built |
| Dependency audit                                       | `npm audit --audit-level=low`                     | **PASS** — **0 vulnerabilities**                                   |
| Real PostgreSQL 18.6 integration                       | `npm run test:integration`                        | **PASS** — **20/20 files, 110/110 tests**                          |
| Prior E2E suites (Stages 03, 06, 06-R2, 07, 09–13)     | `npm run test:e2e`                                | **PASS** — **9/9 prior suites passed**                             |
| Stage 13.1-R2 E2E (re-run after test scroll reset fix) | `npx playwright test tests/e2e/stage13-1.spec.ts` | **PASS** — **1/1 passed** (`21.2s`)                                |
| Diff & whitespace checks                               | `git diff --check` / `git diff --cached --check`  | **PASS**                                                           |

## 4. Production Bundle Delta (`apps/web`)

| Asset                     | Stage 13.1-R                   | Stage 13.1-R2                  | Delta                        |
| ------------------------- | ------------------------------ | ------------------------------ | ---------------------------- |
| `index.html`              | `0.72 kB` / `0.42 kB` gzip     | `0.72 kB` / `0.43 kB` gzip     | `0.00 kB`                    |
| JavaScript (`index-*.js`) | `601.46 kB` / `162.64 kB` gzip | `602.22 kB` / `162.83 kB` gzip | `+0.76 kB` (`+0.19 kB` gzip) |
| CSS (`index-*.css`)       | `53.48 kB` / `10.50 kB` gzip   | `53.53 kB` / `10.52 kB` gzip   | `+0.05 kB` (`+0.02 kB` gzip) |

Zero new runtime dependencies; zero migrations modified (`0001`–`0014` intact); pre-existing uncommitted private-beta files preserved untouched.

## 5. Remaining Limitations

- Local system font fallbacks remain active (no bundled WOFF2 files; strict CSP `font-src 'self'`).
- Automated E2E/axe ran in headless Chromium only; cross-browser, manual screen-reader narration, and field CWV remain unmeasured in local lab.
- Privacy/Terms/Contact routes do not exist yet and remain omitted from `HomeFooter`.
- Bookmark imports and browser extension remain out of scope; remote GitHub Actions CI pending post-approval commit & push.
