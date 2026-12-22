# Stage 04-R — Remediation and Reverification Report

- **Date:** 2026-12-22
- **Branch:** `feature-testing` (HEAD `907c302`, matching `origin/feature-testing`; `origin/main` at approved Stage 03 merge `2804644`; local `main` untouched at `95c2ac6`)
- **Status:** **READY FOR FINAL INDEPENDENT STAGE 04 APPROVAL** (no commit, push, merge, deployment, or Stage 05 work performed)
- **Budget:** `NFR-COST-001` **₹0 (\$0)/month** preserved; zero new dependencies added; zero external services or URL fetching introduced.

---

## 1. Summary of Findings Resolved (`FIX-S4R-01`–`FIX-S4R-05`)

### `FIX-S4R-01` — Strict URL Validation Edge Cases

- **Affected files:** [`packages/shared/src/resource-url.ts`](../../../packages/shared/src/resource-url.ts), [`packages/shared/src/resource-url.test.ts`](../../../packages/shared/src/resource-url.test.ts)
- **Reproduced pre-fix bypasses (8/8 confirmed):**
  - `http://%31%32%37.1/`, `http://127.1./`, `http://0x7f000001./`, `http://１２７.１/` (all normalised to `http://127.0.0.1/`)
  - `https://[::1]:/` (empty IPv6 port accepted)
  - `https://example..com/` (empty interior DNS label accepted)
  - `https://example.com/%zz`, `https://example.com/abc%` (malformed percent escapes accepted)
- **Root-cause fixes:**
  1. Reject unpaired UTF-16 surrogates (`hasUnpairedSurrogate`, code `INVALID_UNICODE`) before encoding/parsing in both URL and optional text validation.
  2. Reject forbidden control characters (including leading/trailing CR, LF, TAB, NUL) **before** trimming only ordinary ASCII spaces (`U+0020`).
  3. Dedicated raw authority parser (`parseRawAuthorityHost`) rejecting `%` in authority (`AMBIGUOUS_HOST`), empty ports on both IPv4/domain and bracketed IPv6 (`MALFORMED_URL`), and malformed port syntax.
  4. Extended `isAmbiguousNumericIpv4Host` + post-parse **canonical IPv4 invariant**: whenever `isCanonicalIpv4(parsed.hostname)` is `true`, `authorityCheck.host` must equal `parsed.hostname` verbatim (defeating percent-encoding, fullwidth digits, ideographic dots, trailing dots, hex, octal, and shorthand bypasses cleanly).
  5. DNS label validation (`hasValidDomainLabels`) rejecting empty interior labels, leading dots, multiple trailing dots, leading/trailing hyphens, labels > `63` chars, and hosts > `253` chars while preserving valid Punycode IDNs (`münchen.de`, `日本語.jp`).
  6. Malformed percent-escape check (`/%(?![0-9a-fA-F]{2})/`, code `MALFORMED_PERCENT_ENCODING`) rejecting `%zz`, `abc%`, `%2`, `%2g` while preserving valid `%XX` escapes verbatim.
  7. Syntactic acceptance of canonical dotted-decimal IPv4 (e.g. `http://127.0.0.1/`) remains explicitly documented as **NOT** SSRF-safe (Stage 09 handles network/SSRF protection).
- **Verification:** `resource-url.test.ts` (`7/7`, `resource-url.ts`: `91.66%` Stmts / `91.46%` Branch / `100%` Funcs / `93.16%` Lines) + `POST`/`PATCH` API rejection tests in `resources.integration.test.ts`.

### `FIX-S4R-02` — Resource Mutation Concurrency & Canonical Owner Lock Ordering

- **Affected files:** [`packages/database/src/resources-repo.ts`](../../../packages/database/src/resources-repo.ts), [`apps/api/src/resources-routes.ts`](../../../apps/api/src/resources-routes.ts)
- **Honest pre-fix empirical probe (`saved_resources_test`, PG `18.6`):**
  - Barrier-synchronised URL exchange (`r1 → b`, `r2 → a`): **`[{"ok":false,"code":"23505"},{"ok":false,"code":"23505"}]`** — **did NOT reproduce a `40P01` deadlock**; both failed unique-index checks against the other's committed row.
  - Barrier-synchronised same-target update (`r1 → c`, `r2 → c`): **`[{"ok":false,"code":"23505"},{"ok":true}]`**.
- **Structural fix implemented:**
  - Added `SELECT id FROM app.users WHERE id = $1 FOR UPDATE` immediately after `SET LOCAL lock_timeout = '5000ms'` at the start of both `updateResource()` and `deleteResource()` (matching `createResource()`).
  - Establishes one canonical lock hierarchy across all resource writes: **`app.users (FOR UPDATE)` → `app.resources (FOR UPDATE)` → DML**, never acquiring credential locks afterwards (compatible with Stage 03 `907c302` account deletion). Different users remain completely parallel.
  - Added narrow lock-contention handling (`55P03` / `40P01` → retryable HTTP `503 SERVICE_UNAVAILABLE` with `Retry-After: 1`) in `resources-routes.ts`, leaving all other DB errors truthful and unmasked.
- **Verification:** Same-target update (`[200, 409]`), URL exchange (`[409, 409]`), create-vs-update (`[201, 409]` / `[409, 200]`), update-vs-delete (`[200, 404]` + `204`), `55P03` proxy fault (`503` + `retry-after: 1`), and 30-sample owner-lock benchmark (`create` `4.40 / 9.95 ms`, `update` `5.17 / 9.83 ms`, `delete` `1.71 / 7.25 ms`).

### `FIX-S4R-03` — Complete Security, RLS, Rate-Limit & Enabled-Logging Privacy Verification

