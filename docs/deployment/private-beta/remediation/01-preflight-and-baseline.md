# 01 — Preflight and Baseline

## 1. Repository and Branch Baseline

- **Project:** SaveDue (`saved-resources`)
- **Repository:** `F:\saved-resources`
- **Remote:** `https://github.com/YashBhawsar23/SaveDue.git`
- **Working branch:** `feature-testing`
- **Baseline commit:** `9000965` (PR #7 merge of approved Stage 07 commit `3e7cdbe` onto `origin/main`)
- **Synchronisation action:** `feature-testing` fast-forwarded (`git merge --ff-only origin/main`) to `9000965` before applying changes.
- **Preserved assessment artefacts:** All 11 pre-existing read-only assessment documents under `docs/deployment/private-beta/` (`01-current-deployment-readiness.md` through `11-final-readiness-recommendation.md`) were retained unchanged.
- **Preserved migrations:** Migrations `0001_foundation_schema.sql` through `0006_resource_search.sql` remain unmodified byte-for-byte.

## 2. Local Runtime and Tooling

| Component                | Verified Version / State                                        |
| ------------------------ | --------------------------------------------------------------- |
| Node.js                  | `v26.15.1`                                                      |
| npm                      | `11.21.3`                                                       |
| PostgreSQL (local)       | `18.6` (`127.0.0.1:55432`, isolated via `scripts/pg-local.mjs`) |
| `pg_dump` / `pg_restore` | `C:\Program Files\PostgreSQL\18\bin\` (PostgreSQL `18.6`)       |
| System PostgreSQL        | Port `5432` untouched                                           |
| `pg` driver              | `8.23.1`                                                        |

## 3. Live Official Provider Check Notes (2026-12-25)

- **Render Free:** Single Node.js web service (512 MB RAM, 750 hrs/mo, 15-min idle spin-down, no card, default port `10000` via `PORT`). Default Node.js version for new services (on/after Dec 21, 2026) is `26.15.1`; honours `NODE_VERSION`, `.nvmrc`, and `engines.node`. Render does **not** publish static inbound load-balancer CIDRs, so `AUTH_TRUST_PROXY` remains `false` (no wildcard `trustProxy: true`).
- **Neon Free:** PostgreSQL 18, 1 GB storage, 100 CU-hrs/mo, 6-hour PITR, `sslmode=verify-full&channel_binding=require`. Roles created via Neon Console/CLI/API join `neon_superuser` (`BYPASSRLS`); custom least-privilege roles must be created via raw SQL.
- **Brevo Free:** HTTPS transactional API `POST https://api.brevo.com/v3/smtp/email` (300 emails/day, no custom domain required). Click/open tracking cannot be disabled per request via API and must be disabled globally in the Brevo dashboard (`Transactional > Settings > Tracking`). Supports `X-Sib-Sandbox: drop` for dry-run checks. Plain-text `textContent` avoids HTML open-tracking pixels.

## 4. `pg@8.23.1` / `pg-connection-string` TLS Parsing Baseline

Checked directly against the installed `pg@8.23.1` dependency:

- `?sslmode=no-verify` parses to `{ rejectUnauthorized: false }` (unsafe).
- `?sslmode=disable` parses to `false` (unsafe).
- `?sslmode=require` parses to `{}` with a deprecation warning regarding libpq semantics in `pg` v9.0.0.
- `?sslmode=verify-full` parses to `{}` — passing explicit `{ rejectUnauthorized: true, minVersion: "TLSv1.2" }` enforces certificate & hostname verification regardless of driver version changes.

## 5. Scope and Hard Stop Boundaries

- **Authorised scope:** Local implementation and verification of `DEPLOY-01` through `DEPLOY-10` only.
- **Zero-cost constraint (`NFR-COST-001`):** ₹0 / \$0 recurring monthly expenditure; zero new runtime dependencies added; `package-lock.json` unchanged.
- **Not performed:** No Render deployment, no Neon database provisioning or cloud migration, no Brevo account/key creation, no Git commit/push/merge, no Stage 08 work.
