# Stage 18 — Preflight Assessment and Implementation Scope

## Baseline

- **Repository:** `F:\saved-resources` (`https://github.com/YashBhawsar23/SaveDue.git`)
- **Branch:** `feature-testing` fast-forwarded to approved `origin/main` baseline **`d0beea0`** (PR #17 merge of Stage 17.1 feature commit `f1b9fe2`).
- **Environment:** Windows (`win32`), Node.js `v26.15.1`, npm `11.21.3`, PostgreSQL `18.6` isolated cluster (`127.0.0.1:55432`), Playwright Chromium (`chromium-1217/1259/1260`; Firefox and WebKit binaries are not installed locally).
- **Preserved pre-existing working-tree files:**
  - Private-beta deployment preparation (uncommitted, untouched): `.env.example`, `apps/api/src/app.ts`, `apps/api/src/config.ts`, `apps/api/src/email.ts`, `apps/api/src/index.ts`, `apps/web/vite.config.ts`, `package.json`, `scripts/review-archive.mjs` (private-beta hunks preserved), plus untracked `apps/api/src/beta-access.integration.test.ts`, `apps/api/src/private-beta.test.ts`, `apps/api/src/static-web.ts`, `docs/deployment/`, `render.yaml`, `scripts/db-migrate-prod.mjs`, `scripts/measure-prod-memory.mjs`.
  - Pre-Stage-18 auth-page theme alignment (uncommitted, preserved): `apps/web/src/components/home/home.css`, `apps/web/src/components/Layout.tsx`, `apps/web/src/components/PasswordField.tsx`, `apps/web/src/pages/PublicPages.tsx`.

## Scope and non-negotiable constraints

- Maintained `NFR-COST-001` (₹0 / $0 monthly recurring cost) and zero new runtime dependencies.
- Preserved migrations `0001`–`0017` byte-for-byte; added strictly additive, reversible `0018_stage18_performance_indexes.sql`.
- Preserved all RLS policies, least-privilege roles, session-generation fencing, owner capability checks, SSRF protections, worker lease fencing, rate limits, and consent boundaries.
- Excluded deferred Stage 14 (import/export), Stage 15 (browser extension), Stage 16 `pgvector`/embeddings, Stage 19 production infrastructure, deployment, and git commit/push/merge.
- Distinguished local laboratory measurements from production field Core Web Vitals and hosted Linux 512 MB container RSS.
