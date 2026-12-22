# ADR-0012: Deployment and Configuration Strategy

- **Status:** Accepted baseline (zero-cost constraint established; specific hosting providers preliminary / deferred to Stage 19)
- **Date:** 2026-12-21

## Context

The project must establish reproducible local development, environment validation, and baseline CI while enforcing a **mandatory project-wide zero-cost infrastructure constraint of ₹0 (\$0) per month** (`NFR-COST-001`).

## Requirements

- Validated, fail-fast environment configuration with safe local defaults.
- No secrets committed, logged, or bundled into frontend builds.
- Automated baseline CI verifying formatting, linting, typechecking, tests, and builds.
- **Zero recurring expenditure (₹0 / \$0 per month):** free, open-source software and genuinely free-tier services only; no automatic overages, paid fallback providers, or expiring free primary databases.
- Resource-conscious runtime target (~512 MB RAM backend, bounded pools, no durable dependency on ephemeral local filesystems).
- Future background processing must support bounded batch execution via an approved free scheduler rather than requiring a paid always-on worker.

## Alternatives Considered

1. **Commit early to a specific PaaS/cloud or paid SaaS:** Creates vendor lock-in and risks unapproved recurring expenditure.
2. **Environment-agnostic 12-factor style configuration + GitHub Actions CI + zero-cost free-tier strategy:** Keeps the codebase portable across genuinely free hosting providers without premature billing commitments.

## Decision

Use **12-factor environment variable configuration** validated with Zod at each process entrypoint (`apps/api`, `apps/worker`) and Vite's `VITE_*` allowlist in `apps/web`. Configure a least-privilege **GitHub Actions CI workflow** (`.github/workflows/ci.yml`) with **no deployment step**. Enforce the **₹0 (\$0) per month** constraint across all stages per [`docs/architecture/free-tier-deployment-strategy.md`](../architecture/free-tier-deployment-strategy.md).

Preliminary unverified candidates documented for later evaluation: **Render Free** (API), **Cloudflare Pages** (optional static web), **Neon Free** or another durable free-tier PostgreSQL (**excluding** Render's expiring free PostgreSQL as primary database), **Better Auth** (self-hosted), **Cloudflare Workers Cron Triggers** (Stage 08 bounded batch scheduling), **Cloudflare Workers AI** (Stage 10), **Resend** (Stage 12), and **GitHub Actions** (CI). No production provider accounts are configured or deployed yet.

## Rationale

Keeps the project portable, genuinely free to operate, and free of premature infrastructure or billing commitments while preserving full security and data-isolation standards.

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
