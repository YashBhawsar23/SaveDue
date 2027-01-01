# Stage 22 — Performance and Accessibility Report

## 1. Bundle & Asset Size Impact

| Asset                              | Size (bytes) | Gzip (Vite) | Notes                                                                                    |
| ---------------------------------- | ------------ | ----------- | ---------------------------------------------------------------------------------------- |
| `apps/web/dist/index.html`         | `1,298`      | ~`0.54` kB  | Neutral non-indexable fallback shell (smaller than pre-Stage 22 `1,697` B live shell)    |
| `apps/web/dist/seo/home.html`      | `55,878`     | —           | Build-time prerendered `/` including full semantic HTML, metadata, OG, Twitter & JSON-LD |
| `apps/web/dist/seo/extension.html` | `15,338`     | —           | Build-time prerendered `/extension` including full semantic HTML & `SoftwareApplication` |
| `apps/web/dist/assets/index-*.js`  | `343,378`    | `104.06` kB | Main entry JS bundle (includes shared SEO policy + `<head>` sync helper)                 |
| `apps/web/dist/assets/index-*.css` | `66,412`     | `12.44` kB  | Main CSS bundle (includes Tailwind `inkClass` tokens replacing 4 inline styles)          |
| `apps/web/dist/sw.js`              | `12,753`     | —           | Service worker precache allowlist unchanged (does not precache SEO HTML or OG artwork)   |
| `apps/web/public/og-image.png`     | `169,640`    | —           | `1200 × 630` PNG social preview image (only fetched by social scrapers, never app shell) |
| `apps/web/public/favicon.svg`      | `396`        | —           | Crawlable vector bookmark icon                                                           |
| `apps/web/public/favicon.ico`      | `3,978`      | —           | Multi-size (`16`, `32`, `48`) fallback favicon                                           |

- **Runtime server memory impact:** Negligible — `dist/seo/home.html` (~55 KB) and `dist/seo/extension.html` (~15 KB) are read once at Fastify startup alongside `robots.txt` and `sitemap.xml` buffers (~100 KB total resident overhead).
- **Hydration mismatch avoidance:** Retaining `createRoot()` avoids React hydration warnings across visitor timezones and mobile/desktop viewport breakpoints while still delivering instant first-paint HTML to non-JS crawlers.
- **No external runtime calls:** All prerendering happens strictly at build time (`scripts/prerender-seo.mjs`), removing temporary SSR bundles in a `finally` block under `apps/web/node_modules/.cache`.

## 2. Accessibility & Responsive Verification

Verified in Chromium via `tests/e2e/stage22-seo.spec.ts` and `tests/e2e/stage13-1.spec.ts`:

- **axe-core (`/`):** `0` violations at `1440 × 900`.
- **axe-core (`/extension`):** `0` violations at `1440 × 900`.
- **Horizontal overflow (`scrollWidth - innerWidth <= 1`):** Passed on both `/` and `/extension` across all 6 viewports:
  - `320 × 740`
  - `390 × 844`
  - `480 × 800`
  - `768 × 1024`
  - `1024 × 768`
  - `1440 × 900`
- **No-JavaScript readability:** Both `/` and `/extension` expose full `<h1>`, semantic headings, landmarks, navigation links, and structured content with JavaScript disabled, with full pastel badge colours intact after replacing inline styles in `HeroSection.tsx`.
- **Existing homepage regression suite (`stage13-1.spec.ts`):** Passed completely (`31.9s`), covering hero scatter/organise FLIP transitions, mobile drawer inertness and focus trap, FAQ navigation, reduced-motion marquee behaviour, and axe-core checks.
