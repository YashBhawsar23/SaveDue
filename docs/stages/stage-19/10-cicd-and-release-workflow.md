# Stage 19 — CI/CD and Controlled Release Workflow

## 1. Continuous Integration (`.github/workflows/ci.yml`)

Triggered on `push` / `pull_request` to `main` and `feature-testing`, plus `workflow_dispatch`, with least-privilege `permissions: { contents: read }`.

Verification stages:

1. `npm ci` (reproducible install on Node `.nvmrc` = `26.15.1`).
2. `npm run format:check`, `npm run lint`, `npm run typecheck`.
3. `npm test` (unit + launcher + POSIX process-tree tests).
4. Disposable PostgreSQL 18 role bootstrap (`npm run db:bootstrap-roles`) + dev & test migrations (`0001`–`0018`).
5. `npm run test:integration` (full PostgreSQL integration suite incl. `beta-access.integration.test.ts`).
6. `npm audit --audit-level=low` (added in Stage 19).
7. `npm run build` + automated production bundle leak scan (added in Stage 19: forbids Node builtins, `ZodError`, `jsxDEV`, `saved_resources_owner`, `DATABASE_OWNER_URL`, and confirms owner chunk is isolated from entry `index-*.js`).
8. `node scripts/verify-migration-history.mjs` (added in Stage 19: `0001`–`0018`, reversible `0018`+`0017`, `0016` safety refusal, row preservation).
9. Worker `--mode=smoke`, `--mode=inspect`, and `--mode=batch` against disposable dev DB.
10. Playwright Chromium E2E & `axe-core` WCAG 2.2 AA accessibility suite (`npx playwright test`).

## 2. Controlled Production Deployment Gate (`.github/workflows/deploy-approval.yml`)

- Trigger: **`workflow_dispatch` only** (zero automatic deployments).
- Least-privilege permissions: `contents: read`, `actions: read`.
- **GitHub Free private-repo limitation:** Required reviewers and wait timers on Environments are unavailable for private repositories on GitHub Free (no paid plan or visibility change required). The workflow delegates verification to [`scripts/verify-deploy-ci.mjs`](../../../scripts/verify-deploy-ci.mjs) (unit-tested in `scripts/verify-deploy-ci.test.ts`), strictly verifying:
  1. Trusted execution context (`workflow_dispatch` on `refs/heads/main`).
  2. `deploy_ref` resolves to a commit reachable from approved `origin/main` ancestry (`git merge-base --is-ancestor`).
  3. Paginated latest `.github/workflows/ci.yml` run on `main` for the exact commit SHA completed with `conclusion: "success"` and all jobs passed/skipped (handles reruns; ignores unrelated workflows and the deploy workflow's own active run).
  4. Clean `npm ci`, `format:check`, `lint`, `typecheck`, `npm audit --audit-level=low`, `npm run build`, production bundle leak scan, and `git diff --check`.
- Combined with `autoDeploy: false` in `render.yaml`, production code changes can only deploy when the owner explicitly selects the verified commit in the Render Dashboard.
