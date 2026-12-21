# Stage 01 — Implementation Report

- **Project Identifier:** `saved-resources` (**Saved Resources** — temporary working title; final product name undecided)
- **Repository:** `F:\saved-resources`
- **Branch:** `main` (new repository; no commits or pushes performed)
- **Status:** Implemented — **Ready for Review with Documented Limitations**

---

## 1. Summary of Work Completed

1. **Repository & Workspace Setup:**
   - Initialised a new Git repository at `F:\saved-resources` (`main` branch), leaving `F:\link-vault` and all other folders on `F:\` untouched.
   - Configured `npm workspaces` (`packages/*`, `apps/*`) with `.nvmrc` (`22.14.0`), `.editorconfig`, `.gitignore`, `.prettierrc.json`, `.prettierignore`, `tsconfig.base.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `.env.example`, and cross-platform `scripts/dev.mjs`.
2. **Shared Package (`packages/shared`):**
   - `constants.ts` (exported via `@saved-resources/shared/constants`) containing temporary working-title metadata (`APP_SLUG`, `APP_WORKING_NAME`, `APP_WORKING_TAGLINE`) so browser builds never pull in Zod.
   - `index.ts` containing `healthResponseSchema`, `logLevelSchema`, `nodeEnvSchema`, and `formatZodIssues` (redacts raw invalid values from error messages).
3. **Frontend Foundation (`apps/web`):**
   - React 19 + TypeScript + Vite 8 + Tailwind CSS v4 minimal accessible shell (`<header>`, `<main>`, `<footer>`, skip link, working-title notice, Stage 01 scope notice).
   - Validated public `VITE_API_BASE_URL` parsing (`src/config.ts`).
   - Verified Vite production build transforms 18 modules (`222.62 kB` JS / `69.47 kB` gzip; `ContainsZod=False`).
4. **Backend Foundation (`apps/api`):**
   - Fastify 5 + Zod 4 with `buildApp()` separated from `start()`.
   - Loopback default binding (`127.0.0.1:3001`), UUID request IDs, `LogController` (no deprecation warnings), `GET /health` returning `{ "status": "ok", "service": "api" }`, sanitised 404/500 handlers, graceful `SIGINT`/`SIGTERM` shutdown.
   - No permissive CORS headers, no stack traces or internal exception details returned on 5xx errors.
5. **Worker Foundation (`apps/worker`):**
   - Standalone Node.js + TypeScript + Zod 4 process with bounded `smoke` mode only (`queueConfigured: false`, `processedJobs: 0`), structured JSON logger, `AbortSignal` / `SIGINT` / `SIGTERM` handling, zero busy loops or fake jobs.
6. **Testing & CI:**
   - Vitest 5 multi-project setup (`shared`, `api`, `worker`, `web` with `jsdom@26` + React Testing Library + `@testing-library/jest-dom@8`) plus `@vitest/coverage-v8`.
   - Baseline GitHub Actions CI (`.github/workflows/ci.yml`) with `permissions: contents: read`, npm cache, `npm ci`, `format:check`, `lint`, `typecheck`, `test`, `build`, and no deployment step.
7. **Documentation:**
   - Root: `README.md`, `CONTRIBUTING.md`, `SECURITY.md`.
   - Product: `docs/product/product-requirements.md`, `docs/product/development-roadmap.md`.
   - Architecture: `docs/architecture/system-architecture.md`, `docs/architecture/domain-model.md`, `docs/architecture/quality-attributes.md`.
   - ADRs: `docs/decisions/0001` through `0012`.
   - Security: `docs/security/threat-model.md`, `docs/security/privacy-and-data-handling.md`.
   - Testing & Ops: `docs/testing/testing-strategy.md`, `docs/operations/local-development.md`, `docs/operations/environment-configuration.md`.

## 2. Exact Installed Direct Dependencies

| Workspace         | Dependency                                            | Range                | Role                                                        |
| ----------------- | ----------------------------------------------------- | -------------------- | ----------------------------------------------------------- |
| root (dev)        | `@eslint/js`                                          | `^10.0.1`            | ESLint recommended JS rules                                 |
| root (dev)        | `@types/node`                                         | `^22.20.8`           | Node 22 runtime types                                       |
| root (dev)        | `@vitest/coverage-v8`                                 | `^5.1.2`             | V8 test coverage                                            |
| root (dev)        | `eslint`                                              | `^10.17.0`           | Linter                                                      |
| root (dev)        | `eslint-plugin-react-hooks`                           | `^7.1.1`             | React hooks lint rules                                      |
| root (dev)        | `eslint-plugin-react-refresh`                         | `^0.5.8`             | Vite React refresh lint rule                                |
| root (dev)        | `globals`                                             | `^17.15.0`           | Browser/Node globals for ESLint                             |
| root (dev)        | `prettier`                                            | `^3.10.3`            | Code formatter                                              |
| root (dev)        | `tsx`                                                 | `^4.23.16`           | TS dev runner                                               |
| root (dev)        | `typescript`                                          | `^5.9.3`             | TypeScript compiler (compatible with `typescript-eslint@8`) |
| root (dev)        | `typescript-eslint`                                   | `^8.76.0`            | TS ESLint integration                                       |
| root (dev)        | `vitest`                                              | `^5.1.2`             | Test runner                                                 |
| `packages/shared` | `zod`                                                 | `^4.6.7`             | Shared runtime schemas                                      |
| `apps/api`        | `fastify`, `zod`                                      | `^5.12.10`, `^4.6.7` | HTTP API & validation                                       |
| `apps/worker`     | `zod`                                                 | `^4.6.7`             | Worker config validation                                    |
| `apps/web`        | `react`, `react-dom`                                  | `^19.3.1`, `^19.3.1` | UI library                                                  |
| `apps/web` (dev)  | `@tailwindcss/vite`, `tailwindcss`                    | `^4.3.5`             | Styling                                                     |
| `apps/web` (dev)  | `@vitejs/plugin-react`, `vite`                        | `^6.3.1`, `^8.4.5`   | Dev server & bundler                                        |
| `apps/web` (dev)  | `@types/react`, `@types/react-dom`                    | `^19.3.4`, `^19.3.0` | React types                                                 |
| `apps/web` (dev)  | `@testing-library/react`, `@testing-library/jest-dom` | `^16.3.3`, `^8.0.0`  | Component tests                                             |
| `apps/web` (dev)  | `jsdom`                                               | `^26.1.0`            | DOM test env supporting Node `22.14.0`                      |

Exact resolved versions are pinned in `package-lock.json`.

## 3. Deviations from Proposed Stack

- **TypeScript `5.9.3`** instead of `7.1.2` (required for `typescript-eslint@8.76.0` peer range `<6.1.0`).
- **`@types/node` `22.20.8`** instead of `26.6.12` (matches actual Node `22.14.0` runtime).
- **`jsdom` `26.1.0`** instead of `31.3.0` (`jsdom@31` requires Node `>=22.22.2`).
- **`eslint` `10.17.0` / `@eslint/js` `10.0.1`** upgraded from `9.39.5` during self-review after npm flagged ESLint 9 as deprecated/EOL.
- **No future-stage dependencies installed** (no DB driver, ORM, Better Auth, queue, LinkeDOM, Readability, AI SDK, email SDK, React Router, TanStack Query, Playwright, or axe-core).

## 4. Explicit Self-Review Fixes Applied Before Final Verification

1. Replaced deprecated Fastify `disableRequestLogging` option with `new LogController({ disableRequestLogging: ... })`, eliminating all `[FSTDEP023]` warnings.
2. Added `"sideEffects": false` to `packages/shared/package.json` and extracted `@saved-resources/shared/constants`, removing Zod from the `apps/web` production bundle (`285.76 kB` → `222.62 kB`, `113` → `18` modules).
3. Upgraded `eslint` and `@eslint/js` from EOL v9 to supported v10.
4. Simplified `process.exitCode` assignment in `apps/worker/src/index.ts`.
