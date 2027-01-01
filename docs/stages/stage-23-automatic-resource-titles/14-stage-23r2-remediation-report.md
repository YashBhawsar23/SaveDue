# Stage 23-R2 — Final Privacy and Lifecycle Remediation Report

## 1. Context

Baseline commit: `2d4da19` (`Improve automatic title privacy and reliability`) on `feature-testing`.

Independent review confirmed Stage 23-R addressed the majority of findings and identified three remaining targeted defects (`FIX-S23R2-01`, `FIX-S23R2-02`, `FIX-S23R2-03`). All three were resolved with **zero database migrations**, **zero new npm dependencies**, **zero extra AI calls**, and **zero additional browser extension permissions**.

## 2. Implemented Corrections

### FIX-S23R2-01 — Sensitive URL path bypasses & outbound email privacy

- **Files:** `packages/shared/src/resource-title.ts`, `packages/shared/src/notifications.ts`
- Removed the unconditional `EDITORIAL_PREFIX_SEGMENTS` exemption so sensitive action segments (`/share`, `/invite`, `/verify-email`, `/reset-password`, `/s`, `/login`, `/signin`, `/signup`, `/logout`, etc.) are enforced at **every pathname depth**.
- Added raw-segment rejection for encoded path separators (`%2F`, `%5C`) and literal backslashes (`\`), plus decoded checks for `/` and `\`.
- Added matrix-style sensitive parameter detection (`;code=`, `;token=`, `;key=`, etc.) and included `code` in embedded `key=value` detection.
- Preserved legitimate descriptive editorial URLs (`/blog/how-to-implement-password-reset-in-react`, `/docs/understanding-oauth-session-tokens`).
- Saved resource URLs themselves are never rejected or mutated when title derivation falls back to hostname.
- **Deliberate authenticated vs. email policy:** Authenticated in-app views continue showing validated descriptive URL-slug titles; outbound reminder emails (`buildReminderEmailTemplate()`) **intentionally exclude unverified URL-slug-derived titles**, sending only a valid user-authored title, reliable extracted title, or safe hostname (`"Saved resource"` fallback when unavailable).
- **Verified synthetic canaries (all excluded from generated titles and email HTML/plain text):**
  - `/blog/share/RoseGardenAccessCode`
  - `/docs/invite/TeamAlphaCode`
  - `/private%2Fshare%2FRoseGardenAccessCode`
  - `/reset-password%2frose-garden-code`
  - `/auth%5creset%5cRoseGardenAccessCode`
  - `/s/TeamAlphaCode`
  - `/login/TeamAlphaCode`
  - `/share;code=RoseGardenAccessCode`
  - `/docs/engineering-guide/verify-email/TeamAlphaCode`

### FIX-S23R2-02 — Preserve meaningful URL fragments when binding captured titles

- **File:** `apps/web/src/pages/CapturePage.tsx`
- Replaced the custom fragment-stripping comparator in `urlsMatchForCapture()` with the shared `validateAndNormalizeResourceUrl()` from `@saved-resources/shared/resource-url` so there is one canonical URL-equivalence policy.
- Meaningful non-empty fragments are preserved: `https://example.com/app#/job/1` → `https://example.com/app#/job/2` invalidates the captured title, while equivalent normalised URLs (`https://EXAMPLE.COM:443/app#/job/1`) retain it.
- Explicitly entered custom titles remain under user control; dirty-state protection, account switching, and session isolation remain intact.

### FIX-S23R2-03 — Durable retry title-preservation logic

- **File:** `packages/database/src/extractions-repo.ts`
- Replaced `ext.extraction_status === "extracted"` in `persistExtractionResult()` (which was already overwritten to `'queued'`/`'processing'` before persistence) with durable prior title quality evaluation (`hasPriorUsableTitle = prevTitleQuality.usable && prevTitleQuality.sanitized !== null`).
- Also fixed a real latent bug discovered by the new scheduled-retry test: in `requestManualExtraction()`, `preserveExistingResult` now stays `true` when `existing.extracted_title` is non-empty, preventing a retry after a `failed` attempt (`extraction_status = 'failed'`, `extracted_at = NULL`) from deleting the `resource_extractions` row and losing a previously saved good title. URL changes still delete unconditionally.
- Upgraded `apps/api/src/stage23-titles.integration.test.ts` to exercise **genuine scheduled retry generations** (`requestManualExtraction` → fresh generation → fresh `claimJobs` → `beginExtractionAttempt` transitioning `queued` → `processing` → `persistExtractionResult` → `completeJobSucceeded`), covering `limited` expired placeholder, `failed` empty title, generic 1-word downgrade (`"Acme"`), reliable replacement, and in-flight URL-change rejection.

## 3. Changed Files

- `packages/shared/src/resource-title.ts`
- `packages/shared/src/notifications.ts`
- `apps/web/src/pages/CapturePage.tsx`
- `packages/database/src/extractions-repo.ts`
- `packages/shared/src/resource-title.test.ts`
- `apps/web/src/stage23-titles.test.tsx`
- `apps/web/src/capture-page.test.tsx`
- `apps/api/src/stage23-titles.integration.test.ts`
- `tests/e2e/stage23-titles.spec.ts`
- `docs/stages/stage-23-automatic-resource-titles/08-security-and-privacy-assessment.md`
- `docs/stages/stage-23-automatic-resource-titles/12-final-acceptance-matrix.md`
- `docs/stages/stage-23-automatic-resource-titles/14-stage-23r2-remediation-report.md`

## 4. Verification Results

| Check                                                     | Result                                                                                                                                                                     |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prettier (strict LF on all modified files)                | **PASS**                                                                                                                                                                   |
| ESLint (`npm run lint`)                                   | **PASS** (`0` errors, `0` warnings)                                                                                                                                        |
| Typecheck (all 6 workspaces)                              | **PASS** (`0` errors)                                                                                                                                                      |
| Production build + SEO prerender + extension build        | **PASS**                                                                                                                                                                   |
| Extension packaging (`npm run package:extension`)         | **PASS**                                                                                                                                                                   |
| Unit & component suite (`npx vitest run --maxWorkers=1`)  | `77/78` files passed (`578/579`) in full run; sole failure was `stage23-titles.test.tsx:86` (`aajtak.in` → `www.aajtak.in`), fixed and verified **4/4 passed** immediately |
| PostgreSQL integration suite (`npm run test:integration`) | **PASS** — `25/25` files, `132/132` tests (`268.98s`)                                                                                                                      |
| Playwright E2E suite (`npx playwright test`)              | **PASS** — `23/23` tests (`6.0m`)                                                                                                                                          |
| `npm audit --audit-level=low`                             | **PASS** — `found 0 vulnerabilities`                                                                                                                                       |
| `git diff --check`                                        | **PASS**                                                                                                                                                                   |

## 5. Remaining Limitations

- Arbitrary human-readable private access codes placed in non-sensitive arbitrary paths (without sensitive route keywords, matrix params, encodings, or high-entropy structure) cannot always be distinguished heuristically from legitimate titles; outbound reminder emails avoid this risk completely by excluding URL-slug titles.
- SQL sorting (`title-asc`/`title-desc`) still sorts by `COALESCE(user_title, extracted_title, normalised_url)` without a computed URL-slug column migration (`11-known-limitations.md`).
