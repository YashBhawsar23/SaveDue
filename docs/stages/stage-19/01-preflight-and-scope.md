# Stage 19 — Preflight and Scope

## 1. Baseline

| Field                              | Value                                                                 |
| ---------------------------------- | --------------------------------------------------------------------- |
| Repository                         | `F:\saved-resources` (`https://github.com/YashBhawsar23/SaveDue.git`) |
| Working branch                     | `feature-testing`                                                     |
| Approved `origin/main` baseline    | `3ea9a07e6aeb82d64b9ac57e926fd837a2459084` (`3ea9a07`, PR #18)        |
| Stage 18 feature commit            | `8d25a54`                                                             |
| Database migrations (unchanged)    | `0001`–`0018` (byte-for-byte preserved)                               |
| Stage 18 snapshot verification     | 56 test files, 400 passing tests                                      |
| Runtime                            | Node.js `26.15.1` (`.nvmrc`) / PostgreSQL `18.6` (isolated local lab) |
| Target monthly infrastructure cost | `$0` / `₹0` (`NFR-COST-001`, mandatory)                               |

## 2. Gate Structure

- **Gate A (in scope — local preparation):** Reconcile deployment blueprints, implement bounded HTTP worker dispatch and aggregate ops metrics, add honest legal/contact pages, harden CI/CD workflows, update managed-PostgreSQL 4-role SQL scripts for `0001`–`0018`, implement encrypted backup/restore verification drill, measure production-mode RSS and active worker/parser memory on the isolated local PostgreSQL cluster, verify unit/integration/E2E/a11y/migration/audit checks, and produce Stage 19 documentation.
- **Gate B (in scope — independent review package):** Build and verify `F:\saved-resources-stage-19-review.zip` with `scripts/review-archive.mjs`.
- **Gate C (out of scope — requires owner accounts & explicit approval):** Provisioning Render/Neon/Brevo/Groq/scheduler accounts, setting live secrets, running `db-migrate-prod.mjs` against Neon, deploying to Render, running live TLS/DNS/deliverability/RSS measurements on Linux 512 MB. All Gate C items are explicitly labelled `NOT VERIFIED`.

## 3. Non-Negotiable Constraints

1. **Zero-cost mandate (`NFR-COST-001`):** No paid hosting, paid database, paid email, paid AI, paid monitoring, paid domains, trial credits that auto-bill, or keep-alive evasion.
2. **Memory budget:** Backend + spawned worker must fit within Render Free's `512 MB` RAM ceiling. Zero production Chromium, Playwright, Puppeteer, JSDOM, or Redis.
3. **Preserved history:** Migrations `0001`–`0018`, Stages `01`–`18` functionality, Stage 18 auth-page styling, and existing pre-existing private-beta preparation files (`static-web.ts`, `private-beta.test.ts`, `beta-access.integration.test.ts`, `db-migrate-prod.mjs`, `email.ts`, `render.yaml`) are preserved and reconciled rather than overwritten.
4. **Zero new runtime dependencies:** `package-lock.json` remains unchanged.
5. **No scope creep:** No Stage 14 (data export), Stage 15 (bookmark import), browser extension, vector embeddings, or subscriptions. No git commit, push, merge, or deployment during Gate A/B.
6. **Honest privacy and legal copy:** No invented legal entity, address, phone, or email. Legal pages use explicit operator placeholders (`[LEGAL_ENTITY_OR_OPERATOR_NAME]`, `[JURISDICTION]`, `[OWNER_CONTACT_EMAIL]`) and state plainly that SaveDue is **not** end-to-end encrypted or anonymous.
