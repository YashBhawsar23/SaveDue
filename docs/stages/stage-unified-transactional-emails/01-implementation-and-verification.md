# SaveDue — Unified Transactional Email Design System

- **Branch:** `feature-testing`
- **Baseline commit:** `420f6ce` (unpushed local commits preserved on `feature-testing`: `093c4df`, `126824e`, `cdaf590`, `420f6ce`)
- **Scope:** Shared, dependency-free email design system (`packages/shared/src/email-templates.ts`) extending SaveDue's approved enhanced reminder email identity to every existing outbound transactional email type — with zero new email types, zero new notification workflows, zero database migrations, zero dependency changes, and zero frontend bundle impact.

---

## 1. Inventory of Existing Outbound Transactional Emails

Audited every outbound email path, callback, adapter, and configuration across `apps/` and `packages/`:

| #   | Email Type                                    | Trigger                                                                                      | Template Location                                                     | Delivery Mechanism                                                                                                                | Action URL(s)                                                                              | Token Usage                                                                           | Before → After Format                                                             |
| --- | --------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 1   | **Email verification** (`email_verification`) | Account sign-up (`sendOnSignUp: true`) and resend (`POST /api/auth/send-verification-email`) | `apps/api/src/auth.ts` (`emailVerification.sendVerificationEmail`)    | `AuthEmailAdapter` → `BrevoEmailAdapter` (`https://api.brevo.com/v3/smtp/email`), `LocalOutboxEmailAdapter`, `MemoryEmailAdapter` | `trustedVerifyUrl` (`${API_PUBLIC_ORIGIN}/api/auth/verify-email?...`)                      | Stateless HS256 JWT (`autoSignInAfterVerification: false`, default expiry `24 hours`) | Plain text only → **Unified HTML + plain text**                                   |
| 2   | **Password reset** (`password_reset`)         | `POST /api/auth/request-password-reset`                                                      | `apps/api/src/auth.ts` (`emailAndPassword.sendResetPassword`)         | `AuthEmailAdapter` → `BrevoEmailAdapter`, `LocalOutboxEmailAdapter`, `MemoryEmailAdapter`                                         | `trustedResetUrl` (`${API_PUBLIC_ORIGIN}/api/auth/reset-password/...`)                     | SHA-256 hashed verification token (`storeIdentifier: "hashed"`, default `30 minutes`) | Plain text only → **Unified HTML + plain text**                                   |
| 3   | **Password changed** (`password_changed`)     | Authenticated password change (`POST /api/account/password`, post-commit)                    | `apps/api/src/app.ts`                                                 | `AuthEmailAdapter` → `BrevoEmailAdapter`, `LocalOutboxEmailAdapter`, `MemoryEmailAdapter`                                         | Optional static recovery button `${APP_PUBLIC_ORIGIN}/forgot-password` (no token)          | None                                                                                  | Plain text only → **Unified HTML + plain text**                                   |
| 4   | **Reminder due** (`reminder_due`)             | Worker processing `reminder.send_email` job                                                  | `packages/shared/src/notifications.ts` (`buildReminderEmailTemplate`) | `ReminderEmailAdapter` → `BrevoReminderEmailAdapter`, `LocalOutboxReminderEmailAdapter`, `MemoryReminderEmailAdapter`             | `${origin}/app/resources/${resourceId}`, `${origin}/settings`, `${origin}/unsubscribe?...` | 32-byte random unsubscribe token (SHA-256 hashed in DB, POST-confirmed)               | Enhanced HTML + plain text → **Refactored onto shared design system (preserved)** |

### Notes on Non-Existent / Unused Email Types

- `resend_verification` appears only in the `AuthEmailKind` union type in `apps/api/src/email.ts`; Better Auth routes resends through `sendVerificationEmail` with `kind: "email_verification"`.
- Email-address change emails do **not** exist (`user.changeEmail.enabled: false`).
- Welcome emails and account-deletion emails do **not** exist and were **not** added.

---

> [!IMPORTANT]
> **Updated after link privacy hardening (`24a14a6`):** See [stage-email-link-privacy-hardening/01-implementation-and-verification.md](../stage-email-link-privacy-hardening/01-implementation-and-verification.md) for the subsequent remediation removing explicit HTML anchor hyperlinks from token-bearing verification, password reset, and reminder unsubscribe URLs. Sections below marked _superseded_ reflect historical baseline state from `df6c414`.

## 2. Shared Email Design System (`packages/shared/src/email-templates.ts`)

Lightweight, deterministic, pure TypeScript module with **zero Node-only imports**, **zero secrets**, **zero external assets**, and **zero frontend bundle bloat** (not imported by `apps/web`).

### Canonical Tokens (`EMAIL_THEME`)

