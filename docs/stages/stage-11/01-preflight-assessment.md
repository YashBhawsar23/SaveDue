# Stage 11 — Preflight Assessment

- **Repository:** `F:\saved-resources`
- **Branch:** `feature-testing`
- **Starting approved baseline:** Fast-forwarded cleanly from Stage 10 commit `1e531c8` to approved `origin/main` merge commit **`720b6f58a8763819a529c57a323e83f6178115b6`** (PR #10).
- **Pre-existing uncommitted work preserved:** All private-beta deployment preparation changes (`.env.example`, `apps/api/src/{app,config,email,index}.ts`, `apps/api/src/{beta-access.integration.test,private-beta.test,static-web}.ts`, `apps/web/vite.config.ts` build hunk, `package.json`, `scripts/{review-archive,db-migrate-prod,measure-prod-memory}.mjs`, `render.yaml`, `docs/deployment/`) remain intact outside Stage 11 runtime scope.
- **Database baseline:** Migrations `0001`–`0012` present and untouched; readiness marker at `stage-10`.
- **Existing reusable infrastructure:**
  - `packages/shared/src/auth-validation.ts` (`isValidIanaTimezone`)
  - `packages/database/src/user-preferences.ts` (`app.user_preferences.timezone`)
  - `packages/database/src/organisation-repo.ts` (`lockOwner`)
  - `packages/database/src/transactions.ts` (`withUserTransaction`)
  - `packages/database/src/cursor.ts` (versioned keyset cursors)
  - `app.resource_enrichments` (`deadline_candidates` + `suggestion_reviews`)
  - `tests/support/verified-test-db.ts` (fail-closed test DB guard)
- **Prior reminder implementation check:** No `app.reminders` table, reminder routes, or reminder UI existed before Stage 11.
