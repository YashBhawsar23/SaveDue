# Stage 13 — Preflight Assessment

## 1. Repository & Baseline Verification

- **Repository:** `F:\saved-resources` (`https://github.com/YashBhawsar23/SaveDue.git`)
- **Development branch:** `feature-testing`
- **Approved `origin/main` baseline:** `0f17b8b20c815f9da4378c15b3a3a8167f0639a0` (PR #12, Stage 12 merge; feature commit `ef9bee2086eb6190d5cf1251f30384811357fdec`)
- **Sync performed:** Fetched `origin` and fast-forwarded `feature-testing` cleanly from `ef9bee2` to `0f17b8b` without touching uncommitted private-beta files.
- **Database migrations baseline:** `0001` through `0014` applied on both `saved_resources_dev` and `saved_resources_test` (`pending: []`).
- **Node/runtime baseline:** Existing workspace stack preserved (Node.js 26.15.1, PostgreSQL 18.6, React 19, Vite 8.4.5, Fastify, Zod, Vitest 5.1.2, Playwright, axe-core).

## 2. Preserved Uncommitted Private-Beta Work

The following pre-existing uncommitted files and mixed-scope hunks were identified and preserved intact:

- `render.yaml`, `docs/deployment/`, `.env.example`, `package.json`
- `apps/api/src/{app,config,email,index}.ts`
- `apps/api/src/{beta-access.integration.test,private-beta.test,static-web}.ts`
- `apps/web/vite.config.ts` (`envDir` / `sourcemap` build hunk preserved; only dev proxy regex extended with `dashboard`)
- `scripts/review-archive.mjs` (`private-beta` branch preserved; `--stage 13` added)
- `scripts/{db-migrate-prod,measure-prod-memory}.mjs`

To avoid touching `apps/api/src/app.ts`, `registerDashboardRoutes` is registered directly inside `apps/api/src/resources-routes.ts`.

## 3. Existing Contracts Reused

- Stage 04 `resourcesApi.create` and `409 RESOURCE_DUPLICATE` with `existingResourceId`
- Stage 04/05/11 `resourcesApi.update` with optimistic concurrency (`expectedVersion`)
- Stage 07 `/app?isFavourite=true` URL search state and `__srScope` history scoping
- Stage 09/10 `extraction_status`, `enrichment_status`, and `serverAiAvailable` pattern (`options.serverAiAvailable ?? process.env.AI_ENRICHMENT_ENABLED === "true"`)
- Stage 11 overdue/upcoming boundary (`due_at <= server_time` overdue, `due_at > server_time` upcoming) and `remindersApi.complete`
- Stage 12 `notificationsApi.markRead` and `queryKeys.notificationUnreadCount(userId)`

## 4. Zero-Cost & Dependency Feasibility (`NFR-COST-001`)

- **Recurring cost:** ₹0 / \$0/month (reuses existing Fastify API, PostgreSQL 18, and React SPA).
- **New runtime dependencies:** None.
- **New database migrations:** None (`0001`–`0014` preserved byte-for-byte; `stage_version` stays `stage-12`).