- Royal blue: `#2441d5` (text-safe link shade `#1a2f9e`)
- Warm cream: `#fdf5e9`
- Sunshine yellow: `#ffd641`
- Charcoal: `#211915`
- Control borders: `#85776e`
- Divider: `#d9cfc0`
- White: `#ffffff`
- System font stack: `-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif`
- Maximum content width: `600px`

### Reusable Primitives

- `renderEmailDocument()` — HTML5 doctype, responsive viewport & `color-scheme`, `@media (max-width: 620px)` rules, centered cream container, **SaveDue.** header (yellow star square + bold wordmark + blue period), rounded white card (`border-collapse: separate; border-spacing: 0` for clean corners), and footer.
- `renderEmailEyebrow(label, tone)` — uppercase pill (`default` warm yellow `#fff2be`, `security` soft peach `#ffe8dc`).
- `renderEmailHeading(text)` & `renderEmailParagraph(text, options)`
- `renderEmailInfoCard(innerHtml)` & `renderEmailNoticeCard(title, body)`
- `renderEmailPrimaryButton(label, href)` & `renderEmailSecondaryActions(buttons)`
- `renderEmailFallbackLink(label, href)` — _(superseded and removed in `24a14a6`; replaced by `renderEmailSensitiveActionUrlBox()`, which renders token-bearing URLs as visible, selectable plain text with zero `<a>`/`href` attributes)._
- `renderEmailDivider()`, `renderEmailFooter()`, `renderEmailPlainText()`
- `escapeEmailHtml()`, `sanitizeEmailInlineText()`, `truncateEmailCodePoints()`, `validateTrustedEmailActionUrl()`, `formatEmailExpiryDuration()`

---

## 3. Before-and-After Summary

| Aspect                     | Before                                              | After                                                                                                                       |
| -------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Visual identity            | Branded reminder email; plain-text auth emails      | **Unified SaveDue identity** across all 4 transactional email types                                                         |
| HTML & plain-text support  | Reminder only (`auth` sent `textContent` only)      | Both `htmlContent` and `textContent` for every transactional email                                                          |
| Verification / reset links | Raw URL in plain text                               | _(Superseded in `24a14a6`:)_ Non-hyperlinked copy-and-paste sensitive URL box + plain-text link (no `<a>`/`href` on tokens) |
| Expiry & safety guidance   | Single-line plain text                              | Highlighted expiry card + clear unexpected-request security notice                                                          |
| Preference boundary        | Unsubscribe only on reminders                       | Preserved strictly: zero unsubscribe/preference controls on auth/security mails                                             |
| Duplication                | Inline 160-line HTML template in `notifications.ts` | Shared primitives in `email-templates.ts`; `notifications.ts` reduced by >100 lines                                         |

---

## 4. Modified & Added Files

- `packages/shared/src/email-templates.ts` (new) — shared design tokens, reusable HTML/plain-text primitives, and `buildEmailVerificationTemplate`, `buildPasswordResetTemplate`, `buildPasswordChangedTemplate`.
- `packages/shared/src/email-templates.test.ts` (new) — deterministic tests covering branding, expiry formatting, URL preservation/rejection, XSS escaping, Unicode/emoji truncation, missing names, and preference boundaries.
- `packages/shared/src/notifications.ts` — refactored `buildReminderEmailTemplate()` onto shared primitives; re-exported `escapeEmailHtml`.
- `packages/shared/src/notifications.test.ts` — updated apostrophe escaping assertion (`It&#39;s time to revisit a saved link.`).
- `packages/shared/src/index.ts` & `packages/shared/package.json` — exported `./email-templates`.
- `apps/api/src/email.ts` — added optional `html?: string` to `AuthEmailMessage`; `BrevoEmailAdapter` forwards `htmlContent` when provided (keeping plain-text-only callers compatible); documented Brevo click/open-tracking dashboard limitation.
- `apps/api/src/auth.ts` — wired `buildEmailVerificationTemplate()` and `buildPasswordResetTemplate()` preserving exact `trustedVerifyUrl` / `trustedResetUrl`, tokens, expiries, callbacks, and enumeration protections.
- `apps/api/src/app.ts` — wired `buildPasswordChangedTemplate()` with static trusted `${APP_PUBLIC_ORIGIN}/forgot-password` recovery link (no tokens).
- `apps/api/src/private-beta.test.ts` — verified `BrevoEmailAdapter` sends both `textContent` and `htmlContent` while preserving all security/error/redaction assertions.
- `apps/api/src/auth-security.test.ts` — verified `MemoryEmailAdapter` and `LocalOutboxEmailAdapter` persist `html`.
- `apps/api/src/auth.integration.test.ts` — verified live sign-up verification & password-reset flows emit unified branded HTML + equivalent plain text with unchanged `actionUrl` and zero unsubscribe controls.
- `docs/stages/stage-unified-transactional-emails/` — sanitized HTML/plain-text previews (`5` variants) and responsive Chromium screenshots (`14` PNGs).

