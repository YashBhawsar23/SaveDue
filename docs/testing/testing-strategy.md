# Testing Strategy

## 1. Guiding Principles

- Tests must be **deterministic**, fast, and runnable offline with zero paid services, live external websites, or production credentials.
- Avoid meaningless constant assertions and avoid excessive mocking that masks real behaviour.
- Clean up resources (Fastify instances, timers, listeners, temp files) after every test.
- Never skip failing tests or weaken assertions just to obtain a passing result.
- Coverage is measured and reported honestly; no arbitrary threshold is enforced in Stage 01 that would encourage low-value tests.

## 2. Stage 01 Testing Setup

We use **Vitest** with workspace-appropriate environments:

| Workspace         | Environment      | Tooling                                                      | What Stage 01 Tests Cover                                                                                                                                                                                                                             |
| ----------------- | ---------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared` | Node             | Vitest                                                       | `healthResponseSchema`, `formatZodIssues` value-redaction, `loadRootEnv` precedence/missing-file handling, `stripUrlQuery`, and `toSafeErrorMeta`.                                                                                                    |
| `apps/api`        | Node             | Vitest + Fastify `inject()` + real Pino stream capture       | `GET /health` status/content-type/shape, unknown-route 404 shape, env validation errors, unexpected-error sanitisation, and real log-capture checks verifying secret messages, causes, custom fields, headers, cookies, and query strings never leak. |
| `apps/worker`     | Node             | Vitest                                                       | Env validation errors (invalid mode/log level), smoke lifecycle start/stop events, clean signal/abort handling without hanging timers.                                                                                                                |
| `apps/web`        | jsdom (`29.1.1`) | Vitest + React Testing Library + `@testing-library/jest-dom` | Renders foundation heading, working-title notice, semantic landmarks (`header`, `main`, `footer`), non-empty accessible document title, Stage 01 scope notice.                                                                                        |
| `scripts`         | Node             | Vitest + real spawned process tree                           | `resolveNpmInvocation`, `validateDevApiConfig`, `startDevLauncher` (worker exit, API/worker failure, idempotency, spawn failure, cleanup failure reporting), POSIX group-signal logic, and real nested child-process tree termination.                |

### Coverage Scope & Explicit Exclusions

Coverage (`npm run test:coverage`) measures workspace source modules under `packages/shared/src`, `apps/api/src`, `apps/worker/src`, and `apps/web/src`. The following files are intentionally excluded from unit-test coverage metrics because they are verified via process-level or browser-level smoke runs instead:

- `**/*.test.{ts,tsx}` and `**/src/test-setup.ts` — test harnesses, not production code.
- `apps/api/src/index.ts` and `apps/worker/src/index.ts` — thin process bootstraps (verified via live API/worker startup, invalid-config, and shutdown smoke checks).
- `apps/web/src/main.tsx` — thin DOM mount bootstrap (verified via Vite build and headless Edge rendering).
- `scripts/dev.mjs` and `scripts/verify-browser.mjs` — CLI tooling (launcher lifecycle is covered directly by `scripts/dev.test.ts` including a real nested child-process fixture).

## 3. Planned Testing Layers (Future Stages)

| Layer                        | Tooling                                           | Target Stage     | Purpose                                                                                                  |
| ---------------------------- | ------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------- |
| PostgreSQL integration tests | Vitest + real isolated PostgreSQL                 | Stage 02+        | Migrations, RLS/isolation policies, FTS queries, job queue leases (`SKIP LOCKED`).                       |
| Negative security tests      | Vitest + fixture HTTP servers                     | Stage 03, 09, 10 | Cross-account BOLA, SSRF/DNS rebinding/redirects, XSS, prompt-injection fixtures, CSV formula injection. |
| End-to-end tests             | Playwright                                        | Stage 06, 13     | Critical user journeys across desktop and mobile viewports.                                              |
| Accessibility verification   | `axe-core` + manual keyboard/screen-reader review | Stage 06, 18     | Catch automated WCAG 2.2 AA violations and verify manual focus/announcement flows.                       |
| Load & resilience testing    | Dedicated benchmark harness against staging       | Stage 18         | Validate latency, throughput, memory caps, and crash recovery.                                           |

## 4. Stage 01 / 01-R Browser Verification Scope

Playwright and `axe-core` are intentionally **not** installed in Stage 01 to avoid heavy browser binary dependencies before interactive UI flows exist. During Stage 01-R, the built production shell was verified in local headless **Microsoft Edge** via Chrome DevTools Protocol across `320×568`, `390×844`, `768×1024`, and `1440×900` (rendering, landmarks, overflow, console errors, contrast, keyboard skip-link focus, and screenshots). Automated `axe-core` auditing and full WCAG 2.2 AA verification remain deferred to Stage 06 and Stage 18.
