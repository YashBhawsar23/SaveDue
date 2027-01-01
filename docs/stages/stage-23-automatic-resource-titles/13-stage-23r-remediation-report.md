# Stage 23-R — Remediation Report

## 1. Context

Baseline commit: `2c6286f` (`Implement Stage 23 intelligent resource titles`) on `feature-testing`.

Independent review identified five targeted reliability, privacy, and accuracy defects (`FIX-S23R-01` through `FIX-S23R-05`). All five were resolved with **zero database migrations**, **zero new npm dependencies**, **zero extra AI calls**, and **zero additional browser extension permissions**.

## 2. Findings, Root Causes & Implemented Fixes

### FIX-S23R-01 — Sensitive URL path information entering titles

- **Root cause:** `deriveTitleFromUrlSlug()` ignored query/fragment/credentials only via `URL.pathname`, leaving path-embedded reset/verification tokens, invite/share codes, JWTs, base64url strings, UUIDs, long hex strings, percent-encoded emails, and malformed/ambiguous percent encoding eligible for formatting. `getTitleHostnameLabel()` also returned raw malformed URL strings on parse failure.
- **Fix (`packages/shared/src/resource-title.ts`, `packages/shared/src/notifications.ts`):**
  - Added fail-closed `isSensitiveUrlPathname()`, `hasAmbiguousOrMalformedPercentEncoding()`, and `hasHighEntropyOpaqueToken()` running **before** formatting or splitting.
  - Rejects credentials (`parsed.username || parsed.password`), malformed/double-encoded percent sequences, control bytes, literal/encoded email addresses, JWT-like strings, well-known secret prefixes, UUIDs (standalone or embedded), long hex (`>= 16` chars), base64/base64url/high-entropy opaque tokens, embedded sensitive `key=value` assignments, and sensitive action routes (`/reset-password`, `/verify-email`, `/invite`, `/share`, `/auth`, `/session`, `/token`, `/oauth`, `/callback`, `/sso`, `/recovery`, `/otp`, etc.).
  - Preserves legitimate editorial/educational URLs containing security keywords (e.g. `/blog/how-to-implement-password-reset-in-react`, `/docs/understanding-oauth-session-tokens`).
  - `getTitleHostnameLabel()` returns `"Saved link"` instead of raw malformed/non-http(s) URLs.
  - `buildReminderEmailTemplate()` keeps `"Saved resource"` as its email fallback label when hostname extraction fails.

### FIX-S23R-02 — Browser-captured titles not bound to originating URL

- **Root cause:** `AuthenticatedCaptureForm` seeded `initialTitle` into `title` without tracking its source URL, allowing a captured title from URL A to submit against URL B after editing `Link URL`. The `Title` input also disappeared when cleared.
- **Fix (`apps/web/src/pages/CapturePage.tsx`):**
  - Added `titleSourceUrl`, `isCapturedSuggestion`, `hasEditedTitle`, and `capturedTitleClearedNotice`.
  - Automatically clears the suggested captured title (and displays a clear status hint) whenever the URL changes away from `titleSourceUrl`.
  - Preserves explicitly entered custom titles across URL changes with unambiguous hint text.
  - Renders the optional `Title` field persistently so users can enter, edit, or clear titles at any time (clearing lets SaveDue auto-title).
  - Includes title state in dirty-form protection (`hasDraft`), resets all title state on `handleSaveAnother`, and relies on `key={identityKey}` + cleared `boundSeedTitle` on account switch, sign-out, and session expiry.
  - Double-checks URL match on submit before including `title` in the request payload.

### FIX-S23R-03 — Invalid webpage title rejection & JSON-LD primary entity ranking

- **Root cause:** Error/expired/auth-wall regexes missed common job/content-expiration phrases, and `extractJsonLdTitleCandidates()` traversed arrays/graphs with uniform priority so secondary recommendations could compete with the page's primary entity.
- **Fix (`packages/shared/src/resource-title.ts`, `apps/worker/src/extraction/parser-worker.ts`):**
  - Expanded anchored rejection patterns via `matchesRejectedTitleWithOptionalSiteSuffix()` (optional trailing site suffix capped at `<= 5` words and `<= 45` chars) covering expired/filled/closed/unavailable jobs/positions/listings/content, session expiration, sign-in prompts, browser verification, and access-denied pages.
  - Preserves legitimate articles discussing these errors (e.g. `"How to Fix Job Not Found Errors in a Recruitment Portal"`).
  - JSON-LD traversal now skips `ItemList`/`BreadcrumbList` and secondary containers, only traverses `@graph` and `mainEntity`, boosts entities matching `sourceUrl` (`+12`) or under `mainEntity` (`+8`), and penalises ungrounded JSON-LD titles (`-25` when `bodyWords.size >= 12` and `overlap === 0`).

### FIX-S23R-04 — Preserving meaningful dates, years, product models, and quantities

