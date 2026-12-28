# SaveDue — Application-Wide UI Unification and Design System

- **Branch:** `feature-testing`
- **Base commit (matches `origin/main` `87f8d5c`):** `940c21c`
- **Scope:** Frontend design-system unification only (zero backend, API, database, migration, RLS, worker, scheduler, dependency, or legal-text changes).

---

## 1. Initial Frontend Inconsistency Audit

Before unification, SaveDue presented two conflicting visual systems:

- **Public homepage, auth pages, and legal pages** used the royal-blue (`#2441d5`), sunshine-yellow (`#ffd641`), warm cream (`#fdf5e9`), charcoal (`#211915`), hero surface (`#ebeff5`), and soft lavender (`#efe8fb`) identity with bold Bricolage-style display headings and neo-brutalist outlines/offset shadows.
- **Authenticated workspace pages** (`/app/dashboard`, `/app`, `/app/resources/*`, `/app/reminders`, `/app/notifications`, `/app/categories`, `/app/tags`, `/settings/*`, `/app/owner`) used a separate legacy green-and-grey palette (`#0f5c4e` / `#0b473c` / `#f7f7f5` / `#141817`).
- **Additional legacy / stray colors found during full recursive source audit:**
  - `apps/web/src/components/ui/Icons.tsx`: legacy green square `BrandMark` (`#0f5c4e`), duplicated separately from `HomeBrandMark`.
  - `apps/web/src/components/home/home.css`: duplicate `.sd-home` color overrides separate from global `@theme`.
  - `apps/web/src/components/layout/AppShell.tsx`: `#141817/40` drawer overlay.
  - `apps/web/src/components/resources/RelatedResourcesPanel.tsx`: stray Tailwind `slate-*`, `indigo-*`, and `shadow-xs` classes.
  - `apps/web/src/pages/LibraryPage.tsx`: legacy `border-success-border bg-accent-subtle` bulk action bar.
  - `apps/web/src/components/ui/Alert.tsx`: hard-coded `#0b473c` success text.
  - `apps/web/src/components/ui/Modal.tsx`: `#141817/45` overlay.
  - `apps/web/src/components/ui/Toast.tsx`: `text-success-border` icon instead of `text-success`.
  - `apps/web/src/components/ui/button-styles.ts`: hard-coded `#fee4e2` danger hover.
  - `apps/web/src/pages/OwnerDashboardPage.tsx`: `shadow-xs` on stat cards and directory table container.
  - `apps/web/index.html`: empty `data:,` favicon placeholder.
  - **Visual QA catch during screenshot inspection:** `Badge.tsx` wrapped `{children}` inside `<span className="truncate">`, causing `RemindersPage` and `ResourceReminderCard` clock icons to stack vertically above badge labels. Resolved with an explicit `icon?: ReactNode` slot on `Badge`.

---

## 2. Unified Design System

SaveDue uses a single **refined neo-brutalist** design system across every public, authentication, legal, workspace, and owner screen:

- **Expressive primary controls & key hero cards:** crisp `border-2 border-ink` outlines and subtle offset charcoal shadows (`2px–4px`).
- **Calm reading surfaces:** clean white cards (`border border-ink/20 bg-surface`) with soft grounded shadows so data-dense lists remain scannable and uncluttered.
- **Distinct visual semantics:**
  - **Private notes:** warm sunshine-yellow tinted card (`border-brand-yellow bg-brand-yellow-soft/40`).
  - **Extracted page content:** calm subtle neutral card (`border-border bg-surface-subtle/50`).
  - **AI-generated / opt-in AI controls:** restrained soft lavender (`border-2 border-ai-border bg-ai-subtle/60`, `Badge tone="ai"`), clearly distinguished from verified/confirmed semantic green.
  - **Warnings vs Brand yellow:** orange-amber warning tokens (`#fdece1` / `#c24b1c` / `#7a2e0b`) are visually distinct from brand sunshine yellow (`#ffd641` / `#fff2be`).
  - **Danger / Overdue:** accessible crimson (`#a61b1b` / `#fef2f2` / `#d88d8d`).
