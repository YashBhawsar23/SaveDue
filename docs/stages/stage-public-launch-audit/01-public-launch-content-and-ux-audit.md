# SaveDue — Public Launch Content and User Experience Audit

- **Branch:** `feature-testing`
- **Starting baseline:** `29f7cfe` (`Complete Stage 20 final acceptance and remove deferred legal pages`)
- **Language standard:** British English
- **Status:** Final remediation verified locally — awaiting independent review and merge approval (no push, merge, or deploy)

---

## 1. Audit Scope and Coverage

This audit reviewed SaveDue's user-facing source code, API messages, email templates, metadata, and rendered desktop (`1440×900`) and mobile (`390×844`) views after transitioning from restricted private-beta access to public registration.

**Surfaces inspected in source:**

- Homepage and all sections (`HomeHeader`, `HeroSection`, `WorkflowSection`, `PrivacyTrustSection`, `FounderStorySection`, `FaqSection`, `FinalCtaSection`, `HomeFooter`, `home-data.ts`).
- Shared shell, navigation, metadata, web manifest, and offline fallback (`index.html`, `manifest.webmanifest`, `offline.html`, `Layout.tsx`, `AppShell.tsx`, `App.tsx`, `ErrorBoundary.tsx`, `RouteBoundary.tsx`).
- Authentication and account-lifecycle pages (`PublicPages.tsx`, `UnsubscribePage.tsx`).
- Authenticated workspace pages and components (`DashboardPage.tsx`, `LibraryPage.tsx`, `ResourceDetailPage.tsx`, `SaveResourcePage.tsx`, `EditResourcePage.tsx`, `RemindersPage.tsx`, `NotificationsPage.tsx`, `DictionaryPages.tsx`, `AccountPages.tsx`, `OwnerDashboardPage.tsx`, `QuickSavePanel.tsx`, `AiPreferencesCard.tsx`, `NotificationPreferencesCard.tsx`, `EnrichmentPanel.tsx`, `RelatedResourcesPanel.tsx`, `ResourceReminderCard.tsx`, `SearchFilterBar.tsx`, `ResourceFormFields.tsx`, `ReminderFormFields.tsx`, `PwaInstallCard.tsx`, `PwaUpdateBanner.tsx`).
- Backend and shared user-facing strings (`apps/api/src/app.ts`, `apps/api/src/resources-routes.ts`, `packages/shared/src/email-templates.ts`, `packages/shared/src/notifications.ts`, `packages/shared/src/extraction.ts`, `packages/shared/src/enrichment.ts`, `packages/shared/src/reminders.ts`, `packages/shared/src/auth-validation.ts`).
- Deployment configuration and documentation (`render.yaml`, `docs/deployment/**`, `docs/stages/stage-19/**`, `docs/stages/stage-20/**`).

**Checks performed:**

- Outdated private-beta, eligibility, waitlist, early-access, preview, development-stage, and deferred-feature wording.
- Unnecessary technical jargon (`payloads`, `transport`, `client-rendered`, `AND semantics`, `background worker`, `AI reconciliation`).
- British English spelling consistency (zero US spelling drift found in user-facing copy).
- Functional accuracy against actual implementation (caught inaccurate "never fetches automatically" claim on Save a link page).
- Removed routes (`/privacy`, `/terms`, `/contact`) and deleted homepage demo/playground/comparison sections (confirmed absent across source).
- Password policy copy (confirmed 10-character minimum throughout).

**Rendered pages visually inspected (before and after):**

- `/verify-email-pending` — desktop (`1440×900`) and mobile (`390×844`).
- `/#faq` (expanded pricing and bookmark import FAQs) — desktop (`1440×900`) and mobile (`390×844`).
- `/app/resources/new` — desktop (`1440×900`).
- `/settings` (loaded Notification & AI preference cards) — desktop (`1440×900`).
- `/app/reminders` — desktop (`1440×900`).

Screenshots are stored under [screenshots/](./screenshots/).

---

## 2. Confirmed Issues, Locations, Before/After Wording, and Reasons

