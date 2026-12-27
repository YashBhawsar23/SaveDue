# Stage 19 — Authentication, Private-Beta Gating and Proxy Tradeoff

## 1. Authentication Safeguards Preserved

- Better Auth session cookies (`HttpOnly`, `SameSite=Lax`, `Secure` in production) with single-origin serving (`APP_PUBLIC_ORIGIN === API_PUBLIC_ORIGIN`).
- `scrypt` hashing bounded by `AUTH_HASH_CONCURRENCY_MAX=2` and `AUTH_HASH_QUEUE_MAX=4` to prevent OOM DoS on `512 MB` RAM.
- Session-generation fencing and cache isolation verified across Stages `06`–`18`.
- `BETA_ALLOWLIST_ENABLED=true` in `render.yaml` enforces lowercase exact-match signup gating against `BETA_ALLOWED_EMAILS`. Integration coverage lives in `apps/api/src/beta-access.integration.test.ts`.
- Read-only owner administration (`OWNER_ADMIN_ENABLED`) defaults to `false` in `render.yaml` until the owner registers and sets `OWNER_USER_ID` + `OWNER_EXPECTED_EMAIL` + `DATABASE_OWNER_URL`.

## 2. Explicit `AUTH_TRUST_PROXY=false` Tradeoff on Render Free

- `apps/api/src/config.ts` intentionally fails closed: setting `AUTH_TRUST_PROXY=true` **requires** explicit verified IP/CIDR entries in `TRUSTED_PROXY_CIDRS` so untrusted clients cannot spoof `X-Forwarded-For` to bypass rate limits.
- Because Render Free does not publish a minimal static single-hop ingress CIDR list pinned in the blueprint, `render.yaml` keeps `AUTH_TRUST_PROXY="false"`.
- **Tradeoff:** Rate-limit buckets keyed by client IP will see the Render proxy socket IP across users behind the same ingress node. This is acceptable for a small, invite-only private beta (low user count, strict allowlist). Before unrestricted public launch, verify exact upstream proxy CIDRs (or place Cloudflare in front with authenticated origin pull / documented CIDR pinning) and configure `TRUSTED_PROXY_CIDRS`.

## 3. Legal & Privacy Transparency Routes

Lazily loaded, theme-aligned pages added in `apps/web/src/pages/LegalPages.tsx`:

- `/privacy` — discloses stored account/library data, server-side processing (explicitly states **not** E2EE or anonymous), read-only owner directory limits, Render/Neon/Brevo/optional-Groq processors, strictly necessary session cookies, and deletion/retention behavior.
- `/terms` — private-beta terms, free-tier no-SLA disclaimer, acceptable use, content ownership, and termination/deletion.
- `/contact` — operator contact placeholders and warning never to email passwords/tokens/API keys.

No invented entity names, street addresses, or emails are shipped; explicit placeholders (`[LEGAL_ENTITY_OR_OPERATOR_NAME]`, `[JURISDICTION]`, `[OWNER_CONTACT_EMAIL]`) mark fields requiring operator input before public launch.
