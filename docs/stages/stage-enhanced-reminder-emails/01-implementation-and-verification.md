# SaveDue — Enhanced Reminder Emails

- **Branch:** `feature-testing`
- **Base commit:** `126824e` (identical tree to `origin/main` `f84d76c`, PR #23)
- **Scope:** Single canonical enhanced reminder email format (HTML + plain text), narrow function-only RPC migration `0019_reminder_email_context_rpc.sql`, worker/adapter integration, privacy & preferences disclosures, regression tests, and sanitized preview artifacts.

---

## 1. Executive Implementation Summary

SaveDue's generic reminder email has been replaced by a **single canonical enhanced reminder email format** used automatically for all existing and future users who have reminder email notifications enabled.

- No format selector, dropdown, toggle, opt-in/opt-out, API parameter, or database preference column was added.
- Recipients can immediately identify **which saved link** is due, **what website** it belongs to, **what it is about** (when a description exists), and **when** it was scheduled — without leaving the email client.
- Primary action **View saved link** points strictly to the authenticated SaveDue route `/app/resources/{resourceId}` built from the trusted public origin (`REMINDER_APP_PUBLIC_ORIGIN` / `APP_PUBLIC_ORIGIN`).
- Lengthy exposed preference and unsubscribe URLs are replaced in HTML by clear secondary buttons (**Manage email preferences** and **Unsubscribe**), preserving existing token validation and POST confirmation semantics.
- Private notes, raw extracted text, full saved URLs, query parameters, credentials, fragments, and unaccepted AI suggestions are strictly excluded.

---

## 2. Previous vs Enhanced Email Content

| Element                   | Previous (Generic)                  | Enhanced (Single Canonical Format)                                                         |
| ------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------ |
| Subject                   | `[SaveDue] You have a reminder due` | `[SaveDue] You have a reminder due` (unchanged, privacy-preserving)                        |
| Format                    | Plain text only                     | Responsive branded HTML + equivalent plain-text alternative                                |
| Saved resource title      | Omitted                             | Included (current saved title, with safe fallbacks)                                        |
| Website hostname          | Omitted                             | Included (safe hostname only; never full URL/query/creds)                                  |
| Concise description       | Omitted                             | Included when saved or extracted public description exists; omitted cleanly otherwise      |
| Scheduled due time        | Included                            | Included with timezone, UTC offset, and delivery-timing note                               |
| Primary action            | Link to `/app/reminders`            | Prominent **View saved link** button to `/app/resources/{resourceId}`                      |
| Preferences / Unsubscribe | Raw URLs exposed                    | Styled **Manage email preferences** and **Unsubscribe** buttons (plain-text includes URLs) |
| Private notes             | Excluded                            | Excluded (never read by the email RPC or template)                                         |

---

## 3. Final Approved Single-Template Behavior

- `buildReminderEmailTemplate()` in `packages/shared/src/notifications.ts` is the sole reminder email composition path; the legacy generic template code was replaced in place.
- `updateNotificationPreferencesRequestSchema` strictly rejects any unknown field (verified by unit test rejecting `emailFormat: "standard"`).
- Users retain full existing control over enabling/disabling reminder emails and unsubscribing.

---

## 4. Modified & Added Files

| File                                                                                                                                   | Responsibility                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/database/migrations/0019_reminder_email_context_rpc.sql`                                                                     | Function-only, additive, reversible `SECURITY DEFINER` RPC `app.get_reminder_email_context(uuid, uuid, text, uuid, uuid, text)` strictly fenced by job lease + delivery fence token and recipient eligibility (`email_verified = true`, non-empty email matching reserved recipient, `email_reminders_enabled = true`). Zero table/column/grant/RLS changes.                                 |
| `packages/database/src/notifications-repo.ts`                                                                                          | Adds `getReminderEmailContext()` wrapper (passing `expectedRecipientEmail`) and `ReminderEmailContextRecord` type.                                                                                                                                                                                                                                                                           |
| `packages/shared/src/notifications.ts`                                                                                                 | Single canonical enhanced HTML + plain-text email builder, Unicode code-point truncation, HTML escaping, safe hostname derivation, UUID/origin/unsubscribe validation.                                                                                                                                                                                                                       |
| `apps/worker/src/notifications/email-adapter.ts`                                                                                       | Adds `html` to `ReminderEmailMessage`; sends `htmlContent` alongside `textContent` to Brevo and stores `html` in local outbox records.                                                                                                                                                                                                                                                       |
| `apps/worker/src/notifications/handler.ts`                                                                                             | Fetches current authorized resource context after `reserveEmailDelivery()`, finalizes definitive pre-send failures (`retryable_failure` for transient lookup/abort errors, `permanent_failure` for permanent PG errors & template composition errors) instead of leaving deliveries in `processing`, suppresses cleanly on unavailable/ineligible context, and never logs sensitive content. |
| `apps/web/src/components/account/NotificationPreferencesCard.tsx`                                                                      | Updates opt-in disclosure to accurately reflect title, hostname, short description, and private-note exclusion. No format toggle added.                                                                                                                                                                                                                                                      |
| `apps/web/src/pages/LegalPages.tsx`                                                                                                    | Updates Privacy Policy Brevo section to disclose reminder email content, provider processing, inbox visibility, no private notes, and unsubscribe/opt-out control.                                                                                                                                                                                                                           |
| `packages/shared/src/notifications.test.ts`                                                                                            | Comprehensive composition, fallback, escaping, URL safety, Unicode/DST, and schema tests.                                                                                                                                                                                                                                                                                                    |
| `apps/worker/src/notifications/email-adapter.test.ts`                                                                                  | Verifies Brevo `htmlContent` + `textContent` payload and local-outbox `html` persistence.                                                                                                                                                                                                                                                                                                    |
| `apps/worker/src/notifications/handler.test.ts`                                                                                        | Verifies context suppression, canary non-leakage in worker logs, transient lookup retry + recovery, exhausted attempts, permanent PG lookup error, template composition failure, pre-send cancellation (without passing aborted signal to finalize), lost fence, and ambiguous-send halting.                                                                                                 |
| `apps/worker/src/stage17-security.test.ts`                                                                                             | Updated test fixture for required `html` and `occurrenceKey` fields.                                                                                                                                                                                                                                                                                                                         |
| `apps/api/src/notifications.integration.test.ts`                                                                                       | Tests live `getReminderEmailContext()` fencing, recipient mismatch, unverified email, preference disable & POST unsubscribe between reserve and lookup, private-note exclusion, URL query stripping, app-role `permission denied`, archive suppression, and `0019` rollback/reapply.                                                                                                         |
| `apps/api/src/{enrichment,extraction,reminders,search,stage17}.integration.test.ts` & `packages/database/src/jobs.integration.test.ts` | Updated hardcoded rollback count `2` → `3` so forward-only `0016` refusal tests roll back `0019`, `0018`, `0017` cleanly.                                                                                                                                                                                                                                                                    |
| `scripts/verify-migration-history.mjs`                                                                                                 | Updated for `0001`–`0019`: fresh 19-migration apply, reversible `0019+0018+0017` → `0016` rollback/reapply, `to_regprocedure` presence/removal/restore check, `PUBLIC`/`app`/`owner`/`worker` ACL check on `get_reminder_email_context`, forward-only `0016` refusal, and historical `0014` → `0016` quota backfill & reservation denial.                                                    |
| `scripts/db-backup-verify.mjs`                                                                                                         | Updated encrypted backup/restore drill to assert `19` applied/restored migrations, verify `get_reminder_email_context` privilege matrix (`worker` YES; `PUBLIC`/`app`/`owner` NO), verify `42501` denials for `app`/`owner`, and confirm zero expanded table access for `worker` (`personal_notes`, `resources`, `pgmigrations`).                                                            |
| `scripts/db-bootstrap-roles.mjs`                                                                                                       | Idempotently enforces `EXECUTE` on `app.get_reminder_email_context(uuid, uuid, text, uuid, uuid, text)` strictly for `worker_role` (revoked from `PUBLIC`, `app_role`, `owner_role`) when present.                                                                                                                                                                                           |
| `scripts/safety.test.ts` & `.github/workflows/ci.yml`                                                                                  | Updated mocked migration counts (`18` → `19`, `2` → `3`), added `to_regprocedure`/role-ACL stubs, and updated CI step description to `0001-0019, reversible 0019+0018+0017, 0016 refusal, row preservation`.                                                                                                                                                                                 |
| `apps/web/src/stage19.test.tsx`                                                                                                        | Updated `Brevo` assertion (`getAllByText`) and asserted `private notes are never included` disclosure.                                                                                                                                                                                                                                                                                       |

---

## 5. Resource Data Sources & Fallback Rules

- **Title** (max **140** Unicode code points): `user_title` → `extracted_title` (only when `extraction_status IN ('extracted', 'limited')`) → safe hostname → `"Saved resource"`.
- **Hostname** (max **120** chars): parsed from `normalised_url` strictly for `http:`/`https:` (credentials/path/query/fragment stripped) → validated `source_host` → omitted if malformed/unsupported.
- **Description** (max **280** Unicode code points): `user_description` (includes any AI summary explicitly applied by the user) → `extracted_description` (only when `extraction_status IN ('extracted', 'limited')`) → omitted completely when unavailable.
- **Scheduled due time:** formatted via existing `formatUtcToLocalInputs()` with `isValidIanaTimezone()` fallback to `UTC`, explicitly noting delivery may occur shortly after the scheduled time.
- **Zero extra AI calls, zero webpage fetches, zero private notes.**

---

## 6. Privacy & Security Controls

- **Generic subject:** `[SaveDue] You have a reminder due` never includes titles, descriptions, URLs, or notes.
- **Least-privilege RPC:** `app.get_reminder_email_context(uuid, uuid, text, uuid, uuid, text)` is `SECURITY DEFINER`, pins `search_path = pg_catalog, app`, revokes `PUBLIC`, `app_role`, and `owner_role`, grants `EXECUTE` strictly to `worker_role`, verifies active leased `reminder.send_email` job + `processing` delivery fence + matching owner/resource + active resource + matching scheduled reminder + recipient eligibility (`u.email_verified = true`, non-empty email matching reserved `p_expected_recipient_email`, and `p.email_reminders_enabled = true`), and returns **zero rows** on any mismatch.
- **Definitive pre-send failure recovery:** any failure during `getReminderEmailContext()` or `buildReminderEmailTemplate()` prior to `adapter.send()` finalizes the reserved delivery under the active lease and processing fence token (`retryable_failure` with backoff for transient DB/abort errors; `permanent_failure` for permanent PostgreSQL codes `22P02`/`42501`/`42601`/`42703`/`42883`/`42P01` and template composition errors), preventing deliveries from remaining stranded in `processing` and halting as ambiguous.
- **Residual race disclosure:** if a user disables `email_reminders_enabled` or confirms unsubscribe after `app.get_reminder_email_context(...)` succeeds and the outbound HTTP provider request has already started, that in-flight request cannot be atomically recalled.
- **Private notes excluded at the DB layer:** `app.personal_notes` is never queried.
- **HTML escaping:** all dynamic values escaped (`&`, `<`, `>`, `"`, `'`) before HTML interpolation.
- **Trusted link construction:** `appPublicOrigin` validated by `validateTrustedAppOrigin()`, `resourceId` validated as UUID, `unsubscribeUrl` verified to match trusted origin and `/unsubscribe` path.
- **No unsafe mutations via GET:** no direct snooze/complete/delete links; `/unsubscribe` still requires explicit POST confirmation.
- **Safe logging:** worker never logs titles, descriptions, hostnames, full URLs, HTML/text bodies, or unsubscribe tokens.

---

## 7. Existing Notification Preferences & Unsubscribe Behavior

- Users can still enable/disable `inAppRemindersEnabled` and `emailRemindersEnabled` identically.
- Unsubscribe tokens remain SHA-256 hashed in `app.email_unsubscribe_tokens`, multi-token valid, revoked on preference transitions, and require explicit confirmation on `/unsubscribe`.
- `List-Unsubscribe: <unsubscribeUrl>` header is preserved without unsupported `List-Unsubscribe-Post`.

---

## 8. Database Migration Status (Important Deployment Note)

- **New migration added:** `packages/database/migrations/0019_reminder_email_context_rpc.sql` (**function-only**, additive & reversible).
- **Why genuinely unavoidable:** `saved_resources_worker` has **zero direct `SELECT` privilege** on `app.resources` or `app.resource_extractions` for `reminder.send_email` jobs under existing FORCE RLS policies, and `app.reserve_email_delivery(...)` does not return resource metadata. Changing `reserve_email_delivery`'s return signature would break rolling deployments/rollbacks, whereas a separate narrow `SECURITY DEFINER` RPC keeps `reserve_email_delivery` 100% intact.
- **Zero table alterations, zero new columns, zero new table grants, zero RLS relaxations.**
- **Readiness marker:** remains `'stage-12'`.
- **Production status:** **NOT applied to Neon production** (per instructions). Must be applied via `npm run db:migrate:prod` before deploying the updated worker.

---

## 9. Sanitized Preview Artifacts & Screenshots

Stored under `docs/stages/stage-enhanced-reminder-emails/` (strictly synthetic `@example.invalid` data and fake unsubscribe token):

- Previews: `previews/01-complete.{html,txt}`, `previews/02-no-description.{html,txt}`, `previews/03-long-content.{html,txt}`
- Screenshots: `screenshots/01-complete-{desktop-680,mobile-390,mobile-320}.png`, `screenshots/02-no-description-{desktop-680,mobile-320}.png`, `screenshots/03-long-content-{desktop-680,mobile-320}.png`
- Chromium overflow check: `PREVIEW_ISSUES=[]` across all 7 preview renders.
- **Visual QA catch applied:** switched the two rounded card tables from `border-collapse: collapse` to `border-collapse: separate; border-spacing: 0;` so `16px`/`12px` rounded corners render cleanly.
- **Limitation:** Chromium HTML previewing verifies responsive layout, contrast, escaping, and wrapping — **actual Gmail, Outlook, and Apple Mail clients were not tested** in this environment.

---

## 10. Verification Results

| Check                                                                     | Result                                                                                                                                                            |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prettier (`--check --end-of-line auto`)                                   | Passed                                                                                                                                                            |
| ESLint (`npm run lint`)                                                   | Passed (0 errors)                                                                                                                                                 |
| TypeScript typecheck (`npm run typecheck`)                                | Passed across `shared`, `database`, `api`, `worker`, `web`                                                                                                        |
| Production build (`npm run build`)                                        | Passed (`vite build` in `3.90s`; `index-*.css` `64.35 kB` / `12.19 kB` gzip; `index-*.js` `349.94 kB` / `104.15 kB` gzip)                                         |
| Full unit & component tests (`npm test`)                                  | **64/64 files, 465/465 passed**                                                                                                                                   |
| Role bootstrap idempotency (`db-bootstrap-roles.mjs` × 2)                 | Passed (two consecutive runs, least-privilege `0019` ACL enforced)                                                                                                |
| Migration history verifier (`scripts/verify-migration-history.mjs`)       | Passed (fresh `0001`–`0019`, reversible `0019+0018+0017` → `0016`, `0016` refusal, reapply, `0019` ACL check, historical `0014` → `0016` backfill & quota denial) |
| Encrypted backup/restore drill (`scripts/db-backup-verify.mjs`)           | Passed (`19` applied/restored, `15` FORCE RLS tables, `9` Stage 18 indexes, `0` wrong owners, `0` PUBLIC `SECURITY DEFINER` executes, `0019` role isolation)      |
| PostgreSQL integration suite (`test:integration`, `0019` on PG 18.6)      | **24/24 files, 129/129 passed**                                                                                                                                   |
| Full Playwright E2E suite (`14/14` tests)                                 | **14/14 passed** (`12/12` dev-server specs on isolated `13001`/`15173`; `2/2` unmodified `stage17-1.spec.ts` `vite preview` tests on canonical `3001`/`5173`)     |
| `npm audit --audit-level=low`                                             | `found 0 vulnerabilities`                                                                                                                                         |
| `git diff --check`                                                        | Passed                                                                                                                                                            |
| `package.json`, `package-lock.json`, `infra/`, `render.yaml`, `0001–0018` | Unchanged                                                                                                                                                         |

---

## 11. Deployment Requirements, Rollback & Smoke-Test Checklist

- **Deploy order:** (1) Apply migration `0019_reminder_email_context_rpc` on Neon via `npm run db:migrate:prod` (additive, safe while old worker runs), then (2) deploy updated Render API/worker + web build.
- **Rollback:** Revert Render app commit safely with zero DB change needed because `app.reserve_email_delivery` signature is unchanged. Optionally run `0019` down migration only after rolling back worker code.
- **Production smoke-test checklist:**
  1. Confirm `0019_reminder_email_context_rpc` is recorded in `app.pgmigrations` and `saved_resources_worker` can execute it while `saved_resources_app` receives `permission denied`.
  2. Schedule a reminder on a test link with a title, description, and private note using an owner-controlled inbox.
  3. Confirm email arrives with generic subject, title, safe hostname, description, due time, working **View saved link** / **Manage email preferences** / **Unsubscribe** buttons, and zero private note text.
  4. Verify unsubscribe confirmation page requires clicking the button before disabling reminder emails.
  5. Verify Render logs contain no title, description, URL, email body, or unsubscribe token.

### Reproducible Verification Commands

```powershell
npm run lint
npm run typecheck
npm run build
npm test
npm run db:local:start
npm run db:migrate:test
npm run test:integration
# Stop any existing dev server on 3001/5173 before running Playwright E2E:
npx playwright test
npm run db:local:stop
npm audit --audit-level=low
git diff --check
```

---

## 12. Acceptance Criteria Matrix

| ID  | Status  | Evidence                                                                                                                                                                                       |
| --- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A01 | PASS    | Single template used in `handler.ts` for all eligible users.                                                                                                                                   |
| A02 | PASS    | Generic template code replaced; zero format selectors in UI/API.                                                                                                                               |
| A03 | PASS    | Schema rejects `emailFormat`; zero DB preference columns added.                                                                                                                                |
| A04 | PASS    | Title, hostname, description (optional), due time shown in card.                                                                                                                               |
| A05 | PASS    | Verified in unit, integration, and rendered previews.                                                                                                                                          |
| A06 | PASS    | Saved → extracted description priority verified.                                                                                                                                               |
| A07 | PASS    | Missing title/description/URL fallbacks verified.                                                                                                                                              |
| A08 | PASS    | Timezone/offset/DST formatting and delivery-delay note verified.                                                                                                                               |
| A09 | PASS    | Primary **View saved link** button targets `${origin}/app/resources/${resourceId}`.                                                                                                            |
| A10 | PASS    | **Manage email preferences** and **Unsubscribe** buttons verified.                                                                                                                             |
| A11 | PASS    | HTML + plain-text alternatives both carry equivalent information.                                                                                                                              |
| A12 | PASS    | `app.personal_notes` never read; canary test passes.                                                                                                                                           |
| A13 | PASS    | Lease, fence, owner, and delivery-ID checks pass on real PG 18.6.                                                                                                                              |
| A14 | PASS    | HTML/attribute escaping unit tests pass (`<img`, `<script`, quotes).                                                                                                                           |
| A15 | PASS    | Safe hostname derivation strips userinfo/path/query/fragment.                                                                                                                                  |
| A16 | PASS    | Existing POST-confirmed `/unsubscribe` flow preserved.                                                                                                                                         |
| A17 | PASS    | Existing `emailRemindersEnabled` preference enforced by `reserve_email_delivery`.                                                                                                              |
| A18 | PASS    | All retry/quota/dedup/crash-recovery integration tests pass.                                                                                                                                   |
| A19 | PASS    | Zero AI calls added during email composition.                                                                                                                                                  |
| A20 | PASS    | `package.json` and `package-lock.json` unchanged; 0 vulnerabilities.                                                                                                                           |
| A21 | PASS    | Canonical `#2441d5`, `#fdf5e9`, `#ffd641`, `#211915`, `#ffffff` palette used.                                                                                                                  |
| A22 | PARTIAL | Verified in Chromium at `680px`, `390px`, `320px`; Gmail/Outlook/Apple Mail not tested.                                                                                                        |
| A23 | PASS    | Unit (64/64, 465/465), PG integration (24/24, 129/129), migration verifier, backup/restore drill, role bootstrap ×2, build, lint, typecheck, audit (0), and Playwright E2E (14/14) all passed. |
| A24 | PASS    | `LegalPages.tsx` and `NotificationPreferencesCard.tsx` updated accurately.                                                                                                                     |
| A25 | PASS    | Report, sanitized previews, screenshots, and verified ZIP generated.                                                                                                                           |
| A26 | PASS    | No push, merge, deploy, prod migration, or prod email performed.                                                                                                                               |
