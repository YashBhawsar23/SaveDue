# Stage 01 — Implementation Plan

- **Repository:** `F:\saved-resources`
- **Branch:** `main` (new repository, uncommitted until authorised)
- **Scope:** Stage 01 only — Product Planning, Architecture, and Engineering Foundation

## Planned Deliverables

1. **Workspace & Engineering Tooling:**
   - Root `package.json` (`npm workspaces`: `packages/*`, `apps/*`), `.nvmrc`, `.editorconfig`, `.gitignore`, `.prettierrc.json`, `.prettierignore`, `tsconfig.base.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `.env.example`.
   - Cross-platform local dev runner (`scripts/dev.mjs`).
2. **Minimal Workspace Foundations:**
   - `packages/shared`: Temporary working-title constants, `healthResponseSchema`, common env enum schemas, and `formatZodIssues` (sanitised error formatter).
   - `apps/api`: Fastify v5 + Zod v4 (`buildApp()` separated from `start()`), `GET /health`, request IDs, structured logging, sanitised 404/500 handlers, graceful shutdown.
   - `apps/worker`: Standalone Node.js + Zod v4 lifecycle runner in bounded `smoke` mode (no queue, no fake jobs, no busy loops), structured JSON logging, signal abort handling.
   - `apps/web`: React 19 + TypeScript + Vite 8 + Tailwind CSS v4 minimal accessible foundation shell with working-title notice and semantic landmarks.
3. **Testing & CI:**
   - Vitest 5 multi-project configuration (`shared`, `api`, `worker`, `web` with `jsdom@26` + React Testing Library + `@testing-library/jest-dom@8`).
   - `@vitest/coverage-v8` coverage reporting.
   - Baseline GitHub Actions CI (`.github/workflows/ci.yml`) with least-privilege permissions (`contents: read`) and no deployment step.
4. **Documentation:**
   - Root: `README.md`, `CONTRIBUTING.md`, `SECURITY.md`.
   - Product: `docs/product/product-requirements.md`, `docs/product/development-roadmap.md`.
   - Architecture: `docs/architecture/system-architecture.md`, `docs/architecture/domain-model.md`, `docs/architecture/quality-attributes.md`.
   - ADRs: `docs/decisions/0001` through `0012`.
   - Security: `docs/security/threat-model.md`, `docs/security/privacy-and-data-handling.md`.
   - Testing & Ops: `docs/testing/testing-strategy.md`, `docs/operations/local-development.md`, `docs/operations/environment-configuration.md`.
   - Stage 01 records: `01-preflight-assessment.md` through `06-known-issues-and-decisions.md`.
5. **Verification & Self-Review:**
   - Reproducible install (`npm install` -> lockfile, then verify `npm ci`).
   - Execute `format:check`, `lint`, `typecheck`, `test`, `test:coverage`, `build`, `check`, and `npm audit`.
   - Smoke-verify live API startup + `/health` HTTP response + shutdown, worker smoke run, invalid env rejection, and built artifacts.
   - Review Git status/diff and document all findings honestly.

## Explicit Non-Goals (Out of Scope for Stage 01)

Authentication, database schemas/migrations, resource CRUD, categories/tags/notes, resource dashboards, webpage fetching/parsing, AI integration, durable job queues, reminders, notifications, search, browser extension, import/export, billing, final branding, and production deployment.
