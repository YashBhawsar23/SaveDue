# ADR-0002: Workspace and Repository Organisation

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

The product spans a frontend SPA, a backend REST API, a standalone background worker, and a planned future browser extension that share contract types and validation helpers.

## Requirements

- Clear separation between browser code, server code, and worker code.
- Reproducible lockfile-based installs with available local tooling (`npm` `10.9.2`).
- Prevent frontend bundles from importing server-only modules or secrets.

## Alternatives Considered

1. **Separate repositories (polyrepo):** Adds cross-repo versioning friction for tightly evolved API/UI contracts.
2. **Single flat `package.json`:** Mixes browser and server dependencies and blurs module boundaries.
3. **npm workspaces monorepo (`apps/*`, `packages/*`):** Native to npm with no extra package-manager installation required.

## Decision

Use **npm workspaces** with:

- `apps/web` (frontend SPA)
- `apps/api` (Fastify REST API)
- `apps/worker` (standalone background worker)
- `packages/shared` (minimal shared contracts, schemas, and pure validation helpers)

## Rationale

Matches the preinstalled toolchain (`npm 10.9.2`), keeps dependency graphs explicit, and prevents browser/server boundary leakage.

## Advantages

- Single lockfile (`package-lock.json`) and single CI install (`npm ci`).
- Explicit workspace package boundaries (`@saved-resources/*`).
- Easy future addition of `apps/extension` (Stage 15) without reorganising the repository.

## Trade-offs

- Requires building `packages/shared` before running compiled Node entry points.
- Slightly more initial TypeScript config than a flat single-package app.

## Consequences

All workspace packages must follow explicit exports and strict directional dependencies (`apps/*` may depend on `packages/shared`; `packages/shared` must never depend on `apps/*`).

## Reconsideration Triggers

Monorepo build times growing painfully large or requiring remote caching/task orchestration (e.g., Turborepo, pnpm) in later stages.
