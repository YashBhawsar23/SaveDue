# Stage 13 — Known Issues, Limitations, and Handover

## 1. Known Limitations & Deferred Items

- **Remote CI pending:** Stage 13 has **not** been committed or pushed; GitHub Actions workflows will run only after independent approval and push to `origin/feature-testing`.
- **Vite chunk-size warning (pre-existing since Stage 12):** `apps/web/dist/assets/index-*.js` is `542.54 kB` raw (`147.12 kB` gzip; `+0.76 kB` raw / `+0.26 kB` gzip vs Stage 13-R, `+34.36 kB` raw / `+6.65 kB` gzip vs Stage 12), triggering Vite's informational `> 500 kB` chunk warning. Route-level code splitting is deferred to Stage 18.
- **No `GET /api/dashboard` dedicated unit-test file for `dashboard-routes.ts` / `dashboard-api.ts`:** Route auth, rate limiting, headers, OpenAPI path, isolation, leaks, and query bounds are covered by `apps/api/src/api.test.ts`, `apps/api/src/dashboard.integration.test.ts`, and `tests/e2e/stage13.spec.ts` rather than isolated route mocks.
- **Out-of-scope features unchanged:** Import/export (Stage 14), browser extension (Stage 15), semantic search (Stage 16), live Brevo sending, hosted cron triggers, push/SMS, recurring reminders, and billing remain excluded.

## 2. Preserved Uncommitted Private-Beta Work

All pre-existing uncommitted private-beta deployment files and mixed-scope hunks remain intact:

- `render.yaml`, `docs/deployment/`, `.env.example`, `package.json`
- `apps/api/src/{app,config,email,index}.ts`
- `apps/api/src/{beta-access.integration.test,private-beta.test,static-web}.ts`
- `apps/web/vite.config.ts` (`envDir` / `sourcemap` hunk preserved alongside `dashboard` proxy token)
- `scripts/review-archive.mjs` (`private-beta` branch preserved alongside `--stage 13`)
- `scripts/{db-migrate-prod,measure-prod-memory}.mjs`

`apps/api/src/app.ts` was **not** modified in Stage 13.

## 3. Preserved Review Archives & Database State

- Migrations `0001`–`0014` are untouched byte-for-byte (`stage_version` remains `stage-12`).
- Isolated local PostgreSQL (`127.0.0.1:55432`) is stopped after verification.
- Historical review archives on `F:\` (including Stage 12, 12-R, and 12-R2 archives) are preserved intact.
- Stage 13 review archive preserved: `F:\saved-resources-stage-13-review.zip` (SHA-256 `e6894f30445ab6f5e32f2f0f002e7eaee79db5ebb9aa3a1f78342a78460c80b8`).
- Stage 13-R review archive preserved: `F:\saved-resources-stage-13-r-review.zip` (SHA-256 `2184a76d3d0cbf24a627105a5ca60f0e960a9b5bb083672339d5481ca356615a`).
- Stage 13-R2 review archive: `F:\saved-resources-stage-13-r2-review.zip` (built via `node scripts/review-archive.mjs build F:\saved-resources-stage-13-r2-review.zip --stage 13-r2` and verified via `verify`).

## 4. Handover Status

**READY FOR FINAL STAGE 13-R2 APPROVAL** — see [14-final-validation-and-cache-corrections.md](14-final-validation-and-cache-corrections.md) and [13-independent-review-remediation.md](13-independent-review-remediation.md). Stopped at the final approval gate; no commit, push, merge, deployment, Stage 13.1, or Stage 14 work has been performed.