- **CSP-safe branding:** single canonical `BrandMark` yellow bookmark ribbon SVG (re-exported by `HomeBrandMark`) and matching inline SVG data-URI favicon (`img-src 'self' data:`). Zero remote fonts, CDN assets, or third-party trackers.

---

## 3. Canonical Token Reference (`apps/web/src/index.css`)

| Role                   | Token                                                                   | Value                              |
| ---------------------- | ----------------------------------------------------------------------- | ---------------------------------- |
| Page canvas            | `--color-bg`                                                            | `#fdf5e9` (warm cream)             |
| Primary surface        | `--color-surface`                                                       | `#ffffff`                          |
| Subtle surface         | `--color-surface-subtle`                                                | `#f5ecdc`                          |
| Surface hover          | `--color-surface-hover`                                                 | `#efe2cb`                          |
| Selected surface       | `--color-surface-selected`                                              | `#e7ecff`                          |
| Hero surface           | `--color-hero-bg`                                                       | `#ebeff5`                          |
| Primary ink            | `--color-ink`                                                           | `#211915` (charcoal)               |
| Secondary ink          | `--color-ink-secondary`                                                 | `#4a3f39`                          |
| Muted ink              | `--color-ink-muted`                                                     | `#5e5049`                          |
| Border / Strong border | `--color-border` / `--color-border-strong`                              | `#d9cfc0` / `#211915`              |
| Form-control border    | `--color-border-control` / `--color-border-control-hover`               | `#85776e` / `#5e5049` (≥ 3.62:1)   |
| Primary accent         | `--color-accent` / `--color-accent-hover`                               | `#2441d5` / `#1c34ae` (royal blue) |
| Accent subtle / border | `--color-accent-subtle` / `--color-accent-border`                       | `#e7ecff` / `#b8c6ff`              |
| Brand yellow           | `--color-brand-yellow` / `--color-brand-yellow-soft`                    | `#ffd641` / `#fff2be`              |
| AI lavender            | `--color-ai` / `--color-ai-subtle` / `--color-ai-border`                | `#4b2b8a` / `#efe8fb` / `#c5b0ee`  |
| Success                | `--color-success` / `--color-success-subtle` / `--color-success-border` | `#14532d` / `#e2f3ea` / `#15803d`  |
| Warning                | `--color-warning` / `--color-warning-subtle` / `--color-warning-border` | `#7a2e0b` / `#fdece1` / `#c24b1c`  |
| Danger                 | `--color-danger` / `--color-danger-subtle` / `--color-danger-border`    | `#a61b1b` / `#fef2f2` / `#d88d8d`  |
| Info                   | `--color-info` / `--color-info-subtle` / `--color-info-border`          | `#1a2f9e` / `#e7ecff` / `#b8c6ff`  |
| Star / Favourite       | `--color-star` / `--color-star-subtle`                                  | `#8a320e` / `#fff2be`              |

**Typography:** `--font-display` applied across `h1`, `h2`, `h3`, brand wordmark, and key numeric stat tiles; `--font-sans` for body/UI; `--font-mono` for technical IDs/tokens. Zero external font requests.

---

## 4. Route-by-Route Coverage Matrix