---

## 5. Security, Privacy & Provider Considerations

- **Zero token rewriting:** `validateTrustedEmailActionUrl()` validates scheme/credentials/control chars and returns the exact trimmed URL untouched. Better Auth verification/reset tokens, expiries, single-use semantics, rate limits, and account-enumeration protections are unchanged.
- **Strict HTML escaping:** all dynamic values (`recipientName`, titles, descriptions, hostnames, URLs, headings, footer text) pass through `escapeEmailHtml()` (`&`, `<`, `>`, `"`, `'`).
- **Essential vs optional boundary:** `email_verification`, `password_reset`, and `password_changed` never depend on `emailRemindersEnabled` and never include reminder unsubscribe/preference controls.
- **Zero remote tracking/assets:** no `<img>`, tracking pixels, external fonts, or `<script>` tags exist in any template.
- **Brevo tracking limitation _(superseded instruction)_:** ~~Disable **Open tracking** and **Click tracking** for transactional emails in the Brevo dashboard.~~ Brevo support confirmed that account-level click and open tracking cannot be completely disabled on this account. Instead, commit `24a14a6` removes explicit HTML anchor hyperlinks (`<a href="...">`) from all token-bearing verification, password reset, and reminder unsubscribe URLs via `renderEmailSensitiveActionUrlBox()`, rendering them strictly as visible, selectable plain text alongside the plain-text email alternative. All three synthetic sensitive URLs (email verification, password reset, and unsubscribe) **passed actual Gmail delivery verification without link rewriting**. (Email clients may still auto-linkify visible URLs client-side, and Brevo still processes message content.)
- **Safe logging & zero password leakage:** tokens, passwords, bodies, and complete action URLs are never logged.

---

## 6. Previews & Visual Verification

Sanitized previews (`@example.invalid`, fake tokens only) saved under `docs/stages/stage-unified-transactional-emails/`:

- `previews/01-email-verification.{html,txt}`
- `previews/02-password-reset.{html,txt}`
- `previews/03-password-changed.{html,txt}`
- `previews/04-reminder-due.{html,txt}`
- `previews/05-email-verification-long-name.{html,txt}`
- `screenshots/` — desktop (`680px`), mobile (`390px`), and narrow mobile (`320px`) renders (`14` PNGs).

Automated Chromium audit: `PREVIEW_ISSUES=[]` (zero horizontal overflow, zero `<img>` tags across all 15 viewport combinations). Visual QA caught and fixed `word-break: break-all` breaking the word `"link"` in the `320px` fallback-link instruction line.

**Reminder visual parity:** `04-reminder-due-desktop-680.png` and `04-reminder-due-mobile-320.png` match the approved Stage Enhanced Reminder Emails design (royal blue CTA, cream resource card, yellow eyebrow pill, stacked secondary buttons at `320px`, generic privacy-preserving subject).

**Limitation:** Browser previewing verifies layout, contrast, escaping, and wrapping in Chromium only. Actual **Gmail, Outlook, and Apple Mail** clients were not tested in this environment.

---

## 7. Verification Results

| Check                                                               | Result                                                                                                                                                                                                  |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prettier (`--check --end-of-line auto`)                             | Passed                                                                                                                                                                                                  |
| ESLint (`npm run lint`)                                             | Passed (`0` errors)                                                                                                                                                                                     |
| TypeScript typecheck (`npm run typecheck`)                          | Passed across `shared`, `database`, `api`, `worker`, `web`                                                                                                                                              |
| Production build (`npm run build`)                                  | Passed (`vite build` in `2.41s`; zero frontend bundle size change)                                                                                                                                      |
| Full unit & component tests (`npm test` + targeted re-run)          | **65/65 files, 471/471 passed** (after fixing 2 text assertions in `email-templates.test.ts` and `notifications.test.ts`)                                                                               |
| Migration history verifier (`scripts/verify-migration-history.mjs`) | Passed (fresh `0001`–`0019`, reversible `0019+0018+0017` → `0016`, `0016` refusal, reapply, `0019` ACLs, `0014` → `0016` backfill & denial)                                                             |
| PostgreSQL integration suite (`test:integration`)                   | **24/24 files, 129/129 passed** (including updated HTML + plain-text checks in `auth.integration.test.ts` and `0019`/pre-send/eligibility tests in `notifications.integration.test.ts`)                 |
| Playwright E2E suite (`npx playwright test`)                        | **14/14 passed** (`13/14` in combined run; `auth.spec.ts` timed out at `45s` on its final `Account deleted` assertion immediately after integration suite, then passed cleanly in isolation in `42.9s`) |
| `npm audit --audit-level=low`                                       | `found 0 vulnerabilities`                                                                                                                                                                               |
| `git diff --check` / `git diff --cached --check`                    | Passed                                                                                                                                                                                                  |

