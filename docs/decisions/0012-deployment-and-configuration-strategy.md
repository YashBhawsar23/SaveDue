# ADR-0012: Deployment and Configuration Strategy

- **Status:** Deferred (hosting provider undecided; local/CI baseline accepted)
- **Date:** 2026-12-21

## Context

Stage 01 must establish reproducible local development, environment validation, and baseline CI without locking into a paid hosting provider, cloud vendor, or external service account.

## Requirements

- Validated, fail-fast environment configuration with safe local defaults.
- No secrets committed, logged, or bundled into frontend builds.
- Automated baseline CI verifying formatting, linting, typechecking, tests, and builds.
- Zero paid commitments or premature deployment automation in Stage 01.

## Alternatives Considered

1. **Commit early to a specific PaaS/cloud:** Violates Stage 01 constraints and creates premature vendor lock-in.
2. **Environment-agnostic 12-factor style configuration + GitHub Actions CI:** Keeps the codebase portable to any container/static host chosen in Stage 19.

## Decision

Use **12-factor environment variable configuration** validated with Zod at each process entrypoint (`apps/api`, `apps/worker`) and Vite's `VITE_*` allowlist in `apps/web`, with safe local defaults for Stage 01. Configure a least-privilege **GitHub Actions CI workflow** (`.github/workflows/ci.yml`) with **no deployment step**. Defer hosting, managed PostgreSQL, secret manager, and observability vendor choices to **Stage 19**.

## Rationale

Keeps the project portable and avoids premature infrastructure or billing commitments.

## Advantages

- Clean local setup with zero external accounts.
- Safe separation of public (`VITE_*`) vs. private variables.
- Reproducible CI verification from day one.

## Trade-offs

- Production Dockerfiles, infrastructure-as-code, backup automation, and TLS termination are deferred until Stage 19.

## Consequences

Hosting, domain, TLS, backup/restore, and secret-rotation implementations will be designed and verified in Stage 19–20.

## Reconsideration Triggers

Transition into Stage 19 (Production Infrastructure, CI/CD and Observability).
