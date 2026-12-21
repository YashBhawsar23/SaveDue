# ADR-0001: Modular Monolith Architecture

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

The application needs to support accounts, resources, organisation, search, asynchronous webpage extraction, AI enrichment, reminders, and notifications for a multi-user SaaS product. Early operational overhead directly slows correctness, security, and maintainability.

## Requirements

- Support strict multi-user isolation and clean domain boundaries.
- Decouple slow/untrusted external work (extraction, AI, email) from HTTP requests (`NFR-REL-001`).
- Keep operations simple for a small engineering team without premature distributed systems.

## Alternatives Considered

1. **Microservices:** Separate deployed services per domain (auth, resources, search, AI, reminders). Rejected due to high operational complexity, distributed transactions, network failure modes, and duplicated deployment pipelines.
2. **Single-process monolith (API + background work in same event loop):** Rejected because webpage parsing and AI/email retries can degrade API responsiveness and risk losing work during API restarts.
3. **Modular monolith + separate background worker:** Single codebase with enforced internal module boundaries, deploying API and worker independently.

## Decision

Adopt a **modular monolith** backend (`apps/api`) paired with a **separate background worker** (`apps/worker`) sharing a single PostgreSQL persistence layer (introduced in Stage 02+).

## Rationale

Provides clear code and runtime isolation where failure domains genuinely differ (user-facing HTTP vs. untrusted/slow background work) without introducing distributed-system overhead.

## Advantages

- Simple local development, testing, and debugging.
- Transactional consistency across resource saves and job enqueueing.
- Easy refactoring of internal module boundaries as requirements mature.

## Trade-offs

- Requires discipline to prevent accidental coupling between internal modules.
- API and worker share the same database bottleneck if unindexed queries or excessive concurrency occur.

## Consequences

Domain modules introduced in Stages 03–12 must live behind explicit service boundaries within `apps/api` and `apps/worker`.

## Reconsideration Triggers

Measured resource contention, distinct compliance/isolation boundaries, or independent team ownership requiring separate service deployments.
