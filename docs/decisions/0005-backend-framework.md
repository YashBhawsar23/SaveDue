# ADR-0005: Backend Framework

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

The backend needs a fast, TypeScript-friendly Node.js HTTP framework with built-in structured logging, clean plugin encapsulation, strong error handling, and port-free automated testing.

## Requirements

- Separate app construction from network-server binding (`buildApp()` vs `start()`).
- Structured JSON logging and request IDs out of the box.
- First-class injection-based testing without binding real TCP ports.
- Runtime schema validation compatibility (Zod).

## Alternatives Considered

1. **Express:** Mature but lacks built-in structured logging, strict plugin encapsulation, and native injection testing without extra libraries.
2. **NestJS:** Heavy decorator/DI boilerplate for a focused modular monolith.
3. **Hono:** Clean and lightweight; Fastify offers richer Node.js server lifecycle primitives, mature `pino` logging, and direct injection testing.
4. **Fastify v5:** Strong performance, built-in `pino` logger, request IDs, graceful close, and `fastify.inject()`.

## Decision

Use **Fastify v5** with **Zod v4** for explicit runtime configuration and schema validation in `apps/api`. OpenAPI generation will be introduced in Stage 04 when real resource endpoints are added.

## Rationale

Aligns closely with Stage 01 reliability, logging, security, and testing requirements with minimal dependency overhead.

## Advantages

- Deterministic, port-free tests via `app.inject()`.
- Built-in structured logging (`pino`) and request correlation IDs.
- Predictable graceful shutdown via `app.close()`.

## Trade-offs

- Requires careful TypeScript typing when adding custom error handlers and future route schemas.

## Consequences

All API modules must register cleanly through Fastify plugins/route registrars and keep `buildApp()` side-effect free.

## Reconsideration Triggers

Significant plugin ecosystem incompatibility discovered during Stage 03 (auth) or Stage 04 (OpenAPI).
