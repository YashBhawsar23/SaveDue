# ADR-0011: Testing Strategy

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

The repository spans a shared library, Fastify API, Node worker, and React SPA. Tests must be fast, deterministic, offline-safe, and reliable on both Windows and Linux CI.

## Requirements

- Single consistent test runner across workspaces.
- Port-free API testing via Fastify `inject()`.
- Accessible DOM testing for React components.
- Honest coverage reporting without arbitrary vanity targets.

## Alternatives Considered

1. **Jest + separate Babel/ts-jest config:** Extra transform configuration overhead for ESM + Vite projects.
2. **Vitest 5 + `@vitest/coverage-v8` + React Testing Library + `jsdom@29`:** Native Vite/ESM/TS support with a single config (`vitest.config.ts`) and no deprecated `whatwg-encoding` dependency.

## Decision

Use **Vitest 5** across all workspaces and `scripts/dev.test.ts`, **`@vitest/coverage-v8`** for coverage, **Fastify `inject()`** for API tests, and **React Testing Library + `@testing-library/jest-dom` + `jsdom@29.1.1`** for web tests. Defer **PostgreSQL integration tests** to Stage 02 and **Playwright + `axe-core` E2E/a11y suites** to Stage 06.

## Rationale

During Stage 01-R remediation, `jsdom@29.1.1` was verified to support Node `^20.19.0 || ^22.13.0 || >=24.0.0` (compatible with both `22.14.0` and `22.24.0`) while removing the deprecated `whatwg-encoding@3.1.1` transitive dependency in favour of `@exodus/bytes`. `jsdom@31` remains deferred because it requires Node `>=22.22.2`.

## Advantages

- Zero network ports or external credentials required in Stage 01.
- Fast execution and unified reporting across all packages.

## Trade-offs

- `jsdom` does not model real browser layout, CSS rendering, or full accessibility-tree behaviour (to be covered by Playwright + `axe-core` in Stage 06/18).

## Consequences

All Stage 01 suites run cleanly via `npm test` and `npm run test:coverage`.

## Reconsideration Triggers

Upgrade to newer `jsdom` major versions once the repository's minimum Node.js LTS version advances past `22.22.2` / `24.15.0`.