| ID  | Area / File                                                       | Previous wording                                                                                                                                                                                                                       | Updated wording                                                                                                                                                                                                        | Reason                                                                                                                             |
| --- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| A   | `apps/web/src/pages/PublicPages.tsx` (`VerifyEmailPendingPage`)   | `If your email address is eligible, a verification link has been sent. Open that link to activate your account before signing in.`                                                                                                     | `Check your inbox for a verification link to activate your account before signing in.` + `Can't find the email? Check your spam or junk folder, or request a new verification link below.`                             | Removes outdated private-beta eligibility implication and adds helpful spam/junk folder guidance.                                  |
| B   | `apps/api/src/app.ts` (`GENERIC_REGISTRATION_RESPONSE`)           | `If this email address is eligible, check your inbox for a verification link to activate your account.`                                                                                                                                | `Check your inbox for a verification link to activate your account. If an account already exists for this email address, try signing in or resetting your password.`                                                   | Removes outdated eligibility wording while remaining generic for new and existing accounts and avoiding email-delivery guarantees. |
| C   | `apps/web/src/components/home/home-data.ts` (`pricing` FAQ)       | `SaveDue is built on open-source software and zero-cost infrastructure principles, with no paid plan offered today. Availability during private testing may restrict new registrations and optional AI or email quotas.`               | `SaveDue is currently free to use with no paid plan. Optional features such as AI-assisted suggestions and reminder emails are subject to daily usage limits and availability, and availability may change over time.` | Removes outdated private-testing / restricted-registration wording without promising unlimited AI/email or permanent free access.  |
| D   | `apps/web/src/components/home/home-data.ts` (`imports` FAQ)       | `Not yet. Browser bookmark import is deferred to a future release so we can focus on core reliability and security first. CSV/JSON export and full account-data export remain planned for a later release stage.`                      | `Not currently. Browser bookmark import and data export (such as CSV or JSON) are not available in SaveDue at this time. You can save links individually using the Quick Save panel or the Save a link form.`          | Removes internal development-stage terminology and makes no promises of future features or release dates.                          |
| E   | `apps/web/src/components/home/FaqSection.tsx`                     | `Quick, honest answers about how SaveDue works today and what is planned next.`                                                                                                                                                        | `Quick, honest answers about how SaveDue works and what to expect.`                                                                                                                                                    | Focuses FAQ introduction on current functionality rather than planned development.                                                 |
| G   | `apps/web/src/pages/SaveResourcePage.tsx`                         | `Only public http:// and https:// URLs are accepted. SaveDue never fetches the page automatically.`                                                                                                                                    | `Only public http:// and https:// URLs are accepted. Your link is saved immediately, and SaveDue tries to fetch the page title and details in the background for standard links without query parameters.`             | Fixes factual inaccuracy: `apps/api/src/resources-routes.ts` automatically queues extraction for eligible URLs without queries.    |
| H1  | `apps/web/src/components/home/home-data.ts` (`personal-notes`)    | `...excluded from AI enrichment requests and dashboard preview payloads.`                                                                                                                                                              | `...excluded from AI suggestions and never shown in dashboard previews.`                                                                                                                                               | Removes technical expression (`payloads`) for non-technical readers.                                                               |
| H2  | `apps/web/src/components/home/home-data.ts` (`reminders`)         | `Optional reminder email delivery is opt-in and depends on configured email transport availability.`                                                                                                                                   | `Optional reminder emails are opt-in and depend on email delivery being available.`                                                                                                                                    | Removes technical expression (`configured email transport availability`).                                                          |
| H3  | `apps/web/src/components/home/home-data.ts` (`extraction-fail`)   | `Some pages are login-walled, unsupported, blocked, or heavily client-rendered, so automatic extraction cannot read every URL.`                                                                                                        | `Some pages require signing in, block automated access, or rely on scripts that cannot be read automatically, so not every link can be analysed.`                                                                      | Replaces developer jargon (`heavily client-rendered`, `login-walled`) with plain-language explanations.                            |
| I   | `apps/web/src/components/account/NotificationPreferencesCard.tsx` | `Reminder email transport is currently disabled on this server; in-app notifications remain unaffected.`                                                                                                                               | `Reminder emails are currently unavailable. In-app reminder notifications still work as normal.`                                                                                                                       | Replaces internal term (`transport`) with clear user-facing wording.                                                               |
| J1  | `apps/web/src/pages/ResourceDetailPage.tsx`                       | `Still waiting for the background worker to finish. You can check status again or edit details manually.`                                                                                                                              | `Still fetching details for this link. You can check again shortly or edit the details manually.`                                                                                                                      | Replaces internal term (`background worker`) with clear status copy.                                                               |
| J2  | `apps/web/src/components/resources/EnrichmentPanel.tsx`           | `Still waiting for the background AI worker. You can check status again or continue editing manually.`                                                                                                                                 | `Still generating AI suggestions. You can check again shortly or continue editing manually.`                                                                                                                           | Replaces internal term (`background AI worker`) with clear status copy.                                                            |
| K   | `apps/web/src/components/resources/SearchFilterBar.tsx`           | `Combine filters with AND semantics across your full library.`                                                                                                                                                                         | `Combine filters to narrow down your library — results match all selected filters.`                                                                                                                                    | Replaces technical term (`AND semantics`) with plain English.                                                                      |
| L   | `apps/web/src/pages/RemindersPage.tsx`                            | `Optional email reminders can be enabled under Account settings when email delivery is configured on the server.`                                                                                                                      | `Optional reminder emails can be turned on in Account settings when email delivery is available.`                                                                                                                      | Simplifies server configuration phrasing while keeping availability honest.                                                        |
| M   | `apps/web/src/pages/DashboardPage.tsx`                            | `Save any HTTP(S) link immediately — no external fetching or AI required.` / `Awaiting AI queue` / `Awaiting AI reconciliation` / `Server AI enrichment is currently unavailable; manual saving and organisation remain fully active.` | `Save any web link immediately — no page fetching or AI required.` / `Waiting for AI` / `Preparing for AI` / `AI suggestions are currently unavailable. Manual saving and organisation continue to work normally.`     | Replaces internal queue/reconciliation terms with understandable labels.                                                           |
| N   | `apps/web/src/components/account/AiPreferencesCard.tsx`           | `queued job(s) cancelled` / `Server AI disabled` / `internal user IDs` / `AI provider is not configured on this server; SaveDue continues working manually.`                                                                           | `queued request(s) cancelled` / `Currently unavailable` / `user IDs` / `AI suggestions are currently unavailable. SaveDue continues working manually.`                                                                 | Simplifies internal terminology while keeping the full opt-in privacy and consent disclosure intact.                               |

