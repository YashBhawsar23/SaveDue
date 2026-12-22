# Stage 06-R3 — Final Security Handover and Verification

## 1. Executive Summary

Stage 06-R3 resolves both findings raised during independent review of Stage 06-R2:

- **`FIX-S6R3-01` (Critical — Archive credential leak):** The prior archive `F:\saved-resources-stage-06-r2-review.zip` inadvertently included the real local `.env.admin` file. All 5 affected project-local PostgreSQL credentials on the isolated `127.0.0.1:55432` cluster have been rotated and synchronised across local ignored configuration files, a permanent fail-closed allowlist-driven archive builder/verifier (`scripts/review-archive.mjs`) and synthetic regression tests (`scripts/review-archive.test.ts`) were added, and a clean replacement archive (`F:\saved-resources-stage-06-r3-clean-review.zip`) was built and independently verified.
- **`FIX-S6R3-02` (Medium — Delayed mutation coverage after account switch):** Added two deterministic regression tests (`apps/web/src/stage06r3.test.tsx`) proving that both a late `201` success response and a late `401` response from User A's pending resource mutation are completely ignored after User B is authenticated and rendered in the same mounted application. **Zero production code changes were required.**

No commit, push, merge, deployment, migration edit, dependency addition, or Stage 07 work was performed.

## 2. Root Cause of Archive Exclusion Failure

The ad-hoc Python packaging snippet used at the end of Stage 06-R2 relied on recursive directory walking with a hardcoded exclusion list `{".env", ".env.migrate", ".env.test", ".env.local"}` and a matching hardcoded post-zip check `.endswith((".env", ".env.migrate", ".env.test", ...))`.

`.env.admin` was omitted from **both** lists. Consequently, the recursive walk packaged `.env.admin` and the post-zip check reported zero forbidden entries despite the file being present in the central directory.

## 3. Scope of Exposure

