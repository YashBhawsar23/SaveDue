# Stage 13 — Security and Privacy Verification

## 1. Authentication, Authorisation & Session Isolation

- `GET /api/dashboard` requires `requireVerifiedAuth`:
  - Anonymous requests return HTTP `401`.
  - Authenticated but unverified accounts return HTTP `403`.
- Protected client prefix `"/api/dashboard"` added to `PROTECTED_API_PREFIXES` in `apps/web/src/api.ts`, attaching session-context headers (`X-Expected-User-Id`, `X-Expected-Session-Id`).
- All dashboard mutations in `DashboardPage.tsx` capture `captureExpectedAuthContext()` and check `isCurrentSession(vars.capturedGen)` before updating cache, navigating, or displaying toasts.
- Cache invalidation is strictly scoped to `[userId, "dashboard"]`; empty `userId` is a no-op (unit-tested in `apps/web/src/stage13.test.tsx`).

## 2. Database Isolation & RLS

- Every `getDashboardSnapshot()` call runs inside `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` with transaction-local `set_config('app.current_user_id', $1, true)` against existing `FORCE RLS`-protected tables.
- Alternating pooled requests between Alice and Bob in `apps/api/src/dashboard.integration.test.ts` verify zero tenant-context leakage.
- Error paths issue `ROLLBACK` and release the connection with `destroy = true` (`client.release(true)`) so failed connections never re-enter the pool.

## 3. Data Minimisation & No Sensitive Leaks

- Verified in `apps/api/src/dashboard.integration.test.ts` with seeded canary secrets:
  - Private note body (`SUPER_SECRET_ALICE_PRIVATE_NOTE_CANARY`) **absent** from JSON payload.
  - Extracted readable text (`SUPER_SECRET_EXTRACTED_BODY_CANARY`) **absent**.
  - AI summary (`SUPER_SECRET_AI_SUMMARY_CANARY`) **absent**.
  - Other user's resource title (`Bob Private Resource`) **absent**.
- `Cache-Control: no-store` and `Pragma: no-cache` headers prevent shared/browser caching of dashboard responses.
- Zero `localStorage` or `sessionStorage` persistence of dashboard data.
- Production web bundle leak scan (`apps/web/dist`): **`WEB_BUNDLE_LEAK_CHECK=CLEAN`** (zero hits for `REMINDER_BREVO_API_KEY`, `DATABASE_URL`, `DATABASE_WORKER_URL`, `DATABASE_MIGRATION_URL`, `BETTER_AUTH_SECRET`, `email_unsubscribe_tokens`, `reserve_email_delivery`, `discover_due_reminders`, `revoke_user_unsubscribe_tokens`, `saved_resources_worker`, `saved_resources_migrator`, `xkeysib-`).

## 4. XSS & URL Safety

- Titles such as `<script>alert(1)</script> Safe Title` render strictly as React text nodes (verified in `apps/web/src/stage13.test.tsx`).
- Quick Save rejects `javascript:alert(1)` client-side via `validateAndNormalizeResourceUrl` without issuing a network request, and shows an explicit privacy hint whenever query parameters are present in a URL.

## 5. Notification Privacy & Consent

- Opening or reloading the Dashboard **never** marks unread notifications as read (verified in both `apps/api/src/dashboard.integration.test.ts`, `apps/web/src/stage13.test.tsx`, and `tests/e2e/stage13.spec.ts` across a page reload).
- Cross-account browser sign-out/sign-in test in `tests/e2e/stage13.spec.ts` confirms Bob sees a fresh empty Dashboard with zero Alice data.
- Existing Stage 06/07 account-switch & `__srScope` Back-history isolation tests (`stage06r`, `stage06r2`, `stage06r3`, `stage07.test.tsx`, `stage07.spec.ts`) all pass.

## 6. Dependency Hygiene

- `npm audit --audit-level=low`: **`found 0 vulnerabilities`**.
- Zero new runtime dependencies introduced.
