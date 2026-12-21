# ADR-0008: Authentication Strategy

- **Status:** Proposed (deferred to Stage 03)
- **Date:** 2026-12-21

## Context

The application requires secure multi-user accounts: registration, login/logout with revocation, email verification, password reset, active session management, and strict data isolation.

## Requirements

- Strong password hashing and opaque, revocable server-side sessions (`FR-AUTH-001`–`005`).
- CSRF/origin protection and `HttpOnly` / `Secure` / `SameSite` cookies.
- Self-hosted ownership in PostgreSQL (no mandatory third-party auth vendor lock-in).

## Alternatives Considered

1. **Custom handwritten auth:** High security risk (subtle bugs in timing, token hashing, session rotation, reset flows).
2. **Managed third-party auth SaaS:** Adds external vendor lock-in, per-MAU pricing, and external account requirements.
3. **Better Auth (self-hosted, PostgreSQL-backed):** Open-source TypeScript library aligning with Fastify + PostgreSQL.

## Decision

Propose **Better Auth** for evaluation and integration during **Stage 03**, subject to compatibility, security, and Fastify/cookie-handling verification against the exact package version available at that time. Do **not** install it in Stage 01.

## Rationale

Balances security rigor against self-hosted control while avoiding premature dependency installation before database infrastructure exists.

## Advantages

- Standardised session, verification, and password-reset flows.
- Auth data resides inside our own PostgreSQL database alongside user profiles.

## Trade-offs

- Fastify adapter integration and schema migrations must be carefully audited in Stage 03.

## Consequences

Zero auth dependencies, routes, or fake login forms exist in Stage 01.

## Reconsideration Triggers

Security audit findings, Fastify incompatibility, or maintenance concerns identified during Stage 03 validation.
