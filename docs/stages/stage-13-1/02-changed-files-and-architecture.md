# Stage 13.1 — Changed Files and Architecture

## 1. Architectural Boundaries

- **Scoped styling:** All homepage CSS variables, layout utilities, FLIP helpers, marquee keyframes, accordion transitions, and `prefers-reduced-motion` overrides live in [`apps/web/src/components/home/home.css`](file:///F:/saved-resources/apps/web/src/components/home/home.css) under `.sd-home`.
- **Route isolation:** [`apps/web/src/App.tsx`](file:///F:/saved-resources/apps/web/src/App.tsx) renders `<HomePage />` directly on `/` without wrapping it in the authenticated/auth `<Layout />`. All other routes (`/register`, `/sign-in`, `/app/*`, etc.) retain their existing Stage 06–13 shell unchanged.
- **Data & network isolation:** The hero transformation and interactive playground consume deterministic local fixture data from [`apps/web/src/components/home/home-data.ts`](file:///F:/saved-resources/apps/web/src/components/home/home-data.ts) anchored to `DEMO_REFERENCE_DATE = "2026-12-26"`. Sample URL additions reuse the shared browser-safe `validateAndNormalizeResourceUrl` helper. Zero `localStorage` writes, zero external requests, and zero non-auth API calls occur on `/`.
- **Cross-element FLIP continuity:** [`HeroSection.tsx`](file:///F:/saved-resources/apps/web/src/components/home/HeroSection.tsx) renders non-interactive `<div>` preview cards while scattered and interactive `<button>` disclosure cards while organised. Because element tags and parent containers change between states, it captures `DOMRect` + computed `transform` snapshots keyed by `item.id` prior to toggling, animates position/scale/rotation deltas via Web Animations API (`Element.animate()`), and cancels in-flight animations cleanly on rapid toggle, breakpoint resize, or unmount.
- **Zero new dependencies / migrations:** `package-lock.json`, runtime dependencies, and migrations `0001`–`0014` are untouched.

## 2. Stage 13.1 New Files

### Homepage components & assets (`apps/web/src/`)

- [`apps/web/src/pages/HomePage.tsx`](file:///F:/saved-resources/apps/web/src/pages/HomePage.tsx) — Page shell with skip link, `<header>`, `<main id="main-content">`, `<footer>`, and direct `#hash` scroll handling.
- [`apps/web/src/components/home/home.css`](file:///F:/saved-resources/apps/web/src/components/home/home.css) — Scoped `.sd-home` design tokens, Playful Functionalism palette, FLIP/marquee/accordion styles, and reduced-motion overrides.
- [`apps/web/src/components/home/home-data.ts`](file:///F:/saved-resources/apps/web/src/components/home/home-data.ts) — 10 deterministic hero sample resources (6 flagged `showOnMobileHero`), 4 categories, marquee labels, comparison rows, FAQ items, and `formatDemoRevisitDate`.
- [`apps/web/src/components/home/home-utils.ts`](file:///F:/saved-resources/apps/web/src/components/home/home-utils.ts) — `scrollToHomeSection` and `prefersReducedMotion`.
- [`apps/web/src/components/home/HomeIcons.tsx`](file:///F:/saved-resources/apps/web/src/components/home/HomeIcons.tsx) — Brand mark, underline SVG, spark accent, category icons, and UI icons (zero external icon assets).
- [`apps/web/src/components/home/HomeHeader.tsx`](file:///F:/saved-resources/apps/web/src/components/home/HomeHeader.tsx)
- [`apps/web/src/components/home/HeroSection.tsx`](file:///F:/saved-resources/apps/web/src/components/home/HeroSection.tsx)
- [`apps/web/src/components/home/CategoryMarquee.tsx`](file:///F:/saved-resources/apps/web/src/components/home/CategoryMarquee.tsx)
- [`apps/web/src/components/home/WorkflowSection.tsx`](file:///F:/saved-resources/apps/web/src/components/home/WorkflowSection.tsx)
- [`apps/web/src/components/home/PlaygroundSection.tsx`](file:///F:/saved-resources/apps/web/src/components/home/PlaygroundSection.tsx)
- [`apps/web/src/components/home/ComparisonSection.tsx`](file:///F:/saved-resources/apps/web/src/components/home/ComparisonSection.tsx)
- [`apps/web/src/components/home/PrivacyTrustSection.tsx`](file:///F:/saved-resources/apps/web/src/components/home/PrivacyTrustSection.tsx)
- [`apps/web/src/components/home/FounderStorySection.tsx`](file:///F:/saved-resources/apps/web/src/components/home/FounderStorySection.tsx)
- [`apps/web/src/components/home/FaqSection.tsx`](file:///F:/saved-resources/apps/web/src/components/home/FaqSection.tsx)
- [`apps/web/src/components/home/FinalCtaSection.tsx`](file:///F:/saved-resources/apps/web/src/components/home/FinalCtaSection.tsx)
- [`apps/web/src/components/home/HomeFooter.tsx`](file:///F:/saved-resources/apps/web/src/components/home/HomeFooter.tsx)

### Tests

- [`apps/web/src/stage13-1.test.tsx`](file:///F:/saved-resources/apps/web/src/stage13-1.test.tsx) — Unit & component tests for hero identity preservation, rapid toggle/reverse, isolated playground lifecycle, FAQ/marquee controls, and footer link hygiene.
- [`tests/e2e/stage13-1.spec.ts`](file:///F:/saved-resources/tests/e2e/stage13-1.spec.ts) — Playwright E2E covering hero FLIP, reverse, card disclosure, playground isolation, 9 widths + landscape overflow sweep, reduced motion, mobile menu Escape close, axe WCAG 2.0/2.1/2.2 A+AA, zero non-auth API calls, and all 7 screenshot captures.

### Documentation & visual evidence

- `docs/stages/stage-13-1/01-implementation-summary.md` through `06-remaining-limitations.md`
- `docs/stages/stage-13-1/screenshots/01-desktop-hero-scattered.png` through `07-desktop-reduced-motion.png`

## 3. Stage 13.1 Modified Files

- [`apps/web/src/App.tsx`](file:///F:/saved-resources/apps/web/src/App.tsx) — Routes `/` to `<HomePage />` outside `<Layout>` with page title `"SaveDue — Save What Matters. Revisit When It Counts."`.
- [`apps/web/index.html`](file:///F:/saved-resources/apps/web/index.html) — Updated `<title>` and `<meta name="description">`; zero invented domain or canonical URL.
- [`apps/web/src/App.test.tsx`](file:///F:/saved-resources/apps/web/src/App.test.tsx) — Updated root-route assertions for the official homepage.
- [`tests/e2e/auth.spec.ts`](file:///F:/saved-resources/tests/e2e/auth.spec.ts) — Updated mobile CTA navigation to open the mobile drawer and click `Get started`.
- [`tests/e2e/stage06.spec.ts`](file:///F:/saved-resources/tests/e2e/stage06.spec.ts) — Updated root-route selectors for the official homepage.
- [`scripts/review-archive.mjs`](file:///F:/saved-resources/scripts/review-archive.mjs) — Extended with `--stage 13-1` (mixed-scope file; pre-existing `private-beta` branch preserved).

## 4. Pre-Existing Uncommitted Private-Beta Files Preserved Untouched

- `.env.example`, `package.json`, `render.yaml`, `docs/deployment/`
- `apps/api/src/{app,config,email,index}.ts`, `apps/api/src/{beta-access.integration.test,private-beta.test,static-web}.ts`
- `apps/web/vite.config.ts` (`envDir` / `sourcemap` hunk)
- `scripts/{db-migrate-prod,measure-prod-memory}.mjs`
