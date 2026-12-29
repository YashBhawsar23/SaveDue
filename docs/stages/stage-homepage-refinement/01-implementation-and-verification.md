# SaveDue — Homepage Visual Refinement and Content Simplification

## Summary

- **Branch:** `feature-testing` (starting baseline: `8f3d6e1`, based on `origin/main` `4af3a41` / PR #27)
- **Scope:** 14 targeted visual, copy, simplification, and mobile compactness refinements to the public homepage — preserving the existing SaveDue visual identity, colour palette, typography, borders, shadows, animations, and unrelated product functionality.
- **Net diff:** 18 files modified/deleted (`639 insertions, 1,265 deletions`, net `-626` lines), plus this report and screenshots under `docs/stages/stage-homepage-refinement/screenshots/`.
- **Deployment status:** Local commit on `feature-testing` only. Not pushed, merged, or deployed. No Stage 20 work, no dependency changes, no migrations, no environment variable changes, and no production/Neon changes.

---

## Requirement Checklist (14 / 14)

| #   | Requirement                                                                                                          | Status | Verification Summary                                                                                                                                                                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Simplify hero illustration (remove status row, card click handlers, disclosure panel, button semantics, helper copy) | Done   | Non-interactive illustrative `<div>` cards in both scattered and organised states; preserved card counts (`6` mobile / `10` desktop), titles, icons, domains, revisit dates in organised view, `Organise my links` toggle, WAAPI FLIP animation, CTAs. |
| 2   | Remove hero eyebrow badge (`Your internet, organised.` / `Your link library, with context`)                          | Done   | Removed from `HeroSection.tsx`; verified absent in unit & E2E tests and screenshots.                                                                                                                                                                   |
| 3   | Remove marquee Play/Pause controls; full-width continuous auto-scrolling marquee                                     | Done   | Removed playback button, `paused` state, and `[data-paused="true"]` CSS; preserved `34s` speed, direction, seamless loop, categories, yellow styling, separators, and `prefers-reduced-motion`. **See WCAG 2.2 SC 2.2.2 limitation below.**            |
| 4   | Four-step section: remove subtitle; replace padded numbers `01`–`04` with `1`–`4`                                    | Done   | Removed `From a scattered link to an actionable resource — in four simple steps.` and switched step numbers to `1`–`4`. Audited frontend: no other padded decorative step numbers existed outside `WorkflowSection.tsx`.                               |
| 5   | Remove Interactive Library Playground section and `#playground` / `Features` nav links                               | Done   | Deleted `PlaygroundSection.tsx`, removed `#playground` from `KNOWN_SECTIONS`, removed `Features` links in `HomeHeader.tsx` and `HomeFooter.tsx`, removed unused `HomeIconSearch`, `isDemoDateUpcoming`, and unused sample fields.                      |
| 6   | Remove Comparison section and `#compare` / `Compare` footer link                                                     | Done   | Deleted `ComparisonSection.tsx`, removed `Compare` link in `HomeFooter.tsx`, and removed `COMPARISON_ROWS` / `ComparisonRow`.                                                                                                                          |
| 7   | Update Final CTA copy (`Still sending links to yourself?` / `Give your saved links a proper home.`)                  | Done   | Single CTA immediately before footer; button `Start saving smarter` (authenticated `Open SaveDue` -> `/app/dashboard`).                                                                                                                                |
| 8   | Remove uppercase yellow label `The story behind SaveDue` from Founder Story                                          | Done   | Removed label and adjusted heading spacing cleanly in `FounderStorySection.tsx`.                                                                                                                                                                       |
| 9   | FAQ: collapse all items initially and replace privacy answer with plain non-technical copy                           | Done   | `openId` defaults to `null`; privacy answer reads exactly `Your saved links and personal notes are private to your account. Other SaveDue users cannot view or change them.` Preserved keyboard navigation, animations, `aria-expanded`, `inert`.      |
| 10  | Add yellow-accented creator social links (Instagram, LinkedIn, WhatsApp) beneath `Yash Bhawsar`                      | Done   | Custom SVGs in `HomeIcons.tsx` (no new dependency), `#ffd641` accent styling, `44×44px` hit targets, `target="_blank" rel="noopener noreferrer"`, descriptive `aria-label`s, no visible phone number.                                                  |
| 11  | Improve mobile scattered-link illustration with staggered positions and varied rotations                             | Done   | Deterministic layouts for `320–359px` (wide alternating tilted cards), `360–1023px` (staggered 2-col 6-card scatter), `1024–1279px` (staggered 2-col 10-card scatter), and `>=1280px` (wide scatter). Zero overlap/overflow/clipping across sweep.     |
| 12  | Remove Privacy intro paragraph                                                                                       | Done   | Removed `SaveDue is built as a private resource library — with transparent defaults, clear user control, and zero ad tracking.`                                                                                                                        |
| 13  | Replace all 3 Privacy card titles and descriptions with exact non-technical copy                                     | Done   | Updated to `Your library is yours`, `Private notes stay private`, and `AI is always your choice` with exact requested descriptions.                                                                                                                    |
| 14  | Compact Four-Step layout on mobile with shorter copy and hidden decorative examples `< lg`                           | Done   | `320–389px` compact 1-col, `390–767px` compact 2×2, `768–1023px` spacious 2×2, `1024px+` 4-col; shorter mobile copy via `lg:hidden` / `hidden lg:inline` (zero duplicated accessible text); decorative examples hidden `< lg`.                         |

### Verified Creator Social URLs

- **Instagram:** `https://www.instagram.com/_yashbhawsar/`
- **LinkedIn:** `https://www.linkedin.com/in/yash-bhawsar97/`
- **WhatsApp:** `https://wa.me/918319557392?text=Hi%20Yash%2C%20I%20came%20across%20SaveDue%20and%20would%20like%20to%20connect%20with%20you.`

---

## Changed and Removed Files

### Deleted

- `apps/web/src/components/home/PlaygroundSection.tsx`
- `apps/web/src/components/home/ComparisonSection.tsx`

### Modified

- `apps/web/src/pages/HomePage.tsx` — removed Playground and Comparison sections; trimmed `KNOWN_SECTIONS` to `how-it-works` and `faq`.
- `apps/web/src/components/home/HomeHeader.tsx` — removed `Features` (`#playground`) link.
- `apps/web/src/components/home/HomeFooter.tsx` — removed `Features` and `Compare` links.
- `apps/web/src/components/home/HomeIcons.tsx` — removed unused `HomeIconSearch`; added `HomeIconInstagram`, `HomeIconLinkedIn`, `HomeIconWhatsApp`; retained `HomeIconCheck` (used by `PublicPages.tsx`).
- `apps/web/src/components/home/home-data.ts` — removed `COMPARISON_ROWS`, `ComparisonRow`, `isDemoDateUpcoming`, and unused sample fields (`url`, `tags`, `sampleSummary`, `note`); updated privacy FAQ answer; retained `formatDemoRevisitDate`, `getLocalTodayIso`, and `addDaysToIso` (used by `HeroSection.tsx`).
- `apps/web/src/components/home/home.css` — added `sd-mobile-scatter-canvas`, `sd-mobile-scattered-slot-0..5`, `sd-compact-scatter-canvas`, and `sd-compact-scattered-slot-0..9`; removed `[data-paused="true"]`, `.sd-hero-card:hover`, and `.sd-hero-card[data-selected="true"]`.
- `apps/web/src/components/home/HeroSection.tsx` — removed eyebrow badge, status row, selection state, disclosure panel, and button semantics; retained FLIP animation, `Organise my links` toggle, and responsive scatter canvases.
- `apps/web/src/components/home/CategoryMarquee.tsx` — removed Play/Pause button and `paused` state; retained continuous loop and `prefers-reduced-motion` handling.
- `apps/web/src/components/home/WorkflowSection.tsx` — removed subtitle, changed `01`–`04` to `1`–`4`, compacted mobile grids and copy, hid decorative examples on `< lg`.
- `apps/web/src/components/home/PrivacyTrustSection.tsx` — removed intro paragraph and replaced all 3 cards with exact non-technical copy.
- `apps/web/src/components/home/FounderStorySection.tsx` — removed `The story behind SaveDue` label and added yellow-accented creator social links beneath attribution.
- `apps/web/src/components/home/FaqSection.tsx` — defaulted `openId` to `null`.
- `apps/web/src/components/home/FinalCtaSection.tsx` — replaced heading and body copy.
- `apps/web/src/stage13-1.test.tsx` — updated homepage unit tests (`7/7` passing) covering all 14 refinements.
- `apps/web/src/App.test.tsx` — updated `getAllByText("SaveDue")` to `getAllByText(/^SaveDue\.?$/)` after removing the Comparison table left only header `"SaveDue"` and footer `"SaveDue."`.
- `tests/e2e/stage13-1.spec.ts` — updated E2E assertions for the refined homepage and redirected screenshot capture to `docs/stages/stage-homepage-refinement/screenshots/after` so historical `docs/stages/stage-13-1/screenshots/` remain unmodified.

---

## Before & After Visual Evidence

All screenshots were visually inspected. Historical screenshots under `docs/stages/stage-03/`, `stage-06/`, `stage-07/`, `stage-13-1/`, `stage-16/`, `stage-17-1/`, and `stage-quick-save/` were preserved untouched.

### Full-Page Comparisons

- Desktop before: [`screenshots/before/desktop-full-page-before.png`](screenshots/before/desktop-full-page-before.png) (`766,054` B)
- Desktop after: [`screenshots/after/02-desktop-full-page.png`](screenshots/after/02-desktop-full-page.png) (`568,476` B)
- Mobile `390px` before: [`screenshots/before/mobile-390-full-page-before.png`](screenshots/before/mobile-390-full-page-before.png) (`538,361` B)
- Mobile `390px` after: [`screenshots/after/04-mobile-390-full-page.png`](screenshots/after/04-mobile-390-full-page.png) (`282,312` B)

### Hero Illustration (Scattered & Organised)

- Desktop scattered: [`screenshots/after/01-desktop-hero-scattered.png`](screenshots/after/01-desktop-hero-scattered.png)
- Desktop organised: [`screenshots/after/03-desktop-hero-organised.png`](screenshots/after/03-desktop-hero-organised.png)
- Mobile `390px` before: [`screenshots/before/mobile-390-hero-before.png`](screenshots/before/mobile-390-hero-before.png)
- Mobile `390px` scattered after: [`screenshots/after/05-mobile-390-hero-scattered.png`](screenshots/after/05-mobile-390-hero-scattered.png)
- Mobile `390px` organised after: [`screenshots/after/06-mobile-390-hero-organised.png`](screenshots/after/06-mobile-390-hero-organised.png)
- Responsive scatter sweep: [`hero-320-scattered.png`](screenshots/after/hero-320-scattered.png), [`hero-360-scattered.png`](screenshots/after/hero-360-scattered.png), [`hero-480-scattered.png`](screenshots/after/hero-480-scattered.png), [`hero-768-scattered.png`](screenshots/after/hero-768-scattered.png), [`hero-1024-scattered.png`](screenshots/after/hero-1024-scattered.png)

### Four-Step Workflow Section

- Desktop before: [`screenshots/before/workflow-desktop-before.png`](screenshots/before/workflow-desktop-before.png)
- Desktop after: [`screenshots/after/workflow-desktop-after.png`](screenshots/after/workflow-desktop-after.png)
- `320px` before: [`screenshots/before/workflow-320-before.png`](screenshots/before/workflow-320-before.png)
- `320px` after: [`screenshots/after/07-workflow-320-after.png`](screenshots/after/07-workflow-320-after.png)
- `390px` before: [`screenshots/before/workflow-390-before.png`](screenshots/before/workflow-390-before.png)
- `390px` after: [`screenshots/after/07-workflow-390-after.png`](screenshots/after/07-workflow-390-after.png)

### Privacy, Creator Social Links, Collapsed FAQ, Final CTA & Footer

- Privacy (`390px`): [`screenshots/after/privacy-390-after.png`](screenshots/after/privacy-390-after.png)
- Creator social links: [`screenshots/after/08-creator-social-links.png`](screenshots/after/08-creator-social-links.png)
- FAQ collapsed: [`screenshots/after/09-faq-collapsed.png`](screenshots/after/09-faq-collapsed.png)
- Final CTA & footer: [`screenshots/after/10-final-cta-and-footer.png`](screenshots/after/10-final-cta-and-footer.png)

---

## Measured Metrics

### Responsive Hero Geometry Sweep

Tested viewports: `320`, `360`, `390`, `414`, `430`, `480`, `768`, `1024`, `1100`, `1280`, `1440`, `1920`, plus landscape `844×390`.

- `OVERLAP_ISSUES: []`
- Horizontal overflow: none
- Card clipping: none

### Four-Step Section (`#how-it-works`) Height Reduction

| Viewport | Layout (After) | Before Height | After Height | Delta                   |
| -------- | -------------- | ------------- | ------------ | ----------------------- |
| `320px`  | 1 column       | `1,341px`     | `670px`      | **`-671px` (`-50.0%`)** |
| `390px`  | 2×2 compact    | `1,273px`     | `404px`      | **`-869px` (`-68.3%`)** |
| `480px`  | 2×2 compact    | `1,238px`     | `404px`      | **`-834px` (`-67.4%`)** |

Additional measured heights (after): `360px` (`670px`, 1 col), `414px` (`404px`, 2×2), `768px` (`457px`, 2×2), `1024px` (`557px`, 4 col), `1280px` / `1440px` (`526px`, 4 col).

### Production Bundle Size Delta (`apps/web/dist/assets/`)

| Asset               | Before                       | After                       | Delta                                    |
| ------------------- | ---------------------------- | --------------------------- | ---------------------------------------- |
| `index-*.js`        | `354,030 B` (`105.57 kB` gz) | `328,548 B` (`99.13 kB` gz) | **`-25,482 B` (`-7.2%`, `-6.44 kB` gz)** |
| `index-*.css`       | `66,177 B` (`12.57 kB` gz)   | `65,874 B` (`12.29 kB` gz)  | **`-303 B` (`-0.28 kB` gz)**             |
| Modules transformed | `262`                        | `260`                       | `-2`                                     |

---

## Automated Verification Results

All checks executed locally against the final refined working tree (`task-14572`, exit code `0`):

| Check                        | Command                                       | Result                                                |
| ---------------------------- | --------------------------------------------- | ----------------------------------------------------- |
| Formatting (changed files)   | `npx prettier --check --end-of-line auto ...` | Passed (note below regarding Windows CRLF)            |
| Lint                         | `npm run lint`                                | Passed (0 errors)                                     |
| Unit tests                   | `npm test`                                    | **67 / 67 files, 498 / 498 tests passed** (`78.65s`)  |
| PostgreSQL integration tests | `npm run test:integration`                    | **24 / 24 files, 130 / 130 tests passed** (`279.49s`) |
| Playwright E2E + axe suite   | `npm run test:e2e`                            | **15 / 15 tests passed** (`4.5m`)                     |
| Production build             | `npm run build` (via E2E run)                 | Passed (`693ms` web build)                            |
| Dependency audit             | `npm audit --audit-level=low`                 | **`found 0 vulnerabilities`**                         |
| Whitespace / patch hygiene   | `git diff --check`                            | Passed (exit `0`)                                     |

> **Windows CRLF note:** With `core.autocrlf=true`, `npm run format:check` without `--end-of-line auto` reports CRLF line-ending differences on untouched files checked out by Git. `npx prettier --check --end-of-line auto` verifies actual Prettier formatting without modifying line endings of unrelated files.

---

## Accessibility Findings & WCAG 2.2 SC 2.2.2 Limitation

> **Known limitation — WCAG 2.2 SC 2.2.2 (Pause, Stop, Hide):** Requirement #3 explicitly removed the manual Play/Pause control from the continuous auto-scrolling category marquee (`CategoryMarquee.tsx`). Because the marquee scrolls continuously for more than 5 seconds without an in-page mechanism to pause, stop, or hide it, this may constitute a **WCAG 2.2 SC 2.2.2 limitation**. Honouring `prefers-reduced-motion` reduces motion for users who opt in at the OS/browser level, but does not by itself guarantee full SC 2.2.2 conformance for all users. Passing automated axe-core checks must not be interpreted as complete WCAG conformance.

Other accessibility verifications preserved:

- Non-interactive hero sample cards are rendered as plain `<div>` elements without misleading button roles, `aria-pressed`, or keyboard traps.
- FAQ items remain keyboard-accessible buttons with `aria-expanded`, `aria-controls`, `aria-hidden`, and `inert` on collapsed panels.
- Creator social links provide `44×44px` minimum targets, descriptive `aria-label`s, visible focus rings, `rel="noopener noreferrer"`, and no exposed raw phone number in visible text.
- Mobile/desktop step copy uses `lg:hidden` / `hidden lg:inline` so screen readers never read duplicated copy.
- Automated axe-core checks passed across all 15 E2E tests.

---

## Deviations & Implementation Decisions

1. **`320–359px` Hero Scatter:** Rendered as wide alternating tilted cards rather than squeezing two columns into `< 360px`, preventing cramped titles and clipped domains while preserving the staggered scattered look.
2. **Responsive Step Copy:** Used `lg:hidden` / `hidden lg:inline` inside each step card to deliver shorter mobile copy without duplicating accessible names or body text in the accessibility tree.
3. **E2E Screenshot Destination:** Updated `tests/e2e/stage13-1.spec.ts` to save screenshots to `docs/stages/stage-homepage-refinement/screenshots/after` so historical Stage 13.1 screenshots under `docs/stages/stage-13-1/screenshots/` remain unchanged.
4. **Shared Utility Retention:** Retained `HomeIconCheck` (`PublicPages.tsx`) and `formatDemoRevisitDate` / `getLocalTodayIso` / `addDaysToIso` (`HeroSection.tsx` organised view) to avoid breaking existing consumers.

---

## Confirmation of Unrelated Features

No changes were made to:

- Authentication, session lifecycle, or 10-character password policy
- Floating Quick Save panel
- Authenticated Library, search, filters, categories, tags, or Resource Detail
- AI enrichment, background worker, scheduler, or extraction pipeline
- Reminders, notifications, or transactional emails
- Owner administration, account isolation, RLS, or database migrations (`0001`–`0019`)
- Dependencies (`package.json`, `package-lock.json`), CI workflows (`.github/`), or deployment config (`infra/`, `render.yaml`)

---

## Regression Coverage Restoration (`8f3d6e1` Parity)

Compared `apps/web/src/stage13-1.test.tsx` and `tests/e2e/stage13-1.spec.ts` against baseline `8f3d6e1` and restored all still-applicable regression assertions without modifying application code, visual design, or restoring tests for intentionally removed playground, comparison, sample-card context, or marquee Play/Pause controls:

- **Mobile drawer background inertness:** asserts `#root` receives `inert` while the drawer is open.
- **Drawer keyboard focus containment:** presses `Tab` 8 times while open and asserts focus remains inside `#home-mobile-menu`.
- **Drawer FAQ navigation:** clicks `FAQ` inside the drawer, confirms drawer closure, and asserts `#faq-heading` receives focus.
- **Rapid breakpoint changes during active FLIP animation:** triggers `Organise my links`, rapidly resizes across `[1024, 320, 1440, 390, 1280]`, and asserts clean resting geometry and zero horizontal overflow at `1280px`, `320px`, and restored `1440px`.
- **Expanded viewport sweep:** restored `430px`, `1100px`, and `1920px` while retaining all newly added widths (`414px`, `480px`), covering 12 widths plus `844×390` landscape.
- **Skip-link focus assertion:** restored explicit `expect(skipLink).toBeFocused()` prior to keyboard activation.
- **Runtime reduced-motion preference changes:**
  - Unit (`apps/web/src/stage13-1.test.tsx`): triggers live `matchMedia` change events (`reduce` → `no-preference` → `reduce`) wrapped in `act(...)`, verifying duplicate `ul[aria-hidden="true"]` transitions `0 → 1 → 0` with no Play/Pause button rendered.
  - E2E (`tests/e2e/stage13-1.spec.ts`): toggles `page.emulateMedia({ reducedMotion })` (`reduce` → `no-preference` → `reduce`), verifying `.sd-marquee-track` `animationName` and duplicate list count transition `{ none, 0 } → { running animation, 1 } → { none, 0 }` with zero Play/Pause buttons.

### Verification Results (Post-Restoration)

| Check                   | Command                                                                                               | Result                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Prettier                | `npx prettier --check --end-of-line auto apps/web/src/stage13-1.test.tsx tests/e2e/stage13-1.spec.ts` | Passed                                       |
| Lint                    | `npm run lint`                                                                                        | Passed (0 errors)                            |
| Typecheck               | `npm run typecheck`                                                                                   | Passed (all 5 workspaces)                    |
| Homepage unit tests     | `npx vitest run --project web apps/web/src/stage13-1.test.tsx`                                        | **1 / 1 file, 7 / 7 tests passed** (`4.68s`) |
| Targeted homepage E2E   | `npx playwright test tests/e2e/stage13-1.spec.ts`                                                     | **1 / 1 passed** (`16.3s`)                   |
| Complete Playwright E2E | `npm run test:e2e`                                                                                    | **15 / 15 passed** (`5.8m`)                  |

No regressions were found; no application source files required modification. All regenerated screenshots were restored to preserve the committed visual baseline.
