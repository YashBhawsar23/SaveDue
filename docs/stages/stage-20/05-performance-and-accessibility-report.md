# Stage 20 — Performance and Accessibility Report

## Production Bundle Sizes (`apps/web/dist/`)

| Asset               | Stage 19.1-R (`f50b47b`)     | Stage 20 (Post Legal Removal)        | Delta                          |
| ------------------- | ---------------------------- | ------------------------------------ | ------------------------------ |
| `index.html`        | `1.72 kB` (`0.82 kB` gz)     | `1.72 kB` (`0.81 kB` gz)             | `-0.01 kB` gz                  |
| `index-*.js`        | `335,837 B` (`101.42 kB` gz) | `334,506 B` (`101.17 kB` gz)         | **`-1,331 B` (`-0.25 kB` gz)** |
| `index-*.css`       | `66,028 B` (`12.35 kB` gz)   | `65.35 kB` (`12.25 kB` gz)           | **`-0.67 kB` (`-0.10 kB` gz)** |
| `dist/sw.js`        | `12,351 B`                   | `12,315 B`                           | `-36 B`                        |
| Total JS chunks     | `32` (incl. `LegalPages`)    | `31` (`OwnerDashboardPage` isolated) | `-1` chunk                     |
| Modules transformed | `263`                        | `262`                                | `-1`                           |

CI bundle-leak check verified zero forbidden server/internal identifiers (`node:fs`, `node:path`, `node:crypto`, `node:http`, `node:url`, `node:process`, `ZodError`, `jsxDEV`, `saved_resources_owner`, `DATABASE_OWNER_URL`) in any client bundle, and confirmed `OwnerDashboardPage-DqtPtT7Q.js` remains strictly lazy-split from `index-B43NzEvl.js`.

## Accessibility & Responsive Verification

- **Automated axe-core (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`):** zero serious/critical violations across all **17 / 17** Playwright E2E tests covering homepage (desktop, mobile, drawer, reduced motion), authentication pages, Dashboard, Library, Resource Detail/Edit, Categories/Tags, Account settings, Quick Save, PWA install controls, offline fallback, and Owner administration.
- **Responsive sweep:** `320px` through `1920px` + `844×390` landscape verified with zero horizontal overflow or card overlap (`stage13-1.spec.ts` + `stage17-1.spec.ts` + `stage19-1-pwa.spec.ts`).
- **Keyboard, focus & motion:** skip-link focus integrity, mobile drawer `inert` + Tab containment, FAQ keyboard toggle, Quick Save focus return, and runtime `prefers-reduced-motion` marquee switching all verified.

## Documented Accessibility Limitations

1. **Homepage marquee Play/Pause removed (`S20-L01`):** By explicit owner refinement request, the manual Play/Pause control was removed from `CategoryMarquee.tsx`. Honouring `prefers-reduced-motion` alone does not necessarily satisfy **WCAG 2.2 SC 2.2.2 (Pause, Stop, Hide)**.
2. **Automated axe scans do not prove complete WCAG conformance:** Manual screen-reader testing (NVDA/VoiceOver) across real assistive technologies has not been re-run in Stage 20.