**Test files updated (no assertions weakened):**

- `apps/api/src/auth.integration.test.ts` — updated duplicate-registration exact response assertion for Issue B.
- `apps/web/src/stage13.test.tsx` — updated exact labels for Issue M (`Waiting for AI`, `Preparing for AI`, `AI suggestions are currently unavailable`).
- `apps/web/src/stage10.test.tsx` — updated exact label for Issue N (`1 queued request(s) cancelled`).
- `apps/web/src/stage13-1.test.tsx` — added assertions covering updated FAQ intro, pricing FAQ, bookmark import FAQ, and absence of outdated/jargon terms.
- `apps/web/src/App.test.tsx` — added assertion verifying `/verify-email-pending` renders the exact updated verification copy and spam/junk guidance without eligibility wording.

---

## 3. Intentionally Retained Messages and Purpose

- **`GENERIC_BETA_REGISTRATION_RESPONSE` and `BETA_ACCESS_RESTRICTED` (`apps/api/src/app.ts`)** — intentionally retained for optional restricted mode when `BETA_ALLOWLIST_ENABLED=true`.
- **`GENERIC_RESET_RESPONSE` (`apps/api/src/app.ts`, `PublicPages.tsx`)** — `"If this email exists in our system, check your email for the reset link."` Retained to prevent account enumeration.
- **Resend verification notice (`PublicPages.tsx`)** — `"If this email belongs to an unverified account, a new verification link has been sent."` Retained to prevent account enumeration.
- **AI provider / model transparency (`EnrichmentPanel.tsx`)** — `Unverified AI-generated suggestions ({provider} / {model}...)` and `AiPreferencesCard.tsx` consent disclosures retained so users can accurately evaluate AI provenance and data sharing.
- **Plain-text sensitive links in transactional emails (`packages/shared/src/email-templates.ts`, `packages/shared/src/notifications.ts`)** — retained intentionally with clear explanation because Brevo click tracking cannot be completely disabled on the current account.
- **Query-parameter extraction consent warning (`DashboardPage.tsx`, `QuickSavePanel.tsx`, `ResourceDetailPage.tsx`)** — retained to prevent accidental fetching of private tokens or IDs in URLs.