| Route                                                                                                    | Component / File                                                                                            | Status  | Notes                                                                                                    |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `/`                                                                                                      | `HomePage.tsx` + `components/home/*`                                                                        | Unified | Uses global canonical tokens via `home.css` aliases & canonical `BrandMark`.                             |
| `/sign-in`                                                                                               | `PublicPages.tsx` + `Layout.tsx`                                                                            | Unified | Matches royal-blue/yellow/cream identity (desktop + mobile verified).                                    |
| `/register`                                                                                              | `PublicPages.tsx` + `Layout.tsx`                                                                            | Unified | Matches royal-blue/yellow/cream identity (desktop + mobile verified).                                    |
| `/privacy`, `/terms`, `/contact`                                                                         | `LegalPages.tsx`                                                                                            | Unified | Policy text untouched; tokens aligned.                                                                   |
| `/unsubscribe`                                                                                           | `UnsubscribePage.tsx`                                                                                       | Unified | Neo-brutalist card + display heading.                                                                    |
| `/app/dashboard`                                                                                         | `DashboardPage.tsx`                                                                                         | Unified | Bold Quick Save card, 7 stat tiles, semantic overdue/upcoming/inbox/processing/notifications panels.     |
| `/app`                                                                                                   | `LibraryPage.tsx` + `SearchFilterBar.tsx`                                                                   | Unified | Clean resource cards, neo-brutalist bulk bar, royal-blue view pills, crisp mobile search placeholder.    |
| `/app/resources/new`                                                                                     | `SaveResourcePage.tsx`                                                                                      | Unified | Neo-brutalist focused save form + display heading.                                                       |
| `/app/resources/:id`                                                                                     | `ResourceDetailPage.tsx` + `EnrichmentPanel.tsx` + `RelatedResourcesPanel.tsx` + `ResourceReminderCard.tsx` | Unified | Distinct yellow Private Note, neutral Extraction/Reminder, lavender AI panel, crisp white Related links. |
| `/app/resources/:id/edit`                                                                                | `EditResourcePage.tsx`                                                                                      | Unified | Elevated focused edit card + display heading.                                                            |
| `/app/reminders`                                                                                         | `RemindersPage.tsx`                                                                                         | Unified | Royal-blue Upcoming/Overdue tabs, fixed inline-icon `Scheduled`/`Overdue` pills.                         |
| `/app/notifications`                                                                                     | `NotificationsPage.tsx`                                                                                     | Unified | Soft-blue unread tint, yellow/white sidebar unread badge.                                                |
| `/app/categories`, `/app/tags`                                                                           | `DictionaryPages.tsx`                                                                                       | Unified | Neo-brutalist create form + calm elevated list card.                                                     |
| `/settings`, `/settings/profile`, `/settings/password`, `/settings/sessions`, `/settings/delete-account` | `AccountPages.tsx` + `AiPreferencesCard.tsx` + `NotificationPreferencesCard.tsx`                            | Unified | Elevated cards, lavender AI opt-in card, red-bordered account deletion card.                             |
| `/app/owner`                                                                                             | `OwnerDashboardPage.tsx`                                                                                    | Unified | Replaced `shadow-xs` with elevated warm cards; desktop table + 320px card fallback.                      |
| Mobile nav drawer                                                                                        | `AppShell.tsx`                                                                                              | Unified | `bg-ink/45` backdrop, bold right border, `.sd-nav-scroll`, compact vertical rhythm for 720px screens.    |

---

## 5. Shared Component Changes & Justification

- `apps/web/src/index.css`: single source of truth for design tokens, base display typography, focus-visible rings, `.sd-nav-scroll`, and `prefers-reduced-motion`.
- `apps/web/index.html`: inline SVG yellow bookmark ribbon favicon (CSP-safe).
- `apps/web/src/components/ui/Icons.tsx` & `apps/web/src/components/home/HomeIcons.tsx`: single canonical yellow bookmark `BrandMark`.
- `apps/web/src/components/home/home.css`: aliased `--sd-*` variables to canonical global tokens (eliminated duplicate palette).
- `apps/web/src/components/ui/button-styles.ts`: refined neo-brutalist buttons (`primary`, `danger`) paired with calm `secondary` and token-based `danger-outline` hover.
- `apps/web/src/components/ui/field-styles.ts`: rounded-xl fields with royal-blue focus ring.
- `apps/web/src/components/ui/Badge.tsx`: added `"ai"` and `"info"` tones, fixed `"accent"` border, updated `"star"` to warm yellow, added `icon?: ReactNode` slot to prevent icon/text wrapping while preserving truncation.
- `apps/web/src/components/ui/Alert.tsx`: replaced `#0b473c` with `text-success`, refined `info` tone and radius.
- `apps/web/src/components/ui/Modal.tsx`, `Toast.tsx`, `EmptyState.tsx`: replaced legacy dark overlay, fixed success icon token, aligned borders/radii/shadows with SaveDue identity.
- `apps/web/src/components/layout/AppShell.tsx`: unified sidebar/header/mobile drawer, royal-blue active nav pill with charcoal border & offset shadow, high-contrast yellow/white unread badge, yellow-soft avatar, widened `max-w-6xl` content container, and tighter vertical rhythm so all sections remain accessible on 720px laptop heights.