- **Affected files:** [`apps/api/src/app.ts`](../../../apps/api/src/app.ts) (added optional `disableRequestLogging?: boolean`), [`apps/api/src/resources.integration.test.ts`](../../../apps/api/src/resources.integration.test.ts)
- **Changes & verification:**
  - Fixed `{ ...testDbConfig, max: 1 }` typo → **`{ ...testDbConfig, poolMax: 1 }`** (`pidA === pidB`).
  - Completed auth matrix across **all 5 routes**: missing (`401`), revoked (`401`), expired (`401`), absolute-expired (`401`), and unverified user with valid session (`email_verified = false` → `403`).
  - Completed cross-account isolation matrix: A/B list separation, A's cursor submitted by B leaks zero A rows, forged `userId` (`400`), indistinguishable `404` payloads vs nonexistent UUID, cross-user `DELETE` (`204`, target untouched).
  - Added direct runtime-role RLS denials: cross-user `INSERT` (`42501`), cross-user `UPDATE` (`0` rows), ownership transfer (`42501`), cross-user `DELETE` (`0` rows), `DISABLE ROW LEVEL SECURITY` (`42501`), `ALTER POLICY` (`42501`).
  - Verified **both read and write** rate limits hit `429` despite rotating spoofed `X-Forwarded-For` headers (also fixed write test ordering because schema-invalid `POST` returns `400` from Zod before handler rate limiting).
  - Verified privacy with **normal request logging genuinely ENABLED** (`disableRequestLogging: false`): captured Pino stream verified `rawLogs.length > 0`, template routes `"/api/resources"` and `"/api/resources/:resourceId"`, and **zero** leaks of URL secret canary, title canary, description canary, resource ID, cookie value, or controlled DB error detail canary.

### `FIX-S4R-04` — Real Account-Deletion Cascade Rollback Verification

- Executed actual `DELETE FROM app.users WHERE id = $1` inside `deleteUserAccountTransactionally` on a user owning `2` active + `2` archived resources and `app.user_preferences` (`Asia/Kolkata`).
- Confirmed inside the **same transaction** that `SELECT count(*)::int FROM app.resources WHERE user_id = $1` returned **`0`** (`cascadeObservedZeroInsideTx === true`), proving the FK `ON DELETE CASCADE` actually ran.
- Injected an error strictly **before `COMMIT`**, allowing `withTransaction` to roll back.
- Confirmed full restoration of user account, preferences (`Asia/Kolkata`), active session, and all `4` resources (exact IDs, active/archived counts).
- Ensured concurrent `create` vs `account delete` runs **strictly below quota** (`[201, 401]`, `0` surviving rows).
- Executed real `POST /api/account/delete` (`200`), confirmed old session fails (`401`) and `0` rows remain, then re-registered the same email → confirmed **new `user_id`**, **empty library (`[]`)**, and User B untouched.

### `FIX-S4R-05` — Documentation, Traceability, Index Bounds & Migration Rollback

- Rebuilt [`05-requirements-traceability.md`](05-requirements-traceability.md) mapping **all 20 functional requirements (`S4-01`–`S4-20`: `20/20` PASS)** and **all 68 acceptance criteria (`CRIT-01`–`CRIT-68`: `67` PASS, `1` `NOT VERIFIED` [`CRIT-68`])** individually with separate totals.
- Updated directly relevant sections of all 14 existing repository docs (`README.md`, `development-roadmap.md`, `product-requirements.md`, `domain-model.md`, `database-architecture.md`, `system-architecture.md`, `threat-model.md`, `privacy-and-data-handling.md`, `free-tier-deployment-strategy.md`, `environment-configuration.md`, `database-migrations.md`, `local-development.md`, `testing-strategy.md`, `ADR-0015`).
- Corrected `app.users.id` explanation (`128 characters` vs bytes; up to `512 B` for 4-byte UTF-8) while preserving applied migration `0004_core_resources.sql` unmodified; verified live with both 128-byte ASCII and 512-byte 4-byte UTF-8 `user_id` values alongside an incompressible 2048-byte URL.
- Verified migration `0004` rollback + reapplication strictly on disposable `saved_resources_test` (`--target=test`):
  - `POST_DOWN_TEST`: `stage: "stage-03"`, `resourcesTable: null`, `stage03Tables: 6`.
  - `POST_REAPPLY_TEST`: `stage: "stage-04"`, `rls: true`, `force_rls: true`, `policies: 4`, `3` indexes, `20` constraints, `grantsCount: 4`.
  - `saved_resources_dev` verified untouched: `stageVersion: "stage-04"`, `rls: true`, `force_rls: true`, `devUsers: 0`, `devResources: 0`.

---

## 2. Final Reverification Summary

- `npm ci`: exit `0` (`0` vulnerabilities)
- `npm run check`: exit `0` (`13/13` unit files, `111/111` tests, 5/5 builds, `0` lint warnings)
- `npm run test:coverage`: `48.31%` Stmts / `49.53%` Branch (`resource-url.ts`: `91.66%` / `91.46%` / `100%` / `93.16%`)
- `npm audit`: exit `0` (`found 0 vulnerabilities`)
- `resources.integration.test.ts` (2 consecutive runs): `7/7` (`25.89s`) and `7/7` (`26.44s`)
- `npm run test:integration` (full 6-file PG `18.6` suite): `6/6` files, **`40/40` tests passed** (`97.30s`)
- `npm run test:e2e` (Chromium `1260` matching `@playwright/test@1.66.1`): **`1/1` passed** (`26.1s` test / `36.1s` total)
- `npm run dev:worker`: exit `0` (`worker.smoke_complete`, `processedJobs: 0`)
- Web bundle boundary check: `WEB_BUNDLE_SECRET_HITS=0`
- Remote GitHub Actions CI (`CRIT-68`): **`NOT VERIFIED`** (pending authorised commit & push)
