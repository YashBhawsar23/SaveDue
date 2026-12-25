# Local Development Guide

## Prerequisites

- **Node.js:** `>=26.15.1 <27` ([`.nvmrc`](../../.nvmrc) pinned to `26.15.1` Lithium LTS; verified compatible with the entire lockfile).
- **npm:** `10.9.0` or newer (repository uses `npm` workspaces and `package-lock.json`).
- **External services:** Local isolated PostgreSQL `18.6` (`npm run db:local:start`, port `55432`) is used for Stages 02–04 API/integration features. Zero cloud accounts, Redis, AI keys, or external email services are required.

## First-Time Setup

```sh
npm ci
```

Optionally copy `.env.example` to `.env` if you want to override local defaults (all Stage 01 variables have safe defaults).

## Root Commands

| Command                 | Purpose                                                                                                                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`           | Starts `apps/web` (`http://127.0.0.1:5173`), `apps/api` (`http://127.0.0.1:3001`), and runs the bounded `apps/worker` smoke check via a cross-platform Node runner (`scripts/dev.mjs`). |
| `npm run dev:web`       | Starts only the Vite frontend dev server (`http://127.0.0.1:5173`, proxies `/api/*` to `http://127.0.0.1:3001`).                                                                        |
| `npm run dev:api`       | Starts only the Fastify API server with watch reload (`http://127.0.0.1:3001/health`).                                                                                                  |
| `npm run dev:worker`    | Runs the standalone worker foundation in bounded `smoke` mode (logs lifecycle events and exits cleanly).                                                                                |
| `npm run lint`          | Runs ESLint across all source, test, and script files.                                                                                                                                  |
| `npm run format`        | Formats repository files using Prettier.                                                                                                                                                |
| `npm run format:check`  | Non-mutating Prettier check (fails if formatting differs).                                                                                                                              |
| `npm run typecheck`     | Runs TypeScript strict checks across `packages/shared`, `apps/api`, `apps/worker`, and `apps/web`.                                                                                      |
| `npm test`              | Runs all Vitest test suites once and exits.                                                                                                                                             |
| `npm run test:coverage` | Runs all Vitest tests with V8 coverage reporting.                                                                                                                                       |
| `npm run build`         | Builds `packages/shared`, `apps/api`, `apps/worker`, and `apps/web` in dependency order.                                                                                                |
| `npm run check`         | Runs all non-mutating quality gates sequentially: `format:check`, `lint`, `typecheck`, `test`, `build`.                                                                                 |

## Cross-Platform Notes (Windows PowerShell & POSIX)

- All root scripts avoid Bash-only syntax (`export`, `&&` reliance inside OS-specific wrappers where avoidable, `rm -rf`).
- `scripts/dev.mjs` builds `@saved-resources/shared` once synchronously before launching services (so fresh checkouts work cleanly without concurrent writes to `dist/`), loads the optional root `.env` file via Node's native `process.loadEnvFile` (explicit `process.env` always takes precedence), and validates `API_HOST`/`API_PORT` before startup so the API and Vite `/api` proxy stay synchronised.
- On **Windows**, `scripts/dev.mjs` invokes `cmd.exe /d /s /c npm.cmd` (`shell: false`, avoiding Node `DEP0190` warnings) and uses `taskkill /pid <pid> /t /f` — note this is **forced process-tree termination**, not graceful `SIGTERM`.
- On **POSIX** (Linux/macOS), each service spawns in an isolated process group (`detached: true`) and shutdown signals `-pid` with `SIGTERM`, waits up to 3 seconds, then escalates to `SIGKILL` as a bounded fallback.
- Standalone commands (`dev:web`, `dev:api`, `dev:worker`) each run `build:shared` first so they work reliably from a clean checkout.
- Note: `dev:api` uses `tsx watch src/index.ts`, which intentionally stays alive waiting for file changes after startup errors (such as an invalid `API_PORT` or busy port). Check terminal output if `:3001` does not become reachable; non-watch child exits terminate the combined launcher cleanly.
- Line endings are normalised to `LF` via `.editorconfig` and `.prettierrc.json`.

## Running Built Artifacts Directly

After `npm run build`:

```sh
node apps/api/dist/index.js
node apps/worker/dist/index.js
```

Note that `apps/api` listens on `http://127.0.0.1:3001` by default, and `apps/worker` defaults to bounded `smoke` mode for `npm run dev`. For durable PostgreSQL queue execution (`batch`, `continuous`, `inspect`), configure `.env.worker` from `.env.worker.example` and see [queue-operations.md](queue-operations.md).