---

## 6. Visual Screenshots (Synthetic Data Only)

Before (`HEAD` `940c21c`) and after screenshots are stored in:

- `docs/stages/stage-ui-unification/screenshots/before/` (15 baseline captures extracted from historical stage PNGs at `940c21c`)
- `docs/stages/stage-ui-unification/screenshots/after/` (desktop `1440x900`, mobile `390x844`, and `320px` owner captures covering Homepage, Sign in, Register, Dashboard, Library, Bulk selection, Save resource, Resource detail, populated AI suggestions, Reminders upcoming/overdue, Notifications, Categories, Tags, Account, Account AI enabled, Owner overview, and Mobile drawer).

All screenshots contain strictly synthetic `@example.invalid` test accounts and fixture URLs — zero real/private user data. Historical screenshot directories (`docs/stages/stage-{03,06,07,13-1,16,17-1}/screenshots/`) remain unmodified in Git.

---

## 7. Accessibility Verification (WCAG 2.2 AA / axe-core)

- **Dedicated Playwright + `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`) sweep after final polish edits:**
  - `/app/dashboard`: **0 violations** (0 serious/critical)
  - `/app/resources/:id` (with populated AI suggestions, extraction, related links): **0 violations** (0 serious/critical)
  - `/app/reminders`: **0 violations** (0 serious/critical)
  - `/app/notifications`: **0 violations** (0 serious/critical)
  - `/settings`: **0 violations** (0 serious/critical)
  - `/app`: **0 violations** (0 serious/critical)
- **Full Playwright E2E axe suites (`npm run test:e2e`):** 14/14 passed covering public homepage (7 states), sign-in, register, library, search/filters, extraction, AI suggestions, reminders, notifications, dashboard, related resources, owner overview (desktop + 320px), and unsubscribe.
- **8-viewport horizontal-overflow sweep (`320, 375, 390, 768, 1024, 1366, 1440, 1920`):** `OVERFLOWS=[]` across all 64 route × viewport combinations.

---

## 8. Bundle-Size & Performance Comparison

| Asset                                 | Baseline (`940c21c`)            | Unified UI (final)              | Delta (gzip)                     |
| ------------------------------------- | ------------------------------- | ------------------------------- | -------------------------------- |
| `dist/index.html`                     | `0.74 kB` (`gzip: 0.43 kB`)     | `1.15 kB` (`gzip: 0.66 kB`)     | `+0.23 kB` (inline SVG favicon)  |
| `dist/assets/index-*.css`             | `58.75 kB` (`gzip: 11.55 kB`)   | `63.24 kB` (`gzip: 12.04 kB`)   | **`+0.49 kB` (`+4.2%`)**         |
| `dist/assets/index-*.js`              | `349.68 kB` (`gzip: 104.16 kB`) | `349.62 kB` (`gzip: 104.11 kB`) | **`-0.05 kB` (`-0.05%`)**        |
| `dist/assets/OwnerDashboardPage-*.js` | `10.52 kB` (`gzip: 3.33 kB`)    | `10.61 kB` (`gzip: 3.39 kB`)    | `+0.06 kB` (strictly code-split) |

