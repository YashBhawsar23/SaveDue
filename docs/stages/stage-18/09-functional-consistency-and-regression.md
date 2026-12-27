# Stage 18 — Functional Consistency and Regression Assessment

## Full E2E Lifecycle Coverage (`14/14` Passing, Real PostgreSQL 18.6 + Chromium)

1. `tests/e2e/auth.spec.ts` — Full auth lifecycle, verification, reset, sessions, account delete, isolation, responsiveness, axe.
2. `tests/e2e/stage06.spec.ts` (2 tests) — Library CRUD, notes, categories, tags, bulk ops, conflict recovery, sign-in broadcast, dirty-history integrity.
3. `tests/e2e/stage07.spec.ts` — Full-text search, filters, sorting, URL state, cross-account isolation, mobile & axe.
4. `tests/e2e/stage09.spec.ts` — Save-first extraction queueing, query-consent privacy modal, manual fallback, mobile & axe.
5. `tests/e2e/stage10.spec.ts` — AI consent toggle, deterministic enrichment, XSS plain text, suggestion acceptance, deadline review.
6. `tests/e2e/stage11.spec.ts` — Reminders, upcoming/overdue, snooze, complete, archive non-resurrection, AI deadline provenance.
7. `tests/e2e/stage12.spec.ts` — Notification centre, unread badge, mark read independent of reminder, preferences, isolation.
8. `tests/e2e/stage13-1.spec.ts` — Official homepage hero geometry (10 widths + landscape), FLIP, drawer trap, playground, FAQ, axe.
9. `tests/e2e/stage13.spec.ts` — Dashboard landing, quick save, duplicate detection, inbox triage, favourites, notifications, navigation.
10. `tests/e2e/stage16.spec.ts` — Related resources panel on desktop and `320px` mobile with long Unicode title, archive refresh & axe.
11. `tests/e2e/stage17-1.spec.ts` (2 tests) — Owner overview/directory at desktop + `320px`, ordinary-user denial on direct `/app/owner`.
12. `tests/e2e/stage17r.spec.ts` — Unsubscribe A→B race, invalid replacement, back/forward, explicit confirm, history state integrity.

## Test Suite Reliability Improvements

- **`apps/web/src/stage09.test.tsx`:** Added missing `cleanup()` in `afterEach` (the sole web test file missing it, resolving the historical poll-leak risk during contended runs).
- **Lazy-route `beforeAll` preloading:** Added targeted `beforeAll` module preloads in `stage06`, `stage06r`, `stage06r2`, `stage06r3`, `stage07`, and `stage09` so cold parallel Vitest transforms do not exhaust `findBy*`'s default 1,000 ms timeout (zero global timeout increases).
- **Migration tip updates:** Updated `scripts/verify-migration-history.mjs`, `scripts/safety.test.ts`, and the 7 historical integration suites asserting `0016` forward-only refusal to roll back `0018+0017` cleanly and re-apply both in `finally`.
- **Known parallel V8 coverage caveat:** `apps/web/src/stage06r2.test.tsx:716` (7 sequential bulk workflows in one `it()`) passes cleanly in `npm run check` (`393/393`) but exceeded the default `5,000 ms` timeout under V8 instrumentation (`392/393` with `--maxWorkers=1`). Unmodified per non-weakening rules.
