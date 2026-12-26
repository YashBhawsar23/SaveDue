# Stage 17 — Preflight and Audit Scope

**Date:** 2026-12-26
**Product:** SaveDue (`saved-resources`, internal package identifier)
**Repository:** `F:\saved-resources` (`https://github.com/YashBhawsar23/SaveDue`)
**Branch / Baseline:** `feature-testing` fast-forwarded cleanly to approved `origin/main` **`a5b5bf0`** (PR #15, Stage 16 feature commit `973ee64`)
**Runtime:** Node.js `26.15.1` · npm `11.21.3` · PostgreSQL `18.6` (isolated local instance `127.0.0.1:55432`) · Playwright Chromium

## 1. Preserved Constraints & Exclusions

- **`NFR-COST-001`:** `₹0 / $0` recurring infrastructure cost; zero paid security tools, WAFs, CAPTCHAs, or credit-card-dependent services.
- **Historical migrations `0001`–`0014`:** Preserved byte-for-byte. One additive, reversible security-hardening migration ([`0015_stage17_security_hardening.sql`](file:///F:/saved-resources/packages/database/migrations/0015_stage17_security_hardening.sql)) was introduced strictly to fix confirmed `SECURITY DEFINER` defects (`SEC-S17-001`–`004`), without altering `app.foundation_metadata.stage_version`.
- **Deferred features (remain out of scope):** Stage 14 (bookmark import / user-facing export), Stage 15 (browser extension), and semantic search / `pgvector` / embeddings / persisted smart collections.
- **Pre-existing uncommitted private-beta files:** Preserved intact (`.env.example`, `apps/api/src/{app,config,email,index}.ts`, `apps/api/src/{beta-access.integration.test,private-beta.test,static-web}.ts`, `apps/web/vite.config.ts`, `package.json`, `scripts/review-archive.mjs` `private-beta` hunk, `scripts/{db-migrate-prod,measure-prod-memory}.mjs`, `docs/deployment/`, `render.yaml`).

## 2. Authoritative Reference Standards (Checked 2026-12-26)

| Standard / Source      | Version / Status                                                                                       | Applicability to SaveDue                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OWASP ASVS             | `5.0` (released May 30, 2025)                                                                          | Guiding baseline for auth, sessions, access control, validation, SSRF, and crypto controls (partial L1/L2 alignment; full formal certification NOT claimed). |
| OWASP Top 10           | `2025` (Nov/Dec 2025)                                                                                  | Risk taxonomy (A01 Broken Access Control incl. SSRF, A02 Security Misconfiguration, A03 Software Supply Chain Failures, A04–A10).                            |
| India DPDP Act & Rules | DPDP Act, 2023 & DPDP Rules, 2025 (`G.S.R. 846(E)`, Nov 2025; 18-month enforcement runway to May 2027) | Notice, consent, erasure, grievance contact, and breach notification obligations (owner/legal review still required before public launch).                   |
| Better Auth            | `1.7.31`                                                                                               | Cookie attributes (`HttpOnly`, `SameSite`, `Secure`), CSRF/Origin checks, `cookieCache: false` immediate revocation.                                         |
| GroqCloud Policies     | Official Docs / DPA / Trust Center                                                                     | No model training on customer data; up to 30-day abuse-monitoring logs unless strict ZDR enabled in Groq Console.                                            |
| Resend / Brevo Privacy | Official Documentation                                                                                 | Transactional email transport data retention (Resend 30-day logs; Brevo HTTPS API `api.brevo.com`).                                                          |

## 3. Audit Methodology

Four independent, adversarial, read-only source audits were conducted directly against live code (never relying solely on prior documentation):

1. **Track A — Auth, Sessions, API Input, Abuse Prevention & Rate Limiting** (`apps/api/src/*`, `packages/shared/src/*`, Better Auth `1.7.31` internals).
2. **Track B — PostgreSQL Schema, RLS, Roles, `SECURITY DEFINER` RPCs & Multi-Tenant Repositories** (`migrations/0001–0014`, `packages/database/src/*`, `scripts/db-*.mjs`).
3. **Track C — Extraction/SSRF, AI Enrichment, Worker/Queue, Reminders, Notifications & Email** (`apps/worker/src/*`, `apps/api/src/{enrichment,reminders,notifications}-routes.ts`, `packages/database/src/{extractions,enrichments,reminders,notifications,jobs}-repo.ts`).
4. **Track D — Browser Security, CSP, Supply Chain, Secrets/History & Privacy/Legal Readiness** (`apps/web/src/**/*`, `apps/web/dist/*`, `.env*.example`, `package-lock.json`, `git log`, `docs/`).

Control statuses use strictly: `PASS`, `FAIL`, `PARTIAL`, `NOT VERIFIED`, `NOT APPLICABLE`.