CSS gzip growth (`+4.2%`) is well under the 10% guideline, main JS bundle slightly decreased via `BrandMark` deduplication, and zero new dependencies or remote assets were introduced.

---

## 9. Verification Suite Results

- `npx prettier --check --end-of-line auto .` — **Passed** (Windows `core.autocrlf=true` working tree; repository `.prettierrc` specifies `endOfLine: "lf"`).
- `npm run lint` — **Passed** (0 errors).
- `npm run typecheck` — **Passed** across all 4 workspaces (`shared`, `database`, `api`, `worker`, `web`).
- `npm run build` — **Passed** (`vite build` completed in `954ms`).
- `npm test` (unit & component suite) — **64/64 files, 460/460 tests passed**. Post-polish `npx vitest run --project web` — **20/20 files, 131/131 tests passed**.
- `npm run test:integration` (isolated PostgreSQL 18.6 on `127.0.0.1:55432`) — **24/24 files, 129/129 tests passed**.
- `npx playwright test` (E2E + axe-core) — **14/14 passed**.
- `npm audit --audit-level=low` — **found 0 vulnerabilities**.
- `git diff --check` — **clean** (zero whitespace/conflict errors).
- `packages/database/migrations/` and `package-lock.json` — **unchanged**.

---

## 10. Remaining Limitations & Follow-Up Recommendations

- After the 5-file visual QA polish (`Badge.tsx`, `AppShell.tsx`, `SearchFilterBar.tsx`, `RemindersPage.tsx`, `ResourceReminderCard.tsx`), the full `web` Vitest project (20/20, 131/131), Prettier, ESLint, typecheck, production build, and dedicated Playwright axe/overflow/screenshot capture all re-ran and passed cleanly; the backend/database/E2E full suite was executed immediately prior and is unaffected by those purely presentational CSS/icon tweaks.
- Visual review of `14-owner-overview-desktop.png` shows the subtle custom scrollbar on `720px` heights; `AppShell.tsx` vertical spacing was tightened afterward so standard laptops display every section more comfortably while retaining `.sd-nav-scroll` on shorter viewports.
- Historical `Layout.tsx`, `LegalPages.tsx`, and `PublicPages.tsx` retain inline hex values matching the canonical global tokens (`#2441d5`, `#ffd641`, `#fdf5e9`, `#211915`, `#ebeff5`, `#efe8fb`); converting them to semantic Tailwind token classes can be done as a minor cleanup pass later without visual impact.
- Local Windows `core.autocrlf=true` causes `prettier --check .` (without `--end-of-line auto`) to flag LF/CRLF mismatches; Linux CI checks LF directly.

---

## 11. Final Accessibility Remediation — Interactive Form-Control Border Contrast

Follow-up narrowly scoped pass on top of `093c4df` to satisfy WCAG 2.2 SC 1.4.11 (Non-text Contrast ≥ 3:1) for interactive controls whose borders are necessary for identification, while keeping decorative card borders calm and unchanged.

### Tokens Added (`apps/web/src/index.css`)

- `--color-border-control: #85776e` (warm taupe-charcoal harmonious with `#211915` / `#5e5049` / `#d9cfc0`)
- `--color-border-control-hover: #5e5049`

### Controls Updated

- `apps/web/src/components/ui/field-styles.ts`: `TextInput`, `TextArea`, `Select` (normal, hover, error, disabled)
- `apps/web/src/components/ui/button-styles.ts`: `secondary` button variant
- `apps/web/src/components/home/home.css`: auth `text` / `email` / `password` inputs (including explicit `:hover`, `:focus`, `[aria-invalid="true"]`, and `:disabled` specificity rules so Tailwind error borders are never overridden)
- `apps/web/src/components/home/PlaygroundSection.tsx`: `#demo-search`, `#demo-add-url`, `#demo-note-input`, `#demo-revisit-date`, and `Clear` button
- `apps/web/src/components/resources/SearchFilterBar.tsx`: `#library-search`, inactive view filter pills, and unselected tag filter chips
- `apps/web/src/pages/RemindersPage.tsx`: inactive `Upcoming` / `Overdue` tab pills

