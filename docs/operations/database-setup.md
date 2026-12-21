# Local Database Setup Guide

## 1. Prerequisites

- **PostgreSQL 18 binaries** (`initdb`, `pg_ctl`, `psql`). On Windows, `scripts/pg-local.mjs` automatically locates `C:\Program Files\PostgreSQL\18\bin` (or checks `PG_BIN_DIR` and `PATH`).
- **No Docker required.**
- **Existing system PostgreSQL on port `5432` is NOT touched.** The project runs a completely isolated cluster inside `.local/pgdata` bound strictly to `127.0.0.1:55432` using `scram-sha-256` authentication.

## 2. First-Time Local Setup

1. **Install dependencies and build workspace packages:**

   ```sh
   npm ci
   ```

2. **Start the isolated local PostgreSQL cluster (`127.0.0.1:55432`):**

   ```sh
   npm run db:local:start
   ```

   On first run, this creates `.local/pgdata` and generates a random bootstrap password in `.local/pg-admin-password` (both gitignored).

3. **Generate distinct random passwords** for `MIGRATOR_DB_PASSWORD` and `APP_DB_PASSWORD` (do **not** reuse placeholders):

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"
   ```

4. **Configure root `.env`** (copy from [`.env.example`](../../.env.example); gitignored):
   - Set `ADMIN_DATABASE_URL` using the `postgres` user and password from `.local/pg-admin-password` on `127.0.0.1:55432/postgres`.
   - Set `MIGRATOR_DB_PASSWORD` and `APP_DB_PASSWORD` to distinct random values.
   - Set `DATABASE_MIGRATION_URL` (`saved_resources_migrator` → `saved_resources_dev`).
   - Set `DATABASE_URL` (`saved_resources_app` → `saved_resources_dev`).
   - Set `DATABASE_TEST_URL` (`saved_resources_app` → `saved_resources_test`).
   - Set `DATABASE_TEST_MIGRATION_URL` (`saved_resources_migrator` → `saved_resources_test`).

5. **Bootstrap databases and least-privilege roles:**

   ```sh
   npm run db:bootstrap-roles
   ```

   Creates `saved_resources_dev`, `saved_resources_test`, `saved_resources_migrator`, and `saved_resources_app`.

6. **Run foundational migrations and check status:**

   ```sh
   npm run db:migrate
   npm run db:status
   ```

7. **Run real PostgreSQL integration tests:**

   ```sh
   npm run test:integration
   ```

## 3. Managing the Local Cluster

| Command                   | Action                                                                                                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run db:local:start`  | Initialises (if needed) and starts `.local/pgdata` on `127.0.0.1:55432`.                                                                                                                                                  |
| `npm run db:local:status` | Prints JSON cluster status (exits `0` if running, `1` if stopped, `2` if invalid/unknown).                                                                                                                                |
| `npm run db:local:stop`   | Stops the isolated cluster cleanly (`pg_ctl -m fast`).                                                                                                                                                                    |
| `npm run db:local:reset`  | Requires `--confirm`. Verifies project cluster ownership (`PG_VERSION`, marker, loopback host, port), symlink/junction safety, and confirmed stopped status (`pg_ctl` exit `3`) before deleting **only** `.local/pgdata`. |

## 4. Troubleshooting

- **`pg_ctl` / `initdb` not found:** Install PostgreSQL 18 or set `PG_BIN_DIR` to its `bin/` directory.
- **`/ready` returns `503`:** Confirm cluster is running (`npm run db:local:status`), `DATABASE_URL` is set in `.env`, and migrations have been applied (`npm run db:status`).
- **`Refusing to run tests against database ...`:** `DATABASE_TEST_URL` must point to a database ending in `_test` / `-test` and must never equal `DATABASE_URL` or `DATABASE_MIGRATION_URL`.
