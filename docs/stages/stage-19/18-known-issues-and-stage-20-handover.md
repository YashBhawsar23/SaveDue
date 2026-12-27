# Stage 19 — Known Issues, Limitations and Stage 20 Handover

## 1. Readiness Classification

**`READY FOR FINAL STAGE 19 APPROVAL`** (all Stage 19, Stage 19-R, and Stage 19-R2 local verification gates complete; **Gate C live cloud configuration and verification await explicit authorization**).

## 2. Known Limitations & Accepted Tradeoffs (Private Beta)

| ID        | Limitation                                                    | Impact                                                                                                                              | Mitigation / Target                                                                                                                                                                             |
| --------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `S19-L01` | Render Free Linux `512 MB` cgroup RSS not yet measured live   | Local Windows lab RSS is a test-mode simulation only                                                                                | Measure real Linux cgroup RSS via `GET /internal/ops/metrics` immediately after Gate C deploy                                                                                                   |
| `S19-L02` | `AUTH_TRUST_PROXY=false` in `render.yaml`                     | Behind Render proxy, IP rate-limit buckets share the proxy socket IP across users                                                   | Acceptable for small invite-only beta (`BETA_ALLOWLIST_ENABLED=true`); pin verified `TRUSTED_PROXY_CIDRS` before public launch                                                                  |
| `S19-L03` | Legal pages contain operator placeholders                     | `[LEGAL_ENTITY_OR_OPERATOR_NAME]`, `[JURISDICTION]`, `[OWNER_CONTACT_EMAIL]` must be replaced before opening to external beta users | Explicitly flagged in UI badge and `17-owner-setup-checklist.md`                                                                                                                                |
| `S19-L04` | GitHub Free private repos lack Environment required reviewers | Environments alone do not enforce manual reviewer approval on private Free repos                                                    | Compensated via `deploy-approval.yml` + `scripts/verify-deploy-ci.mjs` (`workflow_dispatch` on `main`, `origin/main` ancestry, paginated exact-SHA `ci.yml` check) + Render `autoDeploy: false` |
| `S19-L05` | Neon Free `6-hr` Instant Restore is not a long-term backup    | Multi-day accidental loss cannot be undone from Neon Free alone                                                                     | Schedule periodic off-provider encrypted logical backups via `scripts/db-prod-backup.mjs`                                                                                                       |
| `S19-L06` | Cloud resources not yet configured/deployed                   | Live Neon TLS, Brevo no-domain inbox delivery, Groq ZDR, Cloudflare Cron execution, and Linux `512 MB` RSS remain `NOT VERIFIED`    | Execute Gate C using `17-owner-setup-checklist.md`                                                                                                                                              |
| `S19-L07` | Deferred product stages remain deferred                       | No Stage 14 (data export), Stage 15 (bookmark import), browser extension, or semantic/vector search                                 | Preserve explicit deferral unless separately approved                                                                                                                                           |

## 3. Stage 20 Handover Scope (After Final Stage 19 Approval & Merge)

1. Execute Gate C cloud provisioning and live smoke checklist (`17-owner-setup-checklist.md`).
2. **MANDATORY — Enable & verify Stage 17.1 owner administration (`OWNER_ADMIN_ENABLED=true`, `01b-post-migration-owner-grants.sql`, `/app/owner` restricted directory & ordinary-user denial).**
3. **MANDATORY — Deploy & verify unattended Cloudflare Workers Free Cron scheduler (`infra/cloudflare-scheduler/`).**
4. Record real Linux `512 MB` RSS, cold-start duration, Brevo no-domain inbox deliverability, Neon CU-hour burn (`45–54 CU-hrs/mo` scheduler-only at `0,20,40`; switch to `0,30` fallback if trending high), and Cloudflare Cron dispatch logs.
5. Replace legal operator placeholders and configure public security/support contact email before external beta users access `/privacy`, `/terms`, `/contact`.
6. Keep AI disabled (`AI_PROVIDER=disabled`, `AI_ENRICHMENT_ENABLED=false`) until Groq ZDR and free-tier quotas are verified; then decide whether to enable `AI_PROVIDER=groq`.
7. Run final acceptance sign-off before lifting `BETA_ALLOWLIST_ENABLED`.