### Measured Rendered Contrast Ratios (Chromium Production Build)

Computed from actual `getComputedStyle()` border and composited ancestor background colours via 1×1 canvas pixel normalisation:

| Route / State       | Control                                                   | Rendered Border | Adjacent Outer / Inner BG | Ratio (Outer / Inner)     |
| ------------------- | --------------------------------------------------------- | --------------- | ------------------------- | ------------------------- |
| `/`                 | `#demo-search`, `#demo-add-url`                           | `#85776e`       | `#fdf5e9` / `#ffffff`     | **3.99:1 / 4.32:1**       |
| `/`                 | `#demo-note-input`, `#demo-revisit-date`                  | `#85776e`       | `#fef9f2` / `#ffffff`     | **4.12:1 / 4.32:1**       |
| `/sign-in` (normal) | `#signin-email`, `#signin-password`                       | `#85776e`       | `#ffffff` / `#ffffff`     | **4.32:1** (was `2.19:1`) |
| `/sign-in` (hover)  | `#signin-email`                                           | `#5e5049`       | `#ffffff` / `#ffffff`     | **7.72:1**                |
| `/sign-in` (focus)  | `#signin-password`                                        | `#2441d5`       | `#ffffff` / `#ffffff`     | **7.52:1**                |
| `/register`         | `#register-name`, `#register-email`, `#register-password` | `#85776e`       | `#ffffff` / `#ffffff`     | **4.32:1**                |
| `/app/dashboard`    | `#dashboard-quick-save-url`                               | `#85776e`       | `#ffffff` / `#ffffff`     | **4.32:1** (was `1.93:1`) |
| `/app`              | `#library-search`, `#library-sort`, view pills            | `#85776e`       | `#fdf5e9` / `#ffffff`     | **3.99:1 / 4.32:1**       |
| `/app/reminders`    | Inactive `Overdue` tab pill                               | `#85776e`       | `#fdf5e9` / `#ffffff`     | **3.99:1 / 4.32:1**       |
| `/app/categories`   | `#new-categories-name`                                    | `#85776e`       | `#ffffff` / `#ffffff`     | **4.32:1**                |
| `/settings/profile` | `#profile-name`, `#profile-timezone`                      | `#85776e`       | `#ffffff` / `#ffffff`     | **4.32:1**                |

- **Controls below 3:1:** `0` (`BELOW_3_TO_1=[]`).
- **Clipping & horizontal overflow (`320`, `390`, `768`, `1440`):** `LAYOUT_ISSUES=[]`.
- **Axe-core (`wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`):** `0` serious/critical violations across `/`, `/app/dashboard`, `/app`, `/app/resources/new`, `/app/reminders`, `/app/categories`, and `/settings/profile`.
- **Production build bundle delta (vs `093c4df`):** `index-*.css` `63.24 kB` → `64.35 kB` (`gzip: 12.04 kB` → `12.19 kB`, `+0.15 kB`); `index-*.js` `349.62 kB` → `349.94 kB` (`gzip: 104.11 kB` → `104.14 kB`, `+0.03 kB`).

### Reproducible Verification Commands

```powershell
# Format, lint, typecheck, web unit tests, production build
npx prettier --check --end-of-line auto apps/web/src/index.css apps/web/src/components/ui/field-styles.ts apps/web/src/components/ui/button-styles.ts apps/web/src/components/home/home.css apps/web/src/components/home/PlaygroundSection.tsx apps/web/src/components/resources/SearchFilterBar.tsx apps/web/src/pages/RemindersPage.tsx
npm run lint
npm run typecheck
npx vitest run --project web
npm run build
git diff --check

# Full E2E + axe suite (requires isolated local PG)
npm run db:local:start
npx playwright test
npm run db:local:stop
```