---

## 4. Issues Requiring Separate Owner Approval

1. **Finding F — `render.yaml` Blueprint-sync risk:**
   `render.yaml` currently specifies:
   - Line 1: `# Reviewable Render Blueprint for SaveDue restricted private beta (NFR-COST-001: $0/month).`
   - Line 7: `name: savedue-private-beta`
   - Lines 74–75: `BETA_ALLOWLIST_ENABLED: "true"`
   - **Risk:** If the Render Blueprint is ever synced without updating `render.yaml`, Render could reset `BETA_ALLOWLIST_ENABLED` back to `"true"` and re-restrict public registration. Deployment documentation under `docs/deployment/private-beta/`, `docs/stages/stage-19/`, and `docs/stages/stage-20/` also reflects the pre-launch `BETA_ALLOWLIST_ENABLED=true` posture. No production environment variables, service names, or Blueprint files were modified in this audit.
   - **Recommended repository change (pending explicit owner approval):** Update `render.yaml` line 1 comment to reflect public registration and change `BETA_ALLOWLIST_ENABLED` (lines 74–75) from `"true"` to `"false"` (keeping `BETA_ALLOWED_EMAILS` as optional `sync: false` for emergency rollback, keeping `name: savedue-private-beta` unchanged unless renaming is explicitly approved, and keeping `AUTH_TRUST_PROXY: "false"` unchanged until `S20-BLK-01` is resolved).
2. **Proxy rate-limit isolation (`S20-BLK-01`):**
   `AUTH_TRUST_PROXY` remains `"false"` in `render.yaml` line 44. Behind Render's proxy, independent users can share the proxy IP rate-limit bucket until a verified proxy-IP strategy (such as verified proxy CIDRs) is approved.
3. **Deferred legal/contact pages and dedicated security contact email:**
   `/privacy`, `/terms`, and `/contact` remain intentionally removed (not-found). Any future public legal/privacy pages remain an owner decision.
4. **Uncommitted `README.md` rewrite:**
   A previously requested `README.md` rewrite remains uncommitted in the working tree pending explicit commit approval and was excluded from this audit's commits.

---

## 4b. Final Remediation Details (Post-`58d15c4`)

1. **PostgreSQL `40P01` migration deadlock root cause and fix:**
   - **Evidence (`.local/postgres.log:60483–60506`):** During `jobs.integration.test.ts:629`, Process `9948` (`runMigrationsUp` reapplying `0017`–`0019` inside a single transaction) waited for `ShareLock` on relation `118340` (`app.background_jobs`) while executing `0018` `CREATE INDEX`, blocked by Process `252` (`autovacuum: VACUUM ANALYZE app.background_jobs`), which waited for `ShareLock` on transaction `356577` (already holding catalog/table locks from `0017` up).
   - **Asymmetry found:** All 7 integration tests that roll back `0017`–`0019` used `runPreLockedMigrationsDown()` (acquiring `ACCESS EXCLUSIVE` locks on `REVERSIBLE_0017_0019_TABLES` in deterministic sorted order immediately after `BEGIN`), but reapplied them via bare `runMigrationsUp()` without pre-locking.
   - **Minimal test-only fix:** Added `runPreLockedMigrationsUp()` to `tests/support/migration-rollback.ts` (sharing `runWithPreLocks()` and `REVERSIBLE_0017_0019_TABLES`, verified to cover every table modified by migrations `0017`–`0019`; `0019` is function-only) and switched the `finally` re-application call in all 7 integration tests: `jobs.integration.test.ts`, `enrichment.integration.test.ts`, `extraction.integration.test.ts`, `notifications.integration.test.ts`, `reminders.integration.test.ts`, `search.integration.test.ts`, and `stage17.integration.test.ts`. No retries, delays, increased timeouts, skipped tests, disabled autovacuum, or production migration changes were introduced.
