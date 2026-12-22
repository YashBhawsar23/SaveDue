# SaveDue

> **Project status** · Stage 05 approved and merged into `main` at `50108da` (PR #5). Stage 06 (Core Application UI and Design System) implemented pending independent review.
> **Zero-cost constraint:** Recurring infrastructure and third-party services must remain **₹0 (\$0) per month** (`NFR-COST-001`; see [Free-Tier Deployment Strategy](docs/architecture/free-tier-deployment-strategy.md)).
> **Internal workspace identifier:** `saved-resources` (**SaveDue** product name).

AI-powered, multi-user actionable link and resource management web application. Stages 01–05 (foundation, PostgreSQL infrastructure, authentication & user isolation, resource CRUD, categories/tags/notes/bulk organisation) are approved and merged into `main` (`50108da`). Stage 06 delivers the responsive, accessible SaveDue web application UI connected to those APIs (see [Design System](docs/design/design-system.md) and [Stage 06 reports](docs/stages/stage-06/)). Search, background jobs, webpage extraction, AI enrichment, and reminders are deferred.

## Workspace Layout

```text
apps/
  web/       # React 19 + TypeScript + Vite + Tailwind CSS v4 auth & foundation UI
  api/       # Fastify 5 + TypeScript + Zod REST API (/health, /ready, auth, /api/resources)
  worker/    # Standalone Node.js + TypeScript worker lifecycle (smoke mode only)
packages/
  shared/    # Shared schemas, URL validation, auth/resource contracts, safe logging/env
  database/  # pg pool, transactions, RLS helpers, readiness, migrations (0001..0005)
scripts/
  dev.mjs    # Cross-platform local dev runner
  pg-local.mjs / db-bootstrap-roles.mjs / db-migrate.mjs
docs/
  product/       # PRD and 20-stage roadmap
  architecture/  # System, auth, database, free-tier, domain model, quality attributes
  decisions/     # Numbered Architecture Decision Records (ADR-0001..0015)
  security/      # Threat model and privacy/data-handling guidelines
  testing/       # Testing strategy
  operations/    # Local dev, DB setup/migrations, environment configuration
  stages/        # Stage 01..05 implementation, verification, remediation, traceability
.github/
  workflows/ci.yml
```

## Quick Start

Prerequisites: **Node.js `>=26.15.1 <27`** (`.nvmrc` pinned to `26.15.1` Lithium LTS) and **npm `>=10.9.0`**. No Docker, database, or external API keys are required for Stage 01.

```sh
npm ci
npm run check               # format:check, lint, typecheck, unit tests, build
npm run db:local:start      # Isolated PostgreSQL 18.6 on 127.0.0.1:55432
npm run db:bootstrap-roles  # Create dev/test DBs + least-privilege roles
npm run db:migrate          # Apply versioned SQL migrations
npm run db:status           # Inspect applied/pending migrations
npm run test:integration    # Real PostgreSQL integration tests
```

See [Database Setup Guide](docs/operations/database-setup.md) and [Database Migrations Guide](docs/operations/database-migrations.md) for full instructions.

Run services locally:

```sh
npm run dev         # Starts web (:5173), api (:3001), and runs worker smoke check
npm run dev:web     # Frontend only (http://127.0.0.1:5173)
npm run dev:api     # Backend API only (http://127.0.0.1:3001/health)
npm run dev:worker  # Standalone worker smoke lifecycle
```

## Documentation Index

- **Product:** [Product Requirements Document](docs/product/product-requirements.md) · [Development Roadmap](docs/product/development-roadmap.md)
- **Architecture:** [System Architecture](docs/architecture/system-architecture.md) · [Authentication Architecture](docs/architecture/authentication.md) · [Database Architecture](docs/architecture/database-architecture.md) · [Free-Tier Deployment Strategy](docs/architecture/free-tier-deployment-strategy.md) · [Domain Model](docs/architecture/domain-model.md) · [Quality Attributes](docs/architecture/quality-attributes.md) · [ADRs](docs/decisions/)
- **Security & Privacy:** [Threat Model](docs/security/threat-model.md) · [Privacy & Data Handling](docs/security/privacy-and-data-handling.md) · [Security Policy](SECURITY.md)
- **Engineering:** [Testing Strategy](docs/testing/testing-strategy.md) · [Local Development](docs/operations/local-development.md) · [Environment Configuration](docs/operations/environment-configuration.md) · [Contributing](CONTRIBUTING.md)
- **Stage Records:** [Stage 01](docs/stages/stage-01/) · [Stage 02](docs/stages/stage-02/) · [Stage 03](docs/stages/stage-03/) · [Stage 04](docs/stages/stage-04/) · [Stage 05](docs/stages/stage-05/) · [Stage 06](docs/stages/stage-06/)
