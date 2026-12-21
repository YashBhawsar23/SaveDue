# Stage 02 — Preflight Assessment

- **Date:** 2026-12-21
- **Repository:** `F:\saved-resources`
- **Branch & Baseline Commit:** `main` at `95c2ac6 Finalize Stage 01 foundation` (clean working tree, pushed to `origin/main`).
- **Node.js / npm:** `v26.15.1` (`Lithium` LTS) / `11.21.3`.
- **Stage 01 Baseline Check:** `npm run check` exited `0` (`5/5` test files, `32/32` tests passed; `apps/web` bundle `222.65 kB` / `69.48 kB` gzip).

## PostgreSQL & Local Environment Findings

| Check                                  | Result                                   | Notes                                                              |
| -------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------ |
| `psql` / `initdb` / `pg_ctl` on `PATH` | Not on `PATH`                            | Binaries exist in standard install directory below.                |
| `C:\Program Files\PostgreSQL\18\bin`   | **Available (`PostgreSQL 18.6`)**        | `initdb.exe` and `psql.exe` both present.                          |
| Existing Windows service               | `postgresql-x64-18` (Running, Automatic) | Listening on `127.0.0.1:5432` — **must NOT be touched or reused**. |
| Docker                                 | Not installed                            | Not required for Stage 02.                                         |
| Free local ports                       | `55432` (`False`), `55433` (`False`)     | Port `55432` selected for isolated project-local cluster.          |

## Selected Local Setup Approach

Create an **isolated, project-local PostgreSQL 18.6 cluster** inside `.local/pgdata` (gitignored and excluded from review archives), bound strictly to `127.0.0.1:55432` with `scram-sha-256` authentication. System `PATH`, Windows services, and the cluster on port `5432` remain untouched.

## Validated Stage 02 Package Candidates

- `pg@^8.23.1` + `@types/pg@^8.23.1` (MIT, `node >=16.0.0`)
- `node-pg-migrate@^9.0.1` (MIT, `node >=20.11.0`, peer `pg >=4.3.0 <9.0.0`)
- `@fastify/swagger@^9.10.0` (MIT)
- `@fastify/swagger-ui@^6.1.5` (MIT)
- `fastify-type-provider-zod@^7.0.0` (MIT, peer `@fastify/swagger >=9.5.1`, `fastify ^5.5.0`, `zod >=4.1.5`)
