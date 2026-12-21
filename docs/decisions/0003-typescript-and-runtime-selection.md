# ADR-0003: TypeScript and Runtime Selection

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

Initial Stage 01 inspection ran on **Node.js `v22.14.0`** (LTS) with `npm 10.9.2` on Windows. During Stage 01-R dependency verification, ESLint 10 transitive dev dependencies `hashery@3.0.6` and `hookified@3.3.0` declared `engines.node >=22.18.0`. Querying `nodejs.org/dist/index.json` confirmed **`v22.24.0`** (released 2026-12-07) as the current Node.js 22 LTS release.

## Requirements

- Strict static typing across frontend, API, worker, and shared contracts.
- Supported stable Node.js LTS runtime satisfying the **entire** dependency graph across Windows, macOS, and Linux CI.
- Verified peer compatibility across all installed packages.

## Alternatives Considered

1. **Plain JavaScript with JSDoc:** Higher risk of contract drift across API/web/worker.
2. **TypeScript 7 (latest major on npm):** Rejected for Stage 01 because `typescript-eslint@8.76.0` declares peer compatibility `>=4.8.4 <6.1.0`.
3. **Downgrade ESLint to v9:** Rejected because `eslint@9.39.5` is deprecated/EOL.
4. **TypeScript 5.x stable + Node.js `>=22.18.0 <23` (`.nvmrc`: `22.24.0`) + ESM (`"type": "module"`):** Satisfies every package in the lockfile while staying on the Node.js 22 LTS major line.

## Decision

Standardise on **Node.js `>=26.15.1 <27`** (`.nvmrc` pinned to `26.15.1` Lithium LTS, verified against `nodejs.org/dist/index.json` released 2026-12-17), **ESM (`"type": "module"`)**, and **TypeScript 5.9.x strict mode**. Pin `@types/node` to the `22.x` line for conservative baseline compatibility with shared tooling until upgraded separately.

> **Update (Stage 01-R2):** The local workstation was upgraded to Node.js `v26.15.1` (`npm 11.21.3`). All 322 packages in `package-lock.json` satisfy Node `26.15.1` with zero upper-bound conflicts.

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
