# ADR-0014: OpenAPI and Request Validation Strategy

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

Fastify API endpoints need single-source-of-truth runtime validation and accurate OpenAPI documentation without duplicating JSON Schemas alongside existing Zod v4 contracts.

## Requirements

- Compatible with Fastify `^5.12.10` and Zod `^4.6.7`.
- Validate request/response contracts with sanitised validation errors.
- Generate accurate OpenAPI 3.x documents covering only actually implemented routes.
- Allow disabling interactive Swagger UI in production.

## Alternatives Considered

1. **Manual Fastify JSON Schema + separate Zod schemas:** Duplicates contract definitions and drifts easily.
2. **Hand-maintained OpenAPI YAML:** High maintenance cost and prone to falling out of sync with runtime handlers.
3. **`fastify-type-provider-zod` (`7.0.0`) + `@fastify/swagger` (`9.10.0`) + `@fastify/swagger-ui` (`6.1.5`):** Compiles existing Zod v4 schemas directly into Fastify validators/serializers and OpenAPI specs.

## Decision

Use **`fastify-type-provider-zod` (`^7.0.0`)**, **`@fastify/swagger` (`^9.10.0`)**, and **`@fastify/swagger-ui` (`^6.1.5`)** in `apps/api`. Expose `/openapi.json` and `/docs` when documentation is enabled (default `true` in `development`/`test`, **`false` in `production`**, overridable via `API_DOCS_ENABLED`).

## Rationale

Maintains one canonical Zod schema per contract (`@saved-resources/shared`), automatically validates responses in tests, and prevents Swagger UI exposure in production by default.

## Advantages

- Zero duplicated schema definitions.
- Generated OpenAPI document always reflects real implemented routes (`/health`, `/ready`).
- Clean validation error formatting with zero raw sensitive value leakage.

## Trade-offs

- Adds three Fastify ecosystem plugins to `apps/api`.

## Consequences

All future Stage 03+ REST routes should define their params, query, body, and response schemas with Zod through `fastify-type-provider-zod`.

## Reconsideration Triggers

Major incompatibilities with future Fastify or Zod major releases.
