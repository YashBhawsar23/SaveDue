# Stage 17.1 — Preflight and Baseline

## 1. Repository State at Start

- **Repository:** `F:\saved-resources`
- **Remote:** `https://github.com/YashBhawsar23/SaveDue.git`
- **Branch:** `feature-testing`
- **Approved Stage 17 feature commit:** `d780d816235cf6ff9fbe82523248884409db47f6` (`d780d81`)
- **Approved Stage 17 `origin/main` merge commit:** `66703bfde54e439bc5e0be7a6262c0dd07dd1f67` (`66703bf`, PR #16)
- **Fast-forward verification:** `git diff --name-only d780d81..origin/main` was empty; `git merge --ff-only origin/main` aligned `feature-testing` cleanly to `66703bf` without touching any uncommitted private-beta files.

## 2. Preserved Uncommitted Private-Beta Files

The following pre-existing private-beta preparation files were preserved intact:

- Modified: `.env.example`, `apps/api/src/app.ts`, `apps/api/src/config.ts`, `apps/api/src/email.ts`, `apps/api/src/index.ts`, `apps/web/vite.config.ts`, `package.json`, `scripts/review-archive.mjs`.
- Untracked: `apps/api/src/beta-access.integration.test.ts`, `apps/api/src/private-beta.test.ts`, `apps/api/src/static-web.ts`, `docs/deployment/`, `render.yaml`, `scripts/db-migrate-prod.mjs`, `scripts/measure-prod-memory.mjs`.

## 3. Existing Database & Migration Baseline

- Existing migrations on disk: `0001` through `0016` (all preserved byte-for-byte).
- Next additive migration number: `0017_owner_admin_readonly.sql`.
- Existing role separation: `migrator`, `app`, `worker` (dev & test).
- Extended for Stage 17.1 with dedicated read-only `saved_resources_owner` and `saved_resources_test_owner` roles.

## 4. Constraints Confirmed

- Mandatory recurring infrastructure budget: `NFR-COST-001` — ₹0 (\$0) / month.
- Target backend RAM: ≤ 512 MB (zero extra owner pool or connections when `OWNER_ADMIN_ENABLED=false`).
- Zero new runtime dependencies added.
- No fabricated owner email or auto-created owner account.
- Stop at independent-review gate (no commit, push, merge, deployment, or Stage 18).
