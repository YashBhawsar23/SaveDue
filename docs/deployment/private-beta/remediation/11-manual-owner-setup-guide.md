> **SUPERSEDED BY STAGE 19 / 19-R:** Follow [`docs/stages/stage-19/17-owner-setup-checklist.md`](../../../stages/stage-19/17-owner-setup-checklist.md) and [`sql/01b-post-migration-owner-grants.sql`](sql/01b-post-migration-owner-grants.sql) instead.

# 11 — Manual Owner Setup Guide

> **Security notice:** Replace every `<PLACEHOLDER>` with a value you generate directly in your provider dashboards or local password manager. Never commit secrets, personal email addresses, or `.env` files to Git.

## 1. Neon Free — PostgreSQL 18 Database

1. Sign in to Neon and create a new project on the **Free** plan selecting **PostgreSQL 18**.
2. Choose a region geographically close to your Render Free web service region.
3. Record the **direct** (non-`-pooler`) owner connection string in your password manager (used once to run the SQL provisioning script).
4. In the Neon SQL Editor (using the owner role), execute `docs/deployment/private-beta/remediation/sql/01-provision-managed-pg-roles.sql` after replacing:
   - `<DB_NAME>` with your actual Neon database name.
   - `<MIGRATOR_PASSWORD>` with a freshly generated 32+ byte random secret.
   - `<APP_PASSWORD>` with a second distinct 32+ byte random secret.
   - Confirm neither created role is a member of `neon_superuser`.
5. Run `docs/deployment/private-beta/remediation/sql/02-verify-privileges-and-rls.sql` after migrations to confirm zero elevated privileges and `FORCE ROW LEVEL SECURITY` on all 6 RLS tables.
6. Construct two connection strings using **`sslmode=verify-full`** (plus `channel_binding=require` if supported by your region endpoint):
   - `DATABASE_MIGRATION_URL`: direct (non-`-pooler`) endpoint with the migrator role credentials.
   - `DATABASE_URL`: runtime app role credentials (`sslmode=verify-full`).
7. Run production migrations explicitly from your local trusted machine (no `.env` loading):

   ```powershell
   $env:NODE_ENV="production"
   $env:DATABASE_MIGRATION_URL="postgresql://<MIGRATOR_ROLE>:<MIGRATOR_PASSWORD>@<DIRECT_NEON_HOST>/<DB_NAME>?sslmode=verify-full"
   npm run db:migrate:prod -- status --confirm-production
   npm run db:migrate:prod -- up --confirm-production
   Remove-Item Env:DATABASE_MIGRATION_URL
   ```

## 2. Brevo Free — Transactional HTTPS Email

1. Create a **Free** Brevo account (no credit card required; 300 emails/day).
2. Verify your sender email address (`<SENDER_EMAIL>`) under **Senders & IP > Senders**.
3. **Mandatory privacy setting:** In **Transactional > Settings > Tracking**, disable **open tracking** and **click tracking** globally (Brevo has no per-request API flag to turn them off).
4. Create a transactional **API Key** (`<BREVO_API_KEY>`) and store it directly in Render's secret environment variables (never in Git or `.env`).
5. Optional smoke test: verify sender delivery using `X-Sib-Sandbox: drop` before inviting external testers.

## 3. Render Free — Single Web Service

1. Connect the GitHub repository (`YashBhawsar23/SaveDue`) in Render using **`render.yaml`** (Blueprint) or manual Web Service creation on the **Free** plan (`autoDeploy: false`).
2. Confirm:
   - Runtime: **Node** (`NODE_VERSION=26.15.1`).
   - Build command: `npm ci && npm run build`.
   - Start command: `npm run start`.
   - Health check path: `/health` (do **not** use `/ready` here, to avoid keeping Neon Free awake).
3. Set every secret / environment variable in the Render dashboard:

| Variable                   | Value / Placeholder                                                                |
| -------------------------- | ---------------------------------------------------------------------------------- |
| `NODE_ENV`                 | `production`                                                                       |
| `NODE_VERSION`             | `26.15.1`                                                                          |
| `SERVE_STATIC_WEB`         | `true`                                                                             |
| `API_DOCS_ENABLED`         | `false`                                                                            |
| `AUTH_TRUST_PROXY`         | `false`                                                                            |
| `DATABASE_URL`             | `postgresql://<APP_ROLE>:<APP_PASSWORD>@<NEON_HOST>/<DB_NAME>?sslmode=verify-full` |
| `DATABASE_POOL_MAX`        | `5`                                                                                |
| `BETTER_AUTH_SECRET`       | `<RANDOM_64_BYTE_BASE64URL_SECRET>`                                                |
| `APP_PUBLIC_ORIGIN`        | `https://<YOUR_RENDER_SERVICE>.onrender.com`                                       |
| `API_PUBLIC_ORIGIN`        | `https://<YOUR_RENDER_SERVICE>.onrender.com`                                       |
| `EMAIL_TRANSPORT`          | `brevo`                                                                            |
| `BREVO_API_KEY`            | `<BREVO_API_KEY>`                                                                  |
| `EMAIL_FROM_ADDRESS`       | `<VERIFIED_BREVO_SENDER_EMAIL>`                                                    |
| `EMAIL_FROM_NAME`          | `SaveDue`                                                                          |
| `EMAIL_REQUEST_TIMEOUT_MS` | `10000`                                                                            |
| `BETA_ALLOWLIST_ENABLED`   | `true`                                                                             |
| `BETA_ALLOWED_EMAILS`      | `<OWNER_EMAIL_1>,<TESTER_EMAIL_2>`                                                 |

4. Trigger the first manual deploy from the Render dashboard only after Neon migrations (`0001`–`0006`) and Brevo tracking settings are complete.

## 4. Backup Cadence

- Neon Free provides a **6-hour PITR** window only.
- Take encrypted periodic `pg_dump --format=custom --schema=app` snapshots using the owner/migrator direct endpoint and store them securely offline (never inside the repository).
