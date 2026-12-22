# Stage 03 — Preflight Assessment

- **Date:** 2026-12-21
- **Project:** `F:\saved-resources` (`saved-resources`, temporary working title)
- **Branch:** `feature-testing` (safely fast-forwarded to approved Stage 02 merge `2e70f24`, feature commit `d0707e6`)
- **Runtimes:** Node.js `v26.15.1` · npm `11.21.3` · PostgreSQL `18.6` (isolated `.local/pgdata` on `127.0.0.1:55432`; system service on `5432` untouched)
- **Baseline Checks:** `npm run check` (`7/7` unit files, `68/68` tests, clean build) and `npm run test:integration` (`2/2` files, `15/15` tests on live PostgreSQL `18.6`) both passed prior to Stage 03 edits.
- **Zero-Cost Constraint:** Mandatory **₹0 (\$0) per month** ceiling established in [`docs/architecture/free-tier-deployment-strategy.md`](../../architecture/free-tier-deployment-strategy.md) (`NFR-COST-001`).
- **Agent Instruction Files:** None present (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, Copilot instructions absent).
- **Candidate Dependencies Evaluated:**
  - `better-auth@1.7.31` (MIT, zero `EBADENGINE` warnings, `0` vulnerabilities)
  - `kysely@0.29.10` (MIT, direct dep aligned with `better-auth` for explicit PostgreSQL `schemaName: "app"`)
  - `@playwright/test@1.66.1` (Apache-2.0, dev-only) & `@axe-core/playwright@4.14.1` (MPL-2.0, dev-only)
  - Zero new frontend runtime dependencies (`apps/web` uses React 19 + tiny History API router + typed `fetch`).
- **Key Better Auth `1.7.31` Source Findings:**
  - Passwords hashed via `scrypt(N=16384, r=16, p=1, dkLen=64)` (~32 MiB transient memory per hash).
  - Password reset tokens support `verification.storeIdentifier: "hashed"` (SHA-256 + base64url).
  - Email verification tokens are stateless HS256 JWTs (`autoSignInAfterVerification: false` disables replay session creation).
  - Session tokens are stored opaque in `app.sessions.token` while cookies are HMAC-SHA256 signed (`S3-39` documented exception with compensating controls).
