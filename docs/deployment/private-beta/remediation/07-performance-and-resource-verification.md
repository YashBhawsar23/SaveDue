# 07 — Performance and Resource Verification

## 1. Local Standalone Process Measurement (`DEPLOY-07`)

Measured using `scripts/measure-prod-memory.mjs` against the standalone compiled Fastify API process (`apps/api/dist/index.js`) serving compiled `apps/web/dist` against isolated local PostgreSQL `18.6` (`500` synthetic resources seeded for one verified test user, `DATABASE_POOL_MAX=5`, `AUTH_HASH_CONCURRENCY_MAX=2`, `AUTH_HASH_QUEUE_MAX=4`).

> **Important caveat:** These measurements were recorded on Windows (`win32`) with Node.js `v26.15.1` and loopback PostgreSQL. They are **planning estimates only** and are **NOT** verified Render Free Linux container or remote Neon latency measurements.

| Metric                                                    | Measured Value                                                             | Render Free Target / Limit |
| --------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------- |
| Baseline RSS (after `/ready`)                             | `107.9 MB`                                                                 | `512 MB`                   |
| RSS after 4 concurrent `scrypt` logins                    | `112.5 MB`                                                                 | `512 MB`                   |
| Peak RSS (after mixed SPA + search load)                  | `116.4 MB`                                                                 | `512 MB`                   |
| Remaining RAM headroom                                    | `395.6 MB`                                                                 | —                          |
| 4 concurrent sign-ins (`p50` / `p99`)                     | `570.28 ms` / `1124.48 ms` (`0` errors)                                    | Bounded queue, zero OOM    |
| 20 mixed SPA + search reqs, `c=4` (`p50` / `p95` / `p99`) | `58.3 ms` / `759.82 ms` / `760.98 ms` (`0` errors)                         | —                          |
| Graceful `SIGTERM` exit code (Windows)                    | `null` (signal termination on Win32; POSIX graceful exit remains separate) | —                          |

## 2. Production Bundle Size (After Vite 8 `envDir` Fix)

| Asset                     | Raw Size    | Gzip Size   |
| ------------------------- | ----------- | ----------- |
| `dist/index.html`         | `0.70 kB`   | `0.40 kB`   |
| `dist/assets/index-*.css` | `31.28 kB`  | `6.69 kB`   |
| `dist/assets/index-*.js`  | `424.82 kB` | `121.79 kB` |

Scoping `envDir` to `serve` only removed React's dev JSX runtime from the production bundle, cutting JS size by `60.14 kB` raw (`7.61 kB` gzip) and build time from `5.79s` to `445ms`.

## 3. Free-Tier Capacity Alignment

- Bounded `DATABASE_POOL_MAX=5` and `AUTH_HASH_CONCURRENCY_MAX=2` keep RAM comfortably inside the 512 MB Render Free envelope (`~395.6 MB` headroom locally).
- `render.yaml` points Render's health probe at `/health` (liveness, zero DB queries) so background health checks do **not** wake Neon Free compute and drain its 100 CU-hours/month allowance.
- **Not verified:** Real Render Free cold-start time, Linux `cgroup` RSS overhead, Neon Free remote RTT latency, and concurrent multi-user load over the public internet.
