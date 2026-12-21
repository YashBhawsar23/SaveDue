# ADR-0006: PostgreSQL-First Persistence Strategy

- **Status:** Proposed (implementation deferred to Stage 02)
- **Date:** 2026-12-21

## Context

The application requires relational integrity, strict user-level data isolation, full-text search, durable background job storage, and optional future vector search.

## Requirements

- Strong ACID transactions (e.g., saving a resource and enqueueing its extraction job atomically).
- Multi-user isolation with defence-in-depth (evaluating Row-Level Security).
- Operational simplicity without adding separate search or queue brokers prematurely.

## Alternatives Considered

1. **NoSQL document store:** Weak multi-entity relational invariants and no native ACID job queues matching relational workflows.
2. **PostgreSQL + Redis + Elasticsearch from day one:** Excessive operational cost and complexity before load requires it.
3. **PostgreSQL-first (with Drizzle ORM evaluated in Stage 02):** Single battle-tested database supporting relational data, RLS, full-text search (`tsvector`/GIN), durable jobs (`FOR UPDATE SKIP LOCKED`), and optional `pgvector` (Stage 16).

## Decision

Adopt a **PostgreSQL-first** persistence strategy. Database drivers, ORM selection (Drizzle ORM vs. raw `pg` query layer), and versioned migration tooling are **deferred to Stage 02** and not installed in Stage 01.

## Rationale

Minimises infrastructure sprawl while preserving strong transactional integrity and clear scaling options.

## Advantages

- Single operational datastore to back up, secure, and monitor.
- Atomic resource-insert + job-enqueue transactions.
- Native support for full-text search and RLS defence-in-depth.

## Trade-offs

- PostgreSQL-backed queues and search require careful indexing and tuning under very high write volume.

## Consequences

No database schema, ORM, or migration packages are installed during Stage 01. Stage 02 will validate PostgreSQL version, role separation, and Drizzle ORM compatibility.

## Reconsideration Triggers

Measured search relevance gaps, heavy job-queue lock contention, or analytics workloads requiring dedicated engines.
