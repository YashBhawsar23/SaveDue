# ADR-0007: Separate Background Worker

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

Future stages perform slow, failure-prone, untrusted operations: HTTP webpage retrieval, HTML parsing, AI API calls, bulk imports, and reminder/email dispatch.

## Requirements

- Saving a link must never wait on webpage retrieval or AI (`NFR-REL-001`).
- Crash/restart of background work must not take down the HTTP API.
- Background jobs must eventually retry with bounded backoff and recover stale leases (`NFR-REL-002`).

## Alternatives Considered

1. **In-process background tasks inside `apps/api`:** Risks event-loop blocking, OOM from untrusted HTML parsing, and lost work during API deploys.
2. **Serverless functions / external queue broker from day one:** Premature vendor lock-in and local-development friction.
3. **Separate Node.js worker process (`apps/worker`) backed by PostgreSQL (Stage 08):** Clean runtime isolation with minimal infrastructure.

## Decision

Maintain `apps/worker` as a **separate Node.js + TypeScript process**. During Stage 01 it exposes only validated config, structured logging, signal handling, and a bounded `smoke` lifecycle mode—no fake jobs or queue polling. The durable PostgreSQL queue implementation is deferred to Stage 08.

## Rationale

Establishes the process boundary and lifecycle contract early without installing premature queue dependencies.

## Advantages

- Independent scaling and restart blast-radius isolation from the API.
- Clean memory/CPU bounds for untrusted HTML parsing in Stage 09.
- Honest Stage 01 footprint (no busy loops or fake job claims).

## Trade-offs

- One extra process to run and monitor in production.

## Consequences

Stage 08 will replace the bounded `smoke` runner with the real PostgreSQL-backed job loop inside `apps/worker` while reusing config, logging, and signal-handling patterns.

## Reconsideration Triggers

Job throughput or burst profiles exceeding what PostgreSQL polling handles cleanly.
