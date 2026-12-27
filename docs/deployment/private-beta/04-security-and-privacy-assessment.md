# 04 — Security and Privacy Assessment

## Findings Matrix

| ID     | Control Area                      | Severity | Status / Gap                                                                                                        |
| ------ | --------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| SEC-01 | Production email fail-closed      | Critical | **OK (blocks deploy until adapter added):** Refuses `local-outbox`/`memory` when `NODE_ENV=production`              |
| SEC-02 | Open registration / beta abuse    | Critical | **Gap:** `POST /api/auth/sign-up/email` lacks invite/allowlist restriction                                          |
| SEC-03 | Secrets & `.env` handling         | High     | **OK:** `apps/api/src/index.ts` skips `loadRootEnv()` in production; `BETTER_AUTH_SECRET` min 32 chars enforced     |
| SEC-04 | Secure cookies & CSRF             | High     | **OK:** `useSecureCookies: isProduction`, `httpOnly: true`, `sameSite: "lax"`, Origin/Referer checks enabled        |
| SEC-05 | Database least-privilege & RLS    | High     | **Conditional:** Must provision non-superuser `NOBYPASSRLS` role `saved_resources_app` on Neon before migrating     |
| SEC-06 | Proxy IP / rate limiting          | Medium   | **Conditional:** Configure `AUTH_TRUST_PROXY` + `TRUSTED_PROXY_CIDRS` accurately for Render's proxy                 |
| SEC-07 | API docs & dev endpoints          | Low      | **OK:** `API_DOCS_ENABLED` defaults to `false` in production; test/dev auth endpoints disabled via Better Auth      |
| SEC-08 | Private notes & `?q=` log privacy | Medium   | **Partial:** Fastify strips query strings & omits note bodies in list JSON; **hosting proxy logs may record `?q=`** |
| SEC-09 | HTTP security headers             | Low      | **Gap:** `app.ts` sets `nosniff` + `DENY`, lacks `Referrer-Policy`, `HSTS`, and CSP response headers                |
| SEC-10 | Error sanitisation                | Low      | **OK:** Better Auth logs mapped to static event codes; raw PG details/emails/tokens suppressed                      |
| SEC-11 | Account deletion & session revoke | Low      | **OK:** Password-confirmed transactional deletion cascades resources/notes/tags/categories/sessions                 |
| SEC-12 | Backup encryption & storage       | Medium   | **Gap:** No automated encrypted off-provider backup configured yet (Neon Free PITR is only 6 hours)                 |
| SEC-13 | `S3-39` session-token exception   | Low      | Formally accepted by project owner (2026-12-22); HMAC-SHA256 signed cookies, opaque DB tokens, never in JSON        |

## Required Residual-Risk Disclosure for Private-Beta Testers

1. **Hosting access logs:** Even though Fastify does not log `?q=`, Render's edge/HTTP access logs may record full request URLs including search query strings. Advise testers not to place passwords or highly sensitive secrets in search terms.
2. **Browser history:** JavaScript cannot erase prior `/app?q=...` entries from a browser's own disk history; `__srScope` prevents cross-session reuse in-app.
3. **Database backups:** Free-tier database history is short (6 hours on Neon Free). Periodic manual encrypted `pg_dump` backups are required if testers store data they cannot lose.
