# ADR-0003: TypeScript and Runtime Selection

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

Local development runs on **Node.js `v22.14.0`** (LTS) with `npm 10.9.2` on Windows. The project requires strong static safety, clean ESM support, and reliable tooling compatibility across ESLint, Vite, Fastify, and Vitest.

## Requirements

- Strict static typing across frontend, API, worker, and shared contracts.
- Supported stable Node.js LTS runtime compatible with Windows, macOS, and Linux CI.
- Verified peer compatibility across all installed packages.

## Alternatives Considered

1. **Plain JavaScript with JSDoc:** Higher risk of contract drift across API/web/worker.
2. **TypeScript 7 (latest major on npm):** Rejected for Stage 01 because `typescript-eslint@8.76.0` declares peer compatibility `>=4.8.4 <6.1.0`.
3. **TypeScript 5.x stable + Node.js 22 LTS + ESM (`"type": "module"`):** Broadly supported across the entire ecosystem.

## Decision

Standardise on **Node.js `22.x` LTS** (`.nvmrc` pinned to `22.14.0`), **ESM (`"type": "module"`)**, and **TypeScript strict mode** (exact compatible version documented in `package-lock.json` and Stage 01 reports). Pin `@types/node` to the `22.x` line to match the actual runtime API surface.

## Rationale

Eliminates peer-dependency conflicts and runtime-vs-type mismatch bugs (e.g., Node 26 types masking incompatibilities on Node 22).

## Advantages

- End-to-end strictness (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`).
- Single language across frontend, API, worker, and tooling scripts.

## Trade-offs

- Requires maintaining `NodeNext` `.js` import extensions in server/shared ESM source files.

## Consequences

All new code must pass strict TypeScript checking with zero errors. Future TypeScript major upgrades require checking ESLint/Vitest/Vite compatibility first.

## Reconsideration Triggers

Migration to Node.js 24 LTS once active ecosystem support matures, or `typescript-eslint` adding official support for newer TypeScript majors.