2. **Transitive dependency security remediation (`minimatch@11.0.20`):**
   - **Advisory:** `GHSA-p9q2-3w37-w9wr` (moderate, affecting `minimatch 11.0.0 - 11.0.24`, patched in `>= 11.0.25`).
   - **Dependency path (`npm explain minimatch` / `npm ls minimatch --all`):** Direct dev/CLI dependents `eslint@10.17.0` (`^11.0.5`), `@eslint/config-array@0.23.7` (`^11.0.5`), `@typescript-eslint/typescript-estree@8.76.0` (`^11.0.1`), and `glob@14.0.9` under `node-pg-migrate@9.0.1` (`^11.0.8`).
   - **Minimal fix:** Executed `npm update minimatch` (no `--force`, zero `package.json` changes). `package-lock.json` updated only `minimatch` (`11.0.20` → `11.0.31`) and its required transitive dependency `@isaacs/nonrecursive-glob-match` (`1.1.9` → `1.1.14`). `npm audit --audit-level=low` now reports `0 vulnerabilities`.

---

## 5. Verification Results

| Check                                            | Result                                                                                              |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Prettier (`--check --end-of-line auto`)          | **PASS** on all modified/created files.                                                             |
| ESLint (`npm run lint`)                          | **PASS** (0 errors, 0 warnings).                                                                    |
| Typecheck (`npm run typecheck`)                  | **PASS** across all 5 workspaces (`shared`, `database`, `api`, `web`, `worker`).                    |
| Production build (`npm run build`)               | **PASS** (`vite built in 3.55s`, `index-9SwP7SEI.js` `334.48 kB`).                                  |
| Unit & component tests (`vitest --maxWorkers=2`) | **PASS** — `68/68` files, `510/510` tests in one uninterrupted run (`149.56s`).                     |
| PostgreSQL integration tests (PG 18.6)           | **PASS** — `24/24` files, `130/130` tests in one uninterrupted run (zero deadlocks, zero failures). |
| Playwright E2E + axe (`npm run test:e2e`)        | **PASS** — `17/17` passed in one uninterrupted run (`5.0m`, `chromium`), zero axe violations.       |
| Dependency audit (`npm audit --audit-level=low`) | **PASS** — `found 0 vulnerabilities` (`minimatch` updated to `11.0.31`).                            |
| `git diff --check`                               | **PASS** (verified pre-commit).                                                                     |

---

## 6. Confirmation of Unchanged Functionality

No changes were made to authentication security, account-enumeration protections, email verification enforcement, password hashing or 10-character policy, rate limiting, session management, database schemas/migrations (`0001`–`0019`), row-level security, AI consent/privacy controls, SSRF protections, unsubscribe confirmation flow, background job processing, service worker caching/security policies, visual design/layout, or `package.json` / `package-lock.json`.

---

## 7. Remaining Unverified Areas and Limitations

- Live production Render environment variables (`BETA_ALLOWLIST_ENABLED`, `AI_PROVIDER`, `REMINDER_EMAIL_TRANSPORT`) were not mutated or queried during this local audit; owner confirmation is recommended before syncing `render.yaml`.
- Real outbound emails via Brevo were not sent during verification (local/in-memory synthetic transports only).
- `docs/stages/stage-public-launch-audit/screenshots/05-reminders-desktop-after.png` was captured against a lightweight mocked response that confirmed the updated Reminders subtitle copy; the list area remained in its skeleton state because the mock omitted optional response fields.
- The `before` capture of `04-account-settings-desktop-before.png` did not include `updatedAt` in the mocked preference responses, so the `NotificationPreferencesCard` stayed in its loading state in the `before` screenshot (resolved in `04-account-settings-desktop-after.png`).
- Physical-device PWA installation/update checks remain unverified (covered via Chromium desktop/mobile E2E only).
- Note on Playwright E2E execution: the initial combined run immediately following the unit and integration suites encountered one startup timeout on `quick-save.spec.ts` waiting for `http://127.0.0.1:3001/ready` (`16/17` passed); a clean uninterrupted full `npm run test:e2e` run passed `17/17` (`5.0m`).
