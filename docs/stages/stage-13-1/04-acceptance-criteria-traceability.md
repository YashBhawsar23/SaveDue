# Stage 13.1 / 13.1-R / 13.1-R2 — Acceptance Criteria Traceability

Status key: **PASS** (implemented and verified), **PARTIAL** (implemented with documented limitation), **NOT VERIFIED** (requires external/non-lab environment).

## Stage 13.1-R2 Final Edge-Case Corrections

| ID             | Requirement                                                                                        | Status   | Evidence                                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------- |
| FIX-S13.1R2-01 | Skip link uses `replaceState`, focuses `#main-content`, preserves `__srIdx` and `history.length`   | **PASS** | `HomePage.tsx`, `stage13-1.test.tsx`, `stage13-1.spec.ts`                                         |
| FIX-S13.1R2-02 | Interrupted WAAPI hero animation uses center-to-center delta without concatenating prior transform | **PASS** | `HeroSection.tsx`, `stage13-1.spec.ts` (`< 2px` resting delta)                                    |
| FIX-S13.1R2-03 | Reduced-motion hides marquee Pause/Play button and duplicate list (supports runtime toggle)        | **PASS** | `CategoryMarquee.tsx`, `stage13-1.test.tsx`, `stage13-1.spec.ts`, `07-desktop-reduced-motion.png` |
| FIX-S13.1R2-04 | Valid 63-char hostname wraps safely inside card/detail panel at `320`, `360`, `390`, `1440px`      | **PASS** | `PlaygroundSection.tsx`, `stage13-1.spec.ts`, `11-mobile-long-url-playground.png`                 |

## Stage 13.1-R Remediation Findings

| ID            | Requirement                                                                                                                      | Status   | Evidence                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------- |
| FIX-S13.1R-01 | Fluid/responsive hero canvas verified by real card geometry across 10 widths (`320`–`1920`) + `844×390`                          | **PASS** | `HeroSection.tsx`, `home.css`, `stage13-1.spec.ts`, `08-desktop-hero-1024.png`                 |
| FIX-S13.1R-02 | Portaled mobile drawer, `#root[inert]`, Tab/Shift+Tab trap, Escape restore, section-link focus, open-drawer axe                  | **PASS** | `HomeHeader.tsx`, `stage13-1.spec.ts`, `10-mobile-nav-drawer-open.png`                         |
| FIX-S13.1R-03 | Playground selection strictly consistent with filtered list, empty detail state, active-filter add, note/date persistence, reset | **PASS** | `PlaygroundSection.tsx`, `stage13-1.test.tsx`                                                  |
| FIX-S13.1R-04 | Homepage section links use `replaceState` (zero duplicate `__srIdx`, preserves `__srScope` and dirty-guard invariants)           | **PASS** | `HomeHeader.tsx`, `HomeFooter.tsx`, `stage13-1.test.tsx`, `stage06.spec.ts`, `stage07.spec.ts` |
| FIX-S13.1R-05 | Collapsed FAQ panels excluded from accessibility tree and keyboard order (`aria-hidden`, `inert`, `visibility: hidden`)          | **PASS** | `FaqSection.tsx`, `home.css`, `stage13-1.test.tsx`                                             |
| FIX-S13.1R-06 | Non-interactive scattered `<div>` cards, interactive organised `<button>` cards, focus restore on close, cross-element FLIP      | **PASS** | `HeroSection.tsx`, `stage13-1.test.tsx`, `01-implementation-summary.md`                        |
| FIX-S13.1R-07 | Dynamic local calendar demo dates; `Upcoming` strictly excludes past dates                                                       | **PASS** | `home-data.ts`, `PlaygroundSection.tsx`, `stage13-1.test.tsx`                                  |

## Core Stage 13.1 Gates

| ID               | Criterion                                                                                                                                                              | Status           | Evidence                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------- |
| D01–D04, D06–D07 | Playful Functionalism palette, 11 sections, `.sd-home` scoping, honest founder/claims, zero dead links                                                                 | **PASS**         | `home.css`, `HomePage.tsx`, `03-desktop-full-page.png`, `04-mobile-full-page.png` |
| D05              | Local font strategy complying with strict CSP `font-src 'self'`                                                                                                        | **PARTIAL**      | Local system fallbacks used (no bundled WOFF2 files); zero remote requests        |
| A06 / P05 / C05  | Manual screen-reader, cross-browser, field CWV, and remote GitHub Actions CI                                                                                           | **NOT VERIFIED** | Lab runs headless Chromium only; CI pending post-approval commit & push           |
| S01–S07, C01–C04 | `npm run check` (`44/44`, `334/334`), `npm audit` (`0` vulns), `110/110` PG integration, `10/10` E2E, migrations `0001`–`0014` untouched, private-beta files preserved | **PASS**         | `03-verification-report.md`, `08-final-homepage-corrections.md`                   |
| E01–E08          | All 11 screenshots inspected; `F:\saved-resources-stage-13-1-r2-review.zip` built & verified; stopped at review gate                                                   | **PASS**         | `08-final-homepage-corrections.md`                                                |
