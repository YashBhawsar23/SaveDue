# Stage 03 — Implementation Report

- **Date:** 2026-12-21
- **Repository:** `F:\saved-resources` (`saved-resources`, temporary working title)
- **Branch & Base Commit:** `feature-testing` (synced to approved Stage 02 merge `2e70f24`, feature commit `d0707e6`; `main` untouched; Stage 03 changes uncommitted pending independent review)
- **Status:** Implemented and locally verified — **pending independent review and approval** (Stage 04 not started).

---

## 1. Summary of Implemented Scope

- **Database (`0003_auth_and_user_preferences.sql`):** Created `app.users`, `app.sessions`, `app.accounts`, `app.verifications`, `app.rate_limits`, and RLS-protected `app.user_preferences` (`ENABLE` + `FORCE ROW LEVEL SECURITY` with default-deny policies). Preserved `0001` and `0002` unchanged; advanced `app.foundation_metadata.stage_version` to `'stage-03'`; kept `app.pgmigrations` inaccessible and `app.foundation_metadata` `SELECT`-only.
- **Shared package (`packages/shared`):** Added Zod-free `auth-validation.ts` (`@saved-resources/shared/auth-validation`) and Zod API contracts (`auth.ts`).
- **Database package (`packages/database`):** Added `withUserTransaction()` (parameterized transaction-local `set_config`), concurrency-safe PostgreSQL rate limiter (`rate-limit.ts` with SHA-256 hashed keys), RLS-protected `user-preferences.ts`, and `accounts-repo.ts` (safe session listing/revocation omitting `token`, atomic password change, transactional permanent account deletion).
- **Backend API (`apps/api`):** Integrated `better-auth@1.7.31` + `kysely@0.29.10` (`PostgresDialect`, `schemaName: "app"`, reusing single `pg.Pool`). Added strict auth/email config validation (fail-closed in prod), `AuthEmailAdapter` (`local-outbox`, `memory`, fail-closed prod), sanitised Better Auth logger callback (preventing `23505` email leakage), `disabledPaths`, CSRF/Origin validation, trusted-origin URL construction, token stripping, open-redirect sanitisation, and self-scoped `/api/me`, `/api/sessions`, `/api/sessions/:sessionId`, `/api/sessions/revoke-others`, `/api/account/password`, `/api/account/delete`.
- **Frontend (`apps/web`):** Implemented zero-extra-dependency History API router, `AuthProvider` (zero `localStorage`/`sessionStorage` auth secrets), accessible `PasswordField`, and all 13 required routes (`/`, `/register`, `/sign-in`, `/verify-email-pending`, `/verify-email`, `/forgot-password`, `/reset-password`, `/app`, `/settings/profile`, `/settings/password`, `/settings/sessions`, `/settings/delete-account`, `/account-deleted`). Updated Vite dev proxy to preserve `/api` prefix for auth/account routes.
- **Dev CLI & CI:** Added `scripts/inspect-outbox.mjs` (safe metadata default; `--links` / `--clear` opt-in). Updated `.github/workflows/ci.yml` with ephemeral `BETTER_AUTH_SECRET`, `EMAIL_TRANSPORT=memory`, and Playwright E2E + axe verification.

---

## 2. Self-Review Bugs Found & Fixed During Stage 03

1. **React 19 `react-hooks/set-state-in-effect` lint errors (`apps/web`):** Refactored initial session/session-list fetches to async `.then()` callbacks with cancellation flags and removed redundant profile sync effect.
2. **Better Auth internal `23505` log detail leakage (`apps/api/src/auth.ts`):** Observed raw PostgreSQL `detail: Key (lower(email))=(...)` emitted during concurrent signup race test. Added sanitised `logger` callback stripping raw payloads and disabling verbose output in `test`.
3. **Concurrent atomic rate-limit upsert `rate_limits_pkey` collision (`packages/database/src/rate-limit.ts`):** Reusing `key` as `id` caused `23505` on concurrent inserts instead of hitting `ON CONFLICT (key)`. Fixed by supplying `randomUUID()` for `id`.
4. **Browser ICU timezone alias (`tests/e2e/auth.spec.ts`):** Chromium's `Intl.supportedValuesOf("timeZone")` lists `Asia/Calcutta` rather than `Asia/Kolkata`. Updated test selection to `America/New_York` (universal across OS/ICU builds); backend accepts both canonical and alias names.

---

## 3. Zero-Cost and Free-Tier Compatibility Assessment

- **Recurring cost:** **₹0 (\$0) per month.** Zero paid SaaS, Redis, managed auth, CAPTCHA, or external email account required.
- **Dependencies added:** `better-auth@1.7.31` (MIT), `kysely@0.29.10` (MIT), `@playwright/test@1.66.1` (Apache-2.0, dev-only), `@axe-core/playwright@4.14.1` (MPL-2.0, dev-only). Zero frontend runtime dependencies added.
- **512 MB RAM target:** Reuses the **single existing `pg.Pool`** (`max=10`). Measured `scrypt(N=16384, r=16, p=1)` baseline: `130 ms` hash / `128 ms` verify, `35 MB` RSS / `6 MB` heap baseline (transient ~32 MiB native memory per concurrent hash — bounded by durable rate limiting before hashing).
- **Bundle efficiency:** `apps/web` production JS `276.02 kB` (`79.07 kB` gzip), CSS `18.19 kB` (`4.36 kB` gzip) — zero Zod, DB, or auth server code bundled.
- **Ephemeral filesystem rule:** Local file outbox (`.local/email-outbox/`) is strictly forbidden in `production` (`loadApiConfig` and `createEmailAdapter` fail closed). Durable data lives strictly in PostgreSQL.
- **Deferred zero-cost decisions:** Production transactional email provider (Stage 12/19, sender-domain DNS verification prerequisites), free-tier hosting validation (Render Free / Cloudflare Pages / Neon Free), and bounded batch worker scheduling (Stage 08).