- **Root cause:** `isOpaqueIdToken()` matched 4-digit years (`\d{4,}`), causing `scorePathSegment()` to shift leading years (`2026`, `2025`, `2027`) off slugs like `2026-12-31-conference-schedule` and `2027-world-cup`. Storage/unit suffixes and job levels also lacked clean formatting.
- **Fix (`packages/shared/src/resource-title.ts`):**
  - Added `isYearToken()` (`1900–2099`) and `isHumanQuantityOrVersionToken()` (`256gb`, `1024gb`, `2tb`, `1080p`, `120hz`, `v18.1`, `4k`, `5g`, etc.) excluded from `isOpaqueIdToken()`.
  - Rejoins leading full ISO dates (`2026-12-31-conference-schedule` → `2026-12-31 Conference Schedule`).
  - Cleanly formats known units (`iphone-15-pro-256gb` → `iPhone 15 Pro 256GB`) and job levels (`senior-l6-backend-engineer` → `Senior L6 Backend Engineer`).
  - Preserves trailing publication-date stripping, PwC, and Aaj Tak regressions verbatim (zero fabricated facts).

### FIX-S23R-05 — Preserving high-quality extracted titles across retries

- **Root cause:** `persistExtractionResult()` only preserved prior rows when `status === "failed" && preservePriorOnFailure`, allowing empty/error/CAPTCHA/login-wall/`limited` retries to overwrite a good `extracted_title`.
- **Fix (`packages/database/src/extractions-repo.ts`):**
  - Reads `extraction_status`, `extracted_title`, `site_name`, and `app.resources.normalised_url` inside the existing locked transaction.
  - Protects an existing usable `extracted_title` from empty, failed, expired/error, CAPTCHA, login-wall, `limited`, or generic 1-word downgrade results **without** preserving unrelated obsolete metadata (`description`, `readable_text`, `word_count`, etc. still update normally).
  - Allows reliable new `extracted` results to replace the previous automatic title cleanly.
  - Stores bounded incoming title verbatim when quality passes (matching existing Stage 09 plain-text escaping test contract; `parser-worker.ts` already sanitises real extracted HTML metadata).
  - Preserves generation fencing, lease validation, `FIX-S9R-04` failed-retry semantics, and URL-change invalidation.

## 3. Changed Files

- `packages/shared/src/resource-title.ts`
- `packages/shared/src/notifications.ts`
- `apps/web/src/pages/CapturePage.tsx`
- `apps/worker/src/extraction/parser-worker.ts`
- `packages/database/src/extractions-repo.ts`
- `packages/shared/src/resource-title.test.ts`
- `apps/worker/src/extraction/title-extraction.test.ts`
- `apps/web/src/stage23-titles.test.tsx`
- `apps/web/src/capture-page.test.tsx`
- `apps/api/src/stage23-titles.integration.test.ts`
- `tests/e2e/stage23-titles.spec.ts`

## 4. Verification Results

| Check                                                     | Result                                                                                                         |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Prettier (strict LF on all modified files)                | **PASS**                                                                                                       |
| ESLint (`npm run lint`)                                   | **PASS** (`0` errors, `0` warnings)                                                                            |
| Typecheck (all 6 workspaces)                              | **PASS** (`0` errors)                                                                                          |
| Production build + SEO prerender + extension build        | **PASS** (`index-*.js`: `343.81 kB` / `104.24 kB` gzip; `home.html`: `55,878 B`; `extension.html`: `15,423 B`) |
| Extension packaging (`npm run package:extension`)         | **PASS**                                                                                                       |
| Unit & component suite (`npx vitest run --maxWorkers=1`)  | **PASS** — `78/78` files, `578/578` tests (`198.07s`)                                                          |
| PostgreSQL integration suite (`npm run test:integration`) | **PASS** — `25/25` files, `132/132` tests (`273.49s`)                                                          |
| Playwright E2E suite (`npx playwright test`)              | **PASS** — `23/23` tests (`5.8m`)                                                                              |
| Dependency audit (`npm audit --audit-level=low`)          | **PASS** — `found 0 vulnerabilities`                                                                           |
| `git diff --check`                                        | **PASS**                                                                                                       |

_Note on whole-repo `npm run format:check`:_ unchanged repository files checked out with Windows CRLF trigger Prettier LF warnings on Windows; all Stage 23-R modified files pass strict LF `npx prettier --check`.

## 5. Deviations & Remaining Limitations

- Kept `"Saved resource"` fallback in `buildReminderEmailTemplate()` to preserve Stage 12/19 reminder email contract while `getTitleHostnameLabel()` safely returns `"Saved link"` for malformed/non-http(s) URLs.
- Kept bounded incoming `title` verbatim in `persistExtractionResult()` after passing `evaluateTitleQuality()` so Stage 09's plain-text escaping test continues verifying raw `<script>` rendering as escaped text; `parser-worker.ts` already sanitises real HTML titles.
- SQL sorting (`title-asc`/`title-desc`) still sorts on `COALESCE(user_title, extracted_title, normalised_url)` without a computed URL-slug column migration (documented in `11-known-limitations.md`).
