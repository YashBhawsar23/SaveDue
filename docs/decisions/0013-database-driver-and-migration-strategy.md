# ADR-0013: Database Driver and Migration Strategy

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

Stage 02 introduces PostgreSQL 18.6 as the primary relational datastore, requiring strong transaction control, versioned SQL migrations, advisory-locked concurrent execution, least-privilege role separation, future Row-Level Security (RLS), full-text search, and future `FOR UPDATE SKIP LOCKED` job queues.

## Requirements

- Compatible with Node.js `26.15.1` and TypeScript strict mode.
- Explicit SQL control for future RLS policies, composite constraints, and least-privilege grants.
- Mature migration tooling with version tracking, deterministic ordering, transactional execution, advisory locking, and controlled rollback.
- Clean compatibility with future Better Auth integration (Stage 03).

## Alternatives Considered

1. **Drizzle ORM (`0.45.4`) + `drizzle-kit` (`0.31.11`):** Strong TypeScript schema DSL, but still pre-1.0 (`0.x`), adds abstraction over SQL grants/RLS/advisory locks, and introduces schema-generation tooling we do not need yet.
2. **Prisma:** Heavy runtime engine/codegen overhead and awkward support for custom PostgreSQL RLS policies, `SKIP LOCKED`, and least-privilege role separation.
3. **`pg` (`8.23.1`) + `node-pg-migrate` (`9.0.1`):** Battle-tested direct PostgreSQL driver with explicit typed helpers and mature SQL migration runner supporting advisory locks, transactional execution, status tracking, and controlled rollbacks.

## Decision

Adopt **`pg` (`^8.23.1`)** + **`@types/pg` (`^8.23.1`)** with **`node-pg-migrate` (`^9.0.1`)** using versioned SQL migrations inside `packages/database/migrations/`.

## Rationale

Minimises abstraction while preserving full PostgreSQL capability, predictable transaction semantics, direct compatibility with Better Auth's `pg.Pool` adapter (Stage 03), and mature migration safety without writing a custom migration runner.

## Advantages

- Zero pre-1.0 ORM churn or hidden query behaviour.
- Explicit parameterised SQL prevents accidental SQL injection and clarifies query performance.
- Advisory-locked transactional SQL migrations (`migrationsSchema: "app"`) prevent concurrent race conditions.
- Direct control over least-privilege grants and future `SET LOCAL` RLS transaction context.

## Trade-offs

- Requires writing explicit row types and parameterised SQL in future repository modules rather than deriving types automatically from an ORM schema.

## Consequences

All future feature migrations live in `packages/database/migrations/` as deterministic numbered SQL files with `-- Up Migration` and `-- Down Migration` blocks.

## Reconsideration Triggers

Very large domain schema size where boilerplate row-mapping becomes demonstrably error-prone or slow to maintain.
