# Stage 17 — Dependency, Secrets and Configuration Audit

## 1. Dependency & Supply-Chain Security

- **`npm audit --audit-level=low`:** **0 vulnerabilities** (direct and transitive; note zero audit findings do not by themselves guarantee absence of unknown vulnerabilities).
- **`package-lock.json` (lockfile v3):** 479 packages; **zero** non-`registry.npmjs.org` URLs; **zero** `http://` resolved URLs.
- **Install scripts:** Only `esbuild@0.28.2` (pulled by `tsx`) and `fsevents@2.3.3` (optional macOS watcher).
- **Overrides:** `htmlparser2: ^12.0.0` resolves cleanly to `12.0.0` with integrity hash.
- **Production web bundle (`apps/web/dist/`):** `sourcemap: false`, `envDir: false` on build; **0** `.map` files, **0** `sourceMappingURL`, **0** `jsxDEV`/`jsx-dev-runtime`, **0** local filesystem paths, **0** leaked `zod` / `pg` / `node-pg-migrate` / `@saved-resources/database` / server-only modules.
- **CI hygiene (`.github/workflows/ci.yml`):** Least-privilege `permissions: contents: read`. Defense-in-depth note: `actions/checkout@v4` and `actions/setup-node@v4` are tag-pinned rather than SHA-pinned; no dedicated `npm audit` or secret-scan step yet in CI.

## 2. Secrets & Repository History Scan

- **Tracked `.env` files:** Strictly the 5 allowlisted templates (`.env.example`, `.env.admin.example`, `.env.migrate.example`, `.env.test.example`, `.env.worker.example`). Zero real `.env`, `.pem`, `.key`, `.p12`, or `.pfx` files tracked.
- **History & working-tree pattern scan** (private keys, `gsk_*`, `re_*`, `gh[pousr]_*`, `AKIA*`): **zero real credentials exposed**. Only synthetic test canary strings in `apps/worker/src/ai/ai.test.ts` and regex detectors in `packages/shared/src/enrichment.ts` / `scripts/review-archive.mjs`.
- **No secret values printed** in any logs, reports, or handover output.
- **Archive scanner hardening (`SEC-S17-019`):** Extended `CREDENTIAL_ENV_KEY_RE` in [`scripts/review-archive.mjs`](file:///F:/saved-resources/scripts/review-archive.mjs) with `BREVO_API_KEY`, `REMINDER_BREVO_API_KEY`, `AI_API_KEY`, `EMAIL_FROM_ADDRESS`, `REMINDER_EMAIL_FROM_ADDRESS`, and `BETA_ALLOWED_EMAILS`. Added `--stage 17`.

## 3. Configuration & Operational Boundaries

- **Fail-closed production config:** Enforces `sslmode=verify-full` + `TLSv1.2` + `rejectUnauthorized: true`, rejects `-pooler` for migrations (`scripts/db-migrate-prod.mjs`), enforces 32+ char `BETTER_AUTH_SECRET`, disables `API_DOCS_ENABLED` by default in prod, and blocks `test-deterministic` AI adapter in prod.
- **Private-beta separation:** Pre-existing uncommitted `render.yaml`, `docs/deployment/`, `static-web.ts`, `db-migrate-prod.mjs`, `measure-prod-memory.mjs`, and `beta-access.integration.test.ts` were inspected read-only and preserved untouched.
- **Minor hygiene note:** `AI_ENRICHMENT_ENABLED` and `REMINDER_EMAIL_TRANSPORT` are read from `process.env` in route modules rather than validated in `loadApiConfig()` (tracked as defense-in-depth).
