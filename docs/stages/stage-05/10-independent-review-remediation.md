# Stage 05-R — Independent Review Remediation and Handover Verification

- **Date:** 2026-12-22
- **Branch:** `feature-testing` (HEAD `88478c6`, matching `origin/main` PR #4 merge; ahead `1` of `origin/feature-testing` `5b4432b`)
- **Runtime:** Windows · Node.js `v26.15.1` · npm `11.21.3` · PostgreSQL `18.6` (isolated `.local/pgdata` on `127.0.0.1:55432`; system service on `5432` untouched)
- **Status:** **READY FOR INDEPENDENT STAGE 05-R REVIEW** (no commit, push, merge, deployment, or Stage 06 work performed)
- **Budget:** `NFR-COST-001` **₹0 (\$0)/month** preserved; zero new dependencies, zero Redis, zero external services.

---

## 1. Initial Handover Assessment & Archive Comparison

- Confirmed active working directory `F:\saved-resources`, clean Git baseline at `88478c6` (PR #4 merge containing Stage 04-R2 readiness timeout correction `5b4432b`), zero staged changes, and zero leftover processes on ports `55432`, `3001`, or `5173`.
- Verified historical archive `F:\saved-resources-stage-05-review.zip`: `986,505` bytes, `205` entries, SHA-256 `36912974787e593b747d95a5ccc520c576787c5c914dff9a384ff664e1661f9a`.
- Byte-for-byte SHA-256 comparison against the current working tree: **`ONLY_IN_ZIP=0`, `ONLY_ON_DISK=0`, `DIFF_CONTENT=0`** (no post-archive drift or partially edited files from prior Codex execution).
- Migrations `0001`–`0004` confirmed unmodified; `0005_resource_organisation.sql` applied cleanly on both `saved_resources_dev` and `saved_resources_test` (`pending: []`).
- Preserved all existing Stage 05 implementation files (`organisation-repo.ts`, `organisation-routes.ts`, `cursor.ts`, `organisation.ts`, `0005_resource_organisation.sql`, `ADR-0016`, Stage 05 reports `01`–`09`, Stage 04-R2 `health.ts`).

---

## 2. Targeted Remediations (`FIX-S5R-01`–`FIX-S5R-05`)

### `FIX-S5R-01` — Fail-Closed Integration Test Cleanup (Medium)

- **Root cause:** `apps/api/src/organisation.integration.test.ts` (and the four earlier Stage 03–04 API integration suites: `resources`, `auth`, `stage03r`, `stage03r2`) called `cleanTables()` / `cleanAuthTables()` unconditionally in `afterAll()`, even if `beforeAll()` threw during `verifyConnectedDatabaseIdentity()`. `packages/database/src/database.integration.test.ts` also had unguarded nested `DROP TABLE IF EXISTS` calls in `afterAll()`.
- **Correction:** Added explicit `targetVerified = false` tracking across all 6 integration suites (set `true` only after **both** runtime and migration connection identities pass), guarded `beforeEach` mutations and `afterAll` destructive cleanup (`DELETE`/`DROP`) on `targetVerified`, and ensured acquired pools still close on partial setup failure while preserving the original setup error.
- **Regression test:** Added [`apps/api/src/integration-cleanup.test.ts`](../../../apps/api/src/integration-cleanup.test.ts) (`5/5` passing): verified normal cleanup on valid identities; skipped destructive SQL and closed pools on runtime mismatch, migration mismatch, elevated privileges (`rolbypassrls: true`), and partial setup failure.

### `FIX-S5R-02` — Non-Vacuous Private-Note Logging Verification (Medium)

- **Root cause:** `apps/api/src/organisation.integration.test.ts` used `makeConfig()` with `LOG_LEVEL: "silent"` while asserting captured logs omitted `s5-private-marker`, allowing the assertion to pass vacuously against empty logs.
- **Correction:** Added `FIX-S5R-02` integration test in [`apps/api/src/organisation.integration.test.ts`](../../../apps/api/src/organisation.integration.test.ts) with `LOG_LEVEL: "info"` and `disableRequestLogging: false` capturing real Pino JSON output into an in-memory stream across: category/tag creation, resource create/update/detail/list with private note, invalid note/category/tag payloads (`400`), cross-account association refusal (`404`), bulk stale-version conflict (`409`), and an induced DB error (`500`).
- **Verification:** Confirmed `parsedLines.length > 10`, real safe route templates emitted (`"/api/categories"`, `"/api/tags"`, `"/api/resources"`, `"/api/resources/:resourceId"`, `"/api/resources/bulk"`), list omits `note` body while returning `hasNote: true`, authorised create/update/detail return `note`, and zero private-note, dictionary, URL, title, DB error detail, resource/category/tag ID, or session-cookie markers appear in logs or error responses.

### `FIX-S5R-03` — Shared Rate-Limit Verification (Medium)

- **Root cause:** Existing Stage 05 test exercised `res:bulk` exhaustion but did not prove shared `res:write` / `res:read` budgets across category, tag, resource, and bulk route families or user isolation.
- **Correction:** Added `FIX-S5R-03` integration test in [`apps/api/src/organisation.integration.test.ts`](../../../apps/api/src/organisation.integration.test.ts) using low validated limits (`res:write = 3`, `res:read = 3`, and separately `res:bulk = 2` with `res:write = 10`).
- **Verification:** Confirmed alternating `POST` across categories, tags, resources, and bulk shares `res:write` (`429 RATE_LIMITED` with positive `Retry-After`, zero DB mutations on rejected requests); alternating `GET` across categories, tags, and resources shares `res:read`; separate `res:bulk` rejects the 3rd bulk call (`429`, resource stays `active`) while `res:write` still permits `POST /api/categories` (`201`); User B keeps independent read/write budgets.

### `FIX-S5R-04` — Explicit Negative RLS Write Matrix (Medium)

- **Root cause:** Existing RLS test covered read/DDL denial and representative cross-owner writes, leaving parts of the full 5-table write matrix (unset vs empty context, cross-owner `INSERT`/`UPDATE`/`DELETE`, immutable `user_id` mutation attempts) unexercised individually.
- **Correction:** Added `FIX-S5R-04` integration test in [`apps/api/src/organisation.integration.test.ts`](../../../apps/api/src/organisation.integration.test.ts) on a single reused physical connection (`poolMax: 1`, verified same `pg_backend_pid()`) under `saved_resources_test_app` across all 5 tables (`app.categories`, `app.tags`, `app.resource_tags`, `app.personal_notes`, `app.resources`).
- **Verification:** Verified unset and empty (`''`) context (`0` rows / `42501`), cross-owner `INSERT` (`42501`), cross-owner `UPDATE`/`DELETE` (`0` rows or `42501` where `UPDATE` is ungranted on `resource_tags`), immutable `user_id` changes (`42501`), composite FK rejections (`23503`), post-commit context reset (`0` rows), and `snapshot(b)` unchanged.

### `FIX-S5R-05` — API Documentation Consistency (Low)

- Updated [`apps/api/src/app.ts`](../../../apps/api/src/app.ts) OpenAPI `info.version` from `0.4.0` → `0.5.0`, added explicit top-level `Organisation` tag, and clarified `Resources` tag description; updated assertions in [`apps/api/src/api.test.ts`](../../../apps/api/src/api.test.ts).
- Updated stale Stage 04 comments in [`apps/api/src/resources-routes.ts`](../../../apps/api/src/resources-routes.ts) and [`packages/shared/src/resources.ts`](../../../packages/shared/src/resources.ts) to accurately document Stage 05 fields and summary-vs-detail note projection.

---

## 3. Additional Confirmed Review Findings (Section 11)

Two minor real logging-consistency defects were found during focused review and resolved minimally:

1. **Organisation route-template sanitisation ([`packages/shared/src/logging.ts`](../../../packages/shared/src/logging.ts), [`packages/shared/src/resource-url.test.ts`](../../../packages/shared/src/resource-url.test.ts)):** `/api/resources/bulk` matched `/^\/api\/resources\/[^/]+$/` and was logged misleadingly as `/api/resources/:resourceId`, while `/api/categories*` and `/api/tags*` fell through to `/[redacted]`. Added exact static entries (`/api/resources/bulk`, `/api/categories`, `/api/tags`) and item patterns (`/api/categories/:categoryId`, `/api/tags/:tagId`).
2. **Missing safe warning log on organisation lock contention ([`apps/api/src/app.ts`](../../../apps/api/src/app.ts)):** The `55P03`/`40P01` branch in the global error handler returned `503` with `Retry-After: 1` without emitting a safe structured event. Added `request.log.warn({ requestId, event: "organisation.lock_contention", sqlState }, ...)` matching `resources-routes.ts`.

No defects were found in auth, CSRF, composite FKs, RLS policies, lock ordering, transaction rollback, bulk atomicity, no-op updates, version increments, or zero-cost compliance.

---

## 4. Verification Results

- **Note on repeated concurrency runs:** `organisation-repo.ts` and `resources-repo.ts` transaction/locking logic were **not modified** in Stage 05-R; prior Codex 5-run stress evidence (`5/5` consecutive runs, `40/40` executions) remains valid alongside the fresh runs below.
- `node --version` / `npm --version`: `v26.15.1` / `11.21.3`.
- `npm run db:status` / `npm run db:status:test`: both applied `0001`–`0005`, `pending: []`.
- Targeted `apps/api/src/organisation.integration.test.ts`: **`11/11` passed** (`21.44s`; `EXPLAIN` `Execution Time: 0.361 ms`, `Buffers: shared hit=188`, `Index Scan using ix_resources_user_created_id`).
- `npm run check` (`format:check`, `lint`, `typecheck`, `test`, `build`): exit `0` — `0` lint warnings, `5/5` typechecks, **`15/15` unit files (`134/134` tests, `11.75s`)**, `5/5` builds (`apps/web` JS `276.55 kB` / `79.18 kB` gzip).
- `npm run test:coverage` (unit-only V8): `15/15` (`134/134`, `13.18s`); All files **`47.76%` Stmts / `48.5%` Branch / `43.03%` Funcs / `48.7%` Lines**; `organisation.ts`: `91.66%` / `88.23%` / `80%` / `90.47%`; `resource-url.ts`: `91.66%` / `91.46%` / `100%` / `93.16%`.
- `npm audit`: exit `0` (`found 0 vulnerabilities`).
- `npm run test:integration` (full 7-file PG `18.6` suite): exit `0` — **`7/7` files, `52/52` tests passed** (`106.17s`).
- `npm run test:e2e` (Chromium `1260` + axe + nav contrast + renewal): exit `0` — **`1/1` passed** (`19.6s` test / `26.1s` total).
- `npm run dev:worker`: exit `0` (`worker.smoke_complete`, `processedJobs: 0`).
- `git diff --check` & `git diff --cached --check`: exit `0`. Isolated PostgreSQL `18.6` stopped cleanly.

## 5. Remaining Limitations

- Remote GitHub Actions CI (`S5-67`) remains `NOT VERIFIED` until commit and push are authorised.
- POSIX Linux process-group tests continue to rely on Linux GitHub Actions CI.
- Stage 06 UI, search, background jobs, webpage extraction, AI enrichment, reminders, and notifications remain deferred.
- No manual owner intervention or environment changes are required for local verification.