- **Frontend bundle impact:** `index-Dd1yQ0NT.js` unchanged at `349.94 kB` (`104.15 kB` gzip); `index-ulEDbIDA.css` unchanged at `64.35 kB` (`12.19 kB` gzip).
- **Dependencies / migrations / infrastructure:** root `package.json`, `package-lock.json`, `packages/database/migrations/0001`–`0019`, `infra/`, `render.yaml`, and Cloudflare scheduler configuration are unchanged.

---

## 8. Combined Deployment Requirements & Smoke-Test Checklist

Includes **migration `0019_reminder_email_context_rpc`** from the preceding Enhanced Reminder Emails stage (**NOT yet applied to Neon production**):

1. Apply migration `0019_reminder_email_context_rpc` on Neon via `npm run db:migrate:prod` (additive & reversible; keeps `stage_version = 'stage-12'`; safe while prior worker runs).
2. _(Superseded — Brevo tracking cannot be completely disabled on this account.)_ Confirmed in actual Gmail delivery verification: all **three synthetic sensitive URLs** (email verification, password reset, and reminder unsubscribe) rendered via `renderEmailSensitiveActionUrlBox()` **passed without link rewriting**.
3. Deploy updated API, worker, and web build to Render.
4. Smoke-test each email type using an owner-controlled inbox:
   - **Email verification:** sign up / resend → branded email arrives with visible non-hyperlinked verification URL box (no verification button or `<a>` anchor), copying the link verifies without auto-login, no unsubscribe link.
   - **Password reset:** request reset → branded email arrives showing `30 minutes` and visible non-hyperlinked password reset URL box (no reset button or `<a>` anchor), single-use reset completes & revokes old sessions, no unsubscribe link.
   - **Password changed:** change password → branded security notice arrives with static `/forgot-password` CTA (no token), no password/token, no unsubscribe link.
   - **Reminder due:** schedule reminder on resource with title, description & private note → generic subject, enhanced card, private note excluded, non-sensitive **View saved link** and **Manage email preferences** buttons work, and visible non-hyperlinked unsubscribe URL box opens the POST-confirmed unsubscribe page (no unsubscribe button or `<a>` anchor).
5. Verify Render logs contain no tokens, passwords, titles, descriptions, full URLs, or email bodies.

---

## 9. Acceptance Criteria Matrix

| Criterion                                                            | Status  | Evidence                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Consistent SaveDue branding across all existing transactional emails | PASS    | All 4 types render via `EMAIL_THEME` & `renderEmailDocument()`.                                                                                                                                                                                        |
| Email-specific content accurate and appropriate                      | PASS    | Verified in unit tests, integration tests, and preview inspection.                                                                                                                                                                                     |
| Auth & security functionality preserved                              | PASS    | Exact URLs/tokens/expiries/enumeration checks preserved; live integration tests pass.                                                                                                                                                                  |
| Enhanced reminder email behavior intact                              | PASS    | Refactored onto shared primitives; unit, integration, migration `0019`, and preview checks pass.                                                                                                                                                       |
| HTML and plain-text available and usable                             | PASS    | Both emitted by all 4 senders and supported by Brevo + local outbox adapters.                                                                                                                                                                          |
| No new email types or notification workflows                         | PASS    | Verified across full codebase inventory (still 4 active types).                                                                                                                                                                                        |
| No format selectors or unnecessary preferences                       | PASS    | Zero new UI/API/DB preference fields.                                                                                                                                                                                                                  |
| No additional database migrations                                    | PASS    | Migrations `0001`–`0019` byte-for-byte unchanged in this stage.                                                                                                                                                                                        |
| No paid services or unnecessary dependencies                         | PASS    | `package.json` (root) and `package-lock.json` unchanged; `0` audit vulnerabilities.                                                                                                                                                                    |
| Email previews visually verified                                     | PARTIAL | Verified in Chromium at `680px`/`390px`/`320px`; Gmail/Outlook/Apple Mail not tested.                                                                                                                                                                  |
| Automated verification passes                                        | PASS    | Prettier, ESLint, typecheck, build, unit (`65/65`, `471/471`), PG integration (`24/24`, `129/129`), migration verifier, Playwright E2E (`14/14`, with `auth.spec.ts` verified cleanly in isolation), `npm audit` (`0`), and `git diff --check` passed. |
| Documentation and sanitized review archive complete                  | PASS    | Report, `5` sanitized HTML/TXT previews, `14` responsive screenshots, and verified ZIP `F:\saved-resources-unified-transactional-emails-review.zip` complete.                                                                                          |
