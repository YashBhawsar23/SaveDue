# Testing Strategy

## 1. Guiding Principles

- Tests must be **deterministic**, fast, and runnable offline with zero paid services, live external websites, or production credentials.
- Avoid meaningless constant assertions and avoid excessive mocking that masks real behaviour.
- Clean up resources (Fastify instances, timers, listeners, temp files) after every test.
- Never skip failing tests or weaken assertions just to obtain a passing result.
- Coverage is measured and reported honestly; no arbitrary threshold is enforced in Stage 01 that would encourage low-value tests.

## 2. Stage 01 Testing Setup

We use **Vitest** with workspace-appropriate environments:

| Workspace         | Environment | Tooling                                                      | What Stage 01 Tests Cover                                                                                                                                                                                             |
| ----------------- | ----------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared` | Node        | Vitest                                                       | `healthResponseSchema` valid/invalid inputs and `formatZodIssues` value-redaction guarantee.                                                                                                                          |
| `apps/api`        | Node        | Vitest + Fastify `inject()`                                  | `GET /health` status/content-type/shape, unknown-route 404 shape, env validation errors (invalid port/host/mode without leaking values), unexpected-error sanitisation in production vs. development, graceful close. |
| `apps/worker`     | Node        | Vitest                                                       | Env validation errors (invalid mode/log level), smoke lifecycle start/stop events, clean signal/abort handling without hanging timers.                                                                                |
| `apps/web`        | jsdom       | Vitest + React Testing Library + `@testing-library/jest-dom` | Renders foundation heading, working-title notice, semantic landmarks (`header`, `main`, `footer`), non-empty accessible document title, Stage 01 scope notice.                                                        |

### Coverage Reporting

Run `npm run test:coverage` to execute Vitest with `@vitest/coverage-v8` and emit text + JSON summaries into `coverage/` (gitignored).

## 3. Planned Testing Layers (Future Stages)

| Layer                        | Tooling                                           | Target Stage     | Purpose                                                                                                  |
| ---------------------------- | ------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------- |
| PostgreSQL integration tests | Vitest + real isolated PostgreSQL                 | Stage 02+        | Migrations, RLS/isolation policies, FTS queries, job queue leases (`SKIP LOCKED`).                       |
| Negative security tests      | Vitest + fixture HTTP servers                     | Stage 03, 09, 10 | Cross-account BOLA, SSRF/DNS rebinding/redirects, XSS, prompt-injection fixtures, CSV formula injection. |
| End-to-end tests             | Playwright                                        | Stage 06, 13     | Critical user journeys across desktop and mobile viewports.                                              |
| Accessibility verification   | `axe-core` + manual keyboard/screen-reader review | Stage 06, 18     | Catch automated WCAG 2.2 AA violations and verify manual focus/announcement flows.                       |
| Load & resilience testing    | Dedicated benchmark harness against staging       | Stage 18         | Validate latency, throughput, memory caps, and crash recovery.                                           |

## 4. Stage 01 Browser Verification Limitation

Playwright is intentionally **not** installed in Stage 01 to avoid unnecessary heavy browser binary downloads before interactive UI flows exist. Frontend foundation verification in Stage 01 relies on React Testing Library + jsdom plus production Vite build checks, and where an interactive browser check is unavailable it is explicitly documented as not verified in `docs/stages/stage-01/04-verification-report.md`.