- **Git tracked files, staged files, and accessible Git history:** **Zero** real `.env*`, `pgdata`, `outbox`, `.pem`, `.key`, or `.dump` files. Only the four approved templates (`.env.example`, `.env.admin.example`, `.env.migrate.example`, `.env.test.example`) and `scripts/inspect-outbox.mjs` appear in Git.
- **All 16 historical review ZIP archives in `F:\`:**
  - `saved-resources-stage-01-review.zip` through `saved-resources-stage-06-r-review.zip` (15 archives): **0** `.env*` leaks.
  - **`saved-resources-stage-06-r2-review.zip`** (SHA-256 `ca965fcc5cada54455085f2fa408922dda30298cb3fbbe16b3d17ce87915b798`): **EXPOSED `.env.admin`**.
- **Affected credential fields (names only; zero values disclosed):** `ADMIN_DATABASE_URL`, `MIGRATOR_DB_PASSWORD`, `APP_DB_PASSWORD`, `TEST_MIGRATOR_DB_PASSWORD`, `TEST_APP_DB_PASSWORD`.
- **Not exposed:** `.env`, `.env.migrate`, `.env.test`, `BETTER_AUTH_SECRET`, and `.local/pg-admin-password` were not present in any archive or in Git history.
- **System PostgreSQL (`5432`) & external services:** Untouched; no remote database compromise is indicated.

## 4. Credential Rotation Outcome

All five affected project-local PostgreSQL roles on the isolated loopback cluster `127.0.0.1:55432` were rotated using fresh, distinct 24-byte `base64url` (`crypto.randomBytes(24).toString("base64url")`) passwords executed directly over a verified `pg.Client` connection (never passed on the command line or logged):

- `postgres` (project-local cluster superuser only)
- `saved_resources_migrator`
- `saved_resources_app`
- `saved_resources_test_migrator`
- `saved_resources_test_app`

Synchronised atomically via temp-file rename (`mode 0o600`) across ignored local files: `.env.admin`, `.env`, `.env.migrate`, `.env.test`, and `.local/pg-admin-password`. `BETTER_AUTH_SECRET` was not exposed and was preserved unchanged.

## 5. Data Preservation & Database Identity Verification

Before executing any `ALTER ROLE` statement:

- `verifyClusterOwnership(".local/pgdata", { expectedPort: 55432 })` passed (`PG_VERSION`, `PROJECT_PG_CONF_MARKER`, `listen_addresses = '127.0.0.1'`, `port = 55432`).
- `verifyAdminClusterIdentity(...)` passed (`database: "postgres"`, `role: "postgres"`, `port: 55432`, canonical `data_directory` matched `.local/pgdata`).

Post-rotation verification (booleans/codes only; zero secret values printed):

- **All 5 old credentials rejected** with PostgreSQL error code **`28P01`** (`invalid_password`).
- **All 5 new credentials accepted** against their designated databases (`postgres`, `saved_resources_dev`, `saved_resources_test`).
- **Cross-database isolation intact:** dev runtime role rejected from `saved_resources_test` (`42501`); test runtime role rejected from `saved_resources_dev`; full integration suite verified RLS and role restrictions (`8/8 files, 54/54 tests`).
- **Restricted role attributes preserved:** `rolsuper=false`, `rolcreatedb=false`, `rolcreaterole=false`, `rolbypassrls=false`, `rolinherit=false` for all four application/migration roles.
- **Data & RLS snapshots identical** pre- vs post-rotation across all 13 `app.*` tables in both `saved_resources_dev` and `saved_resources_test` (`foundation_metadata: 1`, `pgmigrations: 5`; `0001`–`0005` applied, `pending: []`).
- **System PostgreSQL (`5432`):** Untouched.

## 6. Permanent Archive Exclusion Corrections

Added zero-dependency reusable tooling at **`scripts/review-archive.mjs`**:

- **Explicit allowlist collection (`collectReviewedProjectFiles`):** Uses `git ls-files -z` and `git ls-files --others --exclude-standard -z` instead of recursive directory walking, including legitimate uncommitted Stage 06 source/test/doc files while never walking ignored files.
- **Fail-closed path normalisation & validation (`normalizeArchivePath`, `validateArchiveEntryPath`, `validateArchiveEntries`):**
  - Normalises POSIX/Windows separators and rejects absolute paths, drive letters, UNC paths, trailing slashes, empty segments, `.`, `..`, null bytes/control characters (via `charCodeAt`), and case-insensitive duplicates.
  - Strictly default-denies every `.env` or `.env.*` file at any directory depth and any casing unless it is one of the 4 approved templates: `.env.example`, `.env.admin.example`, `.env.migrate.example`, `.env.test.example`.
  - Blocks forbidden directories (`.git`, `node_modules`, `.local`, `pgdata`, `dist`, `coverage`, `test-results`, `playwright-report`, `.playwright-mcp`, `.tmp`, `outbox`, `logs`, `__pycache__`), credential filenames (`pg-admin-password`, `.pgpass`, `.npmrc`, SSH keys, `credentials.json`, `secrets.json`), and sensitive extensions (`.pem`, `.key`, `.p12`, `.pfx`, `.dump`, `.pgdump`, `.log`, `.zip`, `.sqlite`, etc.).
  - Preserves legitimate hidden project config files (`.gitignore`, `.gitattributes`, `.nvmrc`, `.prettierrc.json`, `.prettierignore`, `.github/workflows/ci.yml`) and sanitised screenshots.
- **Independent post-build ZIP verification (`verifyZipArchiveFile`):** Reopens the finished ZIP central directory directly (never trusting the builder's input list), verifies CRC (`testzip()`), validates every actual entry, checks required review files, scans text contents for private-key markers and literal values loaded in memory from local ignored `.env*` files + `.local/pg-admin-password` (never printing values), and discards the output file on any failure.

## 7. Archive Guard Regression Tests

Added **`scripts/review-archive.test.ts`** (5 tests, synthetic fixtures only):

- Rejects root, nested, mixed-case, Windows/POSIX variants, and non-allowlisted `.env*` files (incl. `.env.admin`, `.ENV.ADMIN`, `apps/api/.env.admin`, `.env.admin.example.bak`).
- Rejects nested sensitive dirs, private keys, credentials, dumps, logs, and archives.
- Rejects traversal, absolute paths, drive letters, control characters, empty strings, and case-insensitive duplicates.
- Accepts all 4 approved environment templates and legitimate hidden config files/screenshots.
- Independently detects `.env.admin` and synthetic secret literals inside finished ZIP archives and approves clean archives.

## 8. Delayed Mutation Regression Tests (`FIX-S6R3-02`)

Added **`apps/web/src/stage06r3.test.tsx`** (2 deterministic tests using deferred promises and microtask flushes — zero arbitrary sleeps):

- **Scenario A (Late `201` success):** User A initiates `POST /api/resources` → signs out → User B signs in and renders `"Bob Private Item"` on `/app` → User A's stale `POST` resolves `201` with `"Alice Late Secret"`. Verified: User B stays signed in on `/app`, Bob's item stays intact, Alice's data/URL never appear in UI or cache, no stale save banner appears, no extra `/api/resources` invalidation fires, zero console errors or unhandled rejections.
- **Scenario B (Late HTTP `401`):** Same lifecycle, resolving User A's stale `POST` with `401`. Verified: User B stays signed in on `/app`, cache intact, no redirect to `/sign-in`, no stale expiry error shown, zero console errors or unhandled rejections.

Both tests passed immediately with **zero production code changes**.

## 9. Final Verification Results

| Gate                             | Command                                                                                          | Result                                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Clean install                    | `npm ci`                                                                                         | PASS (`391` packages, `0` vulnerabilities; pre-existing `esbuild@0.28.2` `allowScripts` info notice) |
| Formatting                       | `npm run format:check`                                                                           | PASS                                                                                                 |
| Lint                             | `npm run lint`                                                                                   | PASS (**0 errors, 0 warnings**)                                                                      |
| Typecheck                        | `npm run typecheck`                                                                              | PASS (`5/5` workspaces)                                                                              |
| Unit & component tests           | `npm run test`                                                                                   | PASS (**20/20 files, 175/175 tests**)                                                                |
| Coverage                         | `npm run test:coverage`                                                                          | PASS (`20/20` files, `175/175` tests)                                                                |
| Production build                 | `npm run build`                                                                                  | PASS (`5/5` workspaces; JS `461.26 kB` / `123.80 kB` gzip; CSS `28.26 kB` / `6.22 kB` gzip)          |
| Dependency audit                 | `npm audit`                                                                                      | PASS (**0 vulnerabilities**)                                                                         |
| Worker smoke lifecycle           | `npm run dev:worker`                                                                             | PASS (`worker.stopped`, `status: "completed"`)                                                       |
| DB migration status (dev & test) | `npm run db:status`, `npm run db:status:test`                                                    | PASS (`0001`–`0005` applied, `pending: []`)                                                          |
| PostgreSQL integration suite     | `npm run test:integration`                                                                       | PASS (**8/8 files, 54/54 tests**)                                                                    |
| Playwright E2E suite             | `npm run test:e2e`                                                                               | PASS (**3/3**: `auth.spec.ts` `20.9s`, `stage06.spec.ts` `26.5s` + `7.5s`)                           |
| Diff hygiene & migrations        | `git diff --check`, `git diff --cached --check`, `git diff --stat packages/database/migrations/` | PASS (`0`, `0`, empty)                                                                               |
| Replacement archive verification | `node scripts/review-archive.mjs verify`                                                         | Recorded in Section 12 and handover output                                                           |

## 10. Changed Files & Justification

- **Added:**
  - `scripts/review-archive.mjs` — permanent fail-closed allowlist archive builder & independent verifier (`FIX-S6R3-01`).
  - `scripts/review-archive.test.ts` — 5 synthetic regression tests for archive exclusion rules (`FIX-S6R3-01`).
  - `apps/web/src/stage06r3.test.tsx` — 2 deterministic delayed-mutation regression tests (`FIX-S6R3-02`).
  - `docs/stages/stage-06/12-final-security-handover-and-verification.md` — this report.
- **Updated:**
  - `docs/stages/stage-06/07-verification-report.md`
  - `docs/stages/stage-06/08-requirements-traceability.md` (all 65 individual rows `S6-01`–`S6-65` preserved; `S6-63` & `S6-64` updated; `S6-65` remains `NOT VERIFIED`)
  - `docs/stages/stage-06/09-known-issues-and-handover.md`
- **Production application code & migrations:** Unchanged during Stage 06-R3.

## 11. Remaining Limitations

- **`S6-65` (`NOT VERIFIED`):** Remote GitHub Actions Linux CI (push, PR, post-merge) remains pending project-owner authorisation.
- Existing `S6-KI-02`–`S6-KI-06` remain documented unchanged (`S3-39` owner-accepted; `esbuild@0.28.2` npm 11 `allowScripts` info notice).

## 12. Replacement Archive Integrity Details

Built and independently verified via `scripts/review-archive.mjs` at `F:\saved-resources-stage-06-r3-clean-review.zip`. Exact entry count, byte size, and SHA-256 checksum are verified directly after build and reported in the final Stage 06-R3 handover response.

## 13. Required Project-Owner Actions

1. **Securely delete or quarantine `F:\saved-resources-stage-06-r2-review.zip`** (contains the superseded `.env.admin` credentials; do not redistribute or share it).
2. Review `F:\saved-resources-stage-06-r3-clean-review.zip` independently.
3. Upon approval, authorise committing and pushing Stage 06 to `origin/feature-testing` so remote GitHub Actions CI (`S6-65`) can execute.

## 14. Final Readiness Recommendation

Ready for independent Stage 06-R3 review (and Stage 06 approval gate upon verification of `F:\saved-resources-stage-06-r3-clean-review.zip` and owner cleanup of the superseded `stage-06-r2-review.zip` archive).
