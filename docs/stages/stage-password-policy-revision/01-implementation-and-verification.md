# Password Policy Revision — Reduce Minimum Password Length to 10 Characters

- **Date:** 2026-12-29
- **Branch:** `feature-testing` (fast-forwarded to verified production baseline `671c05e`, PR #26)
- **Scope:** Narrowly scoped authentication policy revision reducing the minimum password length from `15` to `10` characters consistently across shared validation, Better Auth configuration, Fastify routes, frontend new-password forms, active documentation, and automated tests.

---

## 1. Previous vs Updated Password Policy

| Rule                                                           | Previous                                 | Updated                |
| -------------------------------------------------------------- | ---------------------------------------- | ---------------------- |
| Minimum password length (`MIN_PASSWORD_LENGTH`)                | `15`                                     | `10`                   |
| Maximum password length (`MAX_PASSWORD_LENGTH`)                | `128`                                    | `128` (unchanged)      |
| Composition rules (uppercase/lowercase/digit/symbol)           | None                                     | None (unchanged)       |
| Spaces & passphrases                                           | Permitted                                | Permitted (unchanged)  |
| NUL byte & whitespace-only rejection                           | Enforced                                 | Enforced (unchanged)   |
| Low-variety repeat check (`Set <= 2 && length < 24`)           | Enforced                                 | Enforced (unchanged)   |
| Local common/weak password blocklist (`COMMON_WEAK_PASSWORDS`) | 17 entries                               | 17 entries (unchanged) |
| MFA / 2FA                                                      | None                                     | None (not introduced)  |
| Password hashing                                               | `scrypt` (`N=32768, r=8, p=3, dkLen=64`) | Unchanged              |
| Sign-in / current-password minimum check                       | None (hash verification only)            | None (unchanged)       |

---

## 2. Modified Files

| File                                             | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared/src/auth-validation.ts`         | Updated `MIN_PASSWORD_LENGTH` from `15` to `10`; updated JSDoc noting the deliberate departure from NIST SP 800-63B-4's 15-character single-factor recommendation and blocklist scope limitation.                                                                                                                                                                                                                                                                                                                                             |
| `apps/api/src/auth.ts`                           | Replaced hardcoded `minPasswordLength: 15` / `maxPasswordLength: 128` with imported `MIN_PASSWORD_LENGTH` / `MAX_PASSWORD_LENGTH` from `@saved-resources/shared` (single source of truth).                                                                                                                                                                                                                                                                                                                                                    |
| `apps/web/src/components/PasswordField.tsx`      | Added optional `minLength?: number` prop (without adding `maxLength`, preserving no-truncation policy).                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `apps/web/src/pages/PublicPages.tsx`             | Passed `minLength={MIN_PASSWORD_LENGTH}` on registration and reset-password `PasswordField` instances; updated hint text to `"Use at least 10 characters. Longer passwords are recommended."`. Sign-in remains unrestricted.                                                                                                                                                                                                                                                                                                                  |
| `apps/web/src/pages/AccountPages.tsx`            | Passed `minLength={MIN_PASSWORD_LENGTH}` on the change-password new-password `PasswordField`; updated hint text to `"Use at least 10 characters. Longer passwords are recommended."`. Current-password inputs remain unrestricted.                                                                                                                                                                                                                                                                                                            |
| `docs/architecture/authentication.md`            | Updated registration flow summary (`10–128 chars`) and added Section 6 documenting single source of truth, NIST SP 800-63B-4 departure, and blocklist scope.                                                                                                                                                                                                                                                                                                                                                                                  |
| `docs/decisions/0008-authentication-strategy.md` | Added dated amendment cross-referencing this revision without rewriting Stage 03 history.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `packages/shared/src/auth-validation.test.ts`    | Added boundary tests for `""`, `8`, `9`, `10`, `11`, `14`, `15`, `>15`, `128`, `129`, whitespace-only, repeated characters (`"a".repeat(10)`, `"ab".repeat(5)`), blocklist (`"password12345678"`), NUL byte, and exact error string.                                                                                                                                                                                                                                                                                                          |
| `apps/web/src/App.test.tsx`                      | Verified `/register` and `/reset-password` render `minlength="10"`, no `maxlength`, updated hint wording, and client-side rejection of a 9-character password; verified `/sign-in` omits `minlength`.                                                                                                                                                                                                                                                                                                                                         |
| `apps/api/src/auth.integration.test.ts`          | Added real-PostgreSQL test covering registration (9-char rejected, blocked common password rejected, 10-char accepted, longer password accepted), sign-in (both 10-char and longer passwords; wrong password rejected), reset (9-char rejected, 10-char accepted, consumed replay rejected, expired token rejected, old password rejected, new password works), and password change (9-char rejected with redacted sensitive-route details, wrong current rejected, 10-char accepted, other sessions revoked, `password_changed` email sent). |

Historical stage reports under `docs/stages/` were preserved untouched as historical records.

---

## 3. Security Implications & Limitations

- **Deliberate standards departure:** Reducing the minimum password length from `15` to `10` characters without MFA/2FA is an explicit owner-approved departure from the **15-character single-factor recommendation in NIST SP 800-63B-4**. SaveDue does **not** claim compliance with that password-length recommendation.
- **Local blocklist scope limitation:** `COMMON_WEAK_PASSWORDS` contains only 17 hardcoded strings (all 15–25 characters long) with zero external API calls (`NFR-COST-001` zero-cost, privacy-preserving). It is **not** comprehensive breached-password screening and does **not** cover common 10–14 character passwords (beyond the low-variety check rejecting inputs with `<= 2` unique characters under 24 chars, whitespace-only strings, and NUL bytes).
- **Compensating controls preserved:** OWASP `scrypt` (`N=32768, r=8, p=3, dkLen=64`), `AuthWorkLimiter`, PostgreSQL-backed IP and account rate limits, duplicate/enumeration masking, Origin/CSRF validation, session revocation on reset/change, HMAC-signed `HttpOnly`/`SameSite=Lax`/`Secure` cookies, single-use hashed reset tokens, email verification (`autoSignInAfterVerification: false`), and private-beta allowlist enforcement all remain unchanged.
- **Transactional emails unchanged:** Email verification, password reset, and password-changed templates contain no 15-character wording and were not modified.

---

## 4. Existing-User Compatibility & Database Migrations

- **No database migration required.** No schema constraint enforces password length (`app.accounts.password` stores `scrypt` hashes only).
- All existing password hashes remain valid.
- Existing users are not forced to reset passwords or sign in again; existing sessions and verification statuses are unaffected.
- Longer passwords (15–128 characters) remain fully supported for registration, sign-in, reset, and change.
- Sign-in and `currentPassword` verification do not apply new-password minimum-length rules.

---

## 5. Verification Results

All checks ran locally against isolated PostgreSQL (`127.0.0.1:55432`) and mocked email delivery:

- **Prettier (`npx prettier --check --end-of-line auto .`):** Uninterrupted pass.
- **ESLint (`npm run lint`):** Uninterrupted pass (`0` errors, `0` warnings).
- **Typecheck (`npm run typecheck`):** Uninterrupted pass across all 5 workspaces (`shared`, `database`, `api`, `web`, `worker`).
- **Production Build (`npm run build`):** Uninterrupted pass across all workspaces (`web` built in `4.01s`).
- **Unit & Component Tests (`npm test`):** Uninterrupted pass — **66/66 files, 483/483 tests passed**.
- **Dependency Audit (`npm audit --audit-level=low`):** `0 vulnerabilities`.
- **`git diff --check`:** Passed.
- **Migration History (`scripts/verify-migration-history.mjs`):** Uninterrupted pass (`0001–0019`, rollback `0019+0018+0017 -> 0016`, `0016` refusal, re-apply, privilege & quota-backfill checks).
- **Backup & Restore (`scripts/db-backup-verify.mjs`):** Uninterrupted pass (`19` migrations, `15` `FORCE RLS` tables, `9` Stage 18 indexes, wrong-key/tamper/overwrite refusal, post-restore isolation verified).
- **PostgreSQL Integration Tests:**
  - Uninterrupted `npm run test:integration`: `22/24` files passed (`128/130` tests, including `stage03r2.integration.test.ts` 6/6 with `DEADLOCK-FIX` in `12.48s`). Two failures: (1) our new assertion in `auth.integration.test.ts` expected the raw error message instead of the existing sensitive-route redacted `{ code: "VALIDATION_ERROR", message: "Request validation failed", details: [] }` shape; (2) `reminders.integration.test.ts` hit a transient concurrent `deadlock detected` inside `runMigrationsDown`.
  - After correcting the assertion in `auth.integration.test.ts`, targeted rerun of `auth.integration.test.ts` and `reminders.integration.test.ts`: **2/2 files, 16/16 tests passed**.
- **Playwright E2E + axe (`npm run test:e2e`):** Uninterrupted pass — **14/14 tests passed in `4.6m`** (including `auth.spec.ts` in `37.2s`).

---

## 6. Deployment & Rollback Considerations

### Deployment

- No database migrations, environment variable changes, or credential rotations are required.
- Standard Render deploy from `main` after separate review, push, and PR merge approval updates both API and bundled web UI atomically.

### Rollback Considerations

- **Critical lockout safety:** If `MIN_PASSWORD_LENGTH` is ever raised back to `15` in the future, **do NOT** enforce the new minimum during sign-in or `currentPassword` verification (keep sign-in unrestricted, matching current `PasswordField` / Better Auth / Zod behavior).
- Any users who registered, reset, or changed to a `10–14` character password while this policy was active will continue to sign in safely; only subsequent new-password creation/reset/change operations would require the higher minimum.
- Because no database migration is involved, rolling back the code commit cleanly reverses the creation policy without schema rollback or account data loss.
