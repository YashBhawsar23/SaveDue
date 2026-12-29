# SaveDue

> **Project status** · **Stage 20 (Final Acceptance, Deployment and Launch Readiness)** completed locally on `feature-testing` pending independent review and owner approval. Stages 01–19.1 (foundation, PostgreSQL RLS, auth, resources, organisation, UI, search, background jobs, extraction, AI enrichment, reminders, notifications/emails, dashboard, interactive homepage, related-resource discovery, security audit, owner overview, performance/accessibility, production infrastructure, Quick Save, homepage refinement, and static-only PWA) are implemented. **Private beta remains allowlist-restricted (`BETA_ALLOWLIST_ENABLED=true`).**
> **Zero-cost constraint:** Recurring infrastructure and third-party services remain **₹0 (\$0) per month** (`NFR-COST-001`; see [Free-Tier Deployment Strategy](docs/architecture/free-tier-deployment-strategy.md)).
> **Internal workspace identifier:** `saved-resources` (**SaveDue** product name).

AI-assisted, multi-user actionable link and resource management web application deployed as a single-origin Fastify + React application on Render Free backed by Neon PostgreSQL 18, Cloudflare Workers Cron scheduler, Brevo transactional emails, and optional Groq AI enrichment. Stages 14 (import/export), 15 (browser extension), semantic/vector search, Web Share Target, push notifications, offline private-resource storage, and public legal pages (`/privacy`, `/terms`, `/contact`) remain explicitly deferred.

## Workspace Layout

```text
apps/
  web/       # React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + static-only PWA
  api/       # Fastify 5 + TypeScript + Zod REST API + single-origin static serving
  worker/    # Standalone Node.js + TypeScript durable job, extraction, AI & email worker
packages/
  shared/    # Shared schemas, URL/auth/org validation, safe logging & env helpers
  database/  # pg pool, transactions, FORCE RLS helpers, readiness, migrations (0001..0019)
infra/
  cloudflare-scheduler/  # Free-tier Cron trigger worker
scripts/
  dev.mjs, pg-local.mjs, db-bootstrap-roles.mjs, db-migrate.mjs, db-migrate-prod.mjs,
  db-prod-backup.mjs, db-backup-verify.mjs, verify-migration-history.mjs,
  verify-deploy-ci.mjs, generate-pwa-icons.mjs, review-archive.mjs
docs/
  product/       # PRD and 20-stage roadmap
  architecture/  # System, auth, database, free-tier, domain model, quality attributes
  decisions/     # ADRs (0001..0026)
  security/      # Threat model and privacy/data-handling guidelines
  stages/        # Stage 01..20 reports, audits, benchmarks, and evidence
```

## Quick Start

Prerequisites: **Node.js `>=26.15.1 <27`** (`.nvmrc` pinned to `26.15.1` Lithium LTS) and **npm `>=10.9.0`**.

```sh
npm ci
npm run format:check        # Prettier (on Windows CRLF checkout use --end-of-line auto)
npm run lint                # ESLint
npm run typecheck           # TypeScript across all 5 workspaces
npm test                    # Unit & component tests (no pre-built apps/web/dist required)
npm run db:local:start      # Isolated PostgreSQL 18.6 on 127.0.0.1:55432
npm run db:bootstrap-roles  # Create dev/test DBs + 4 least-privilege roles
npm run db:migrate:test     # Apply migrations 0001..0019
npm run test:integration    # Real PostgreSQL integration tests
npm run build               # Build shared, database, api, worker, web (incl. dist/sw.js)
npm run test:e2e            # Full Playwright E2E + axe suite
```

## Documentation Index

- **Product:** [Product Requirements Document](docs/product/product-requirements.md) · [Development Roadmap](docs/product/development-roadmap.md)
- **Architecture:** [System Architecture](docs/architecture/system-architecture.md) · [Authentication Architecture](docs/architecture/authentication.md) · [Database Architecture](docs/architecture/database-architecture.md) · [Free-Tier Deployment Strategy](docs/architecture/free-tier-deployment-strategy.md) · [ADRs](docs/decisions/)
- **Security & Privacy:** [Threat Model](docs/security/threat-model.md) · [Privacy & Data Handling](docs/security/privacy-and-data-handling.md) · [Security Policy](SECURITY.md)
- **Stage Records:** [Stage 19](docs/stages/stage-19/) · [Stage 19.1 PWA](docs/stages/stage-19-1-pwa/) · [Stage 20 Final Acceptance](docs/stages/stage-20/)
