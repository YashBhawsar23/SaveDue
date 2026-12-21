# Local Development Guide

## Prerequisites

- **Node.js:** `22.14.0` (see [`.nvmrc`](../../.nvmrc); `engines` permits `>=22.14.0 <23`).
- **npm:** `10.9.0` or newer (repository uses `npm` workspaces and `package-lock.json`).
- **External services:** **None required** for Stage 01 (no Docker, PostgreSQL, AI key, or email account needed yet).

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
- `scripts/dev.mjs` uses Node.js `child_process.spawn` with clean `SIGINT`/`SIGTERM` forwarding so `Ctrl+C` stops all child processes on Windows, macOS, and Linux.
- Line endings are normalised to `LF` via `.editorconfig` and `.prettierrc.json`.

## Running Built Artifacts Directly

After `npm run build`:

```sh
node apps/api/dist/index.js
node apps/worker/dist/index.js
```

Note that `apps/api` listens on `http://127.0.0.1:3001` by default, and `apps/worker` runs its bounded `smoke` lifecycle and exits with code `0` because no job queue exists in Stage 01.
