# 03 — Recommended Deployment Architecture

## Recommended Option: Single-Origin Modular Monolith (Least Complex & Most Secure)

```text
Browser (HTTPS)
   │
   ▼
Render Free Web Service (Single Public Origin: https://<app>.onrender.com)
   ├── Fastify API (`apps/api/dist/index.js`)
   │     ├── `/api/*`  → REST API + Better Auth (`Secure`, `HttpOnly`, `SameSite=Lax`)
   │     ├── `/health` & `/ready` → liveness / DB schema readiness (`stage-07`)
   │     └── `/*`      → static `apps/web/dist` + `index.html` SPA fallback (remediation `DEPLOY-04`)
   ├── HTTPS outbound → Brevo Free API (beta email verification / password reset)
   └── TLS `pg.Pool` (`max: 5–10`) → Neon Free PostgreSQL 18 (non-superuser `saved_resources_app`, FORCE RLS)
```

### Why Single-Origin Beats Split Hosting for Private Beta

| Concern                | Single-Origin (Render Free + Neon Free)               | Split Hosting (Cloudflare Pages + Render Free)             |
| ---------------------- | ----------------------------------------------------- | ---------------------------------------------------------- |
| Session cookies        | First-party `SameSite=Lax`, `HttpOnly`, `Secure`      | Cross-site cookies require `SameSite=None` or API proxy    |
| CORS / CSRF            | Zero CORS required; strict same-origin `Origin` check | Must configure cross-origin allowlist & preflight handling |
| Operational complexity | 1 compute service, 1 DB, 1 email provider, 1 deploy   | 2 deploy pipelines, 2 hostnames, proxy debugging overhead  |
| Cost                   | **₹0 / \$0 per month**                                | **₹0 / \$0 per month**                                     |
| Security headers       | Single authoritative Fastify `onSend` header policy   | Split header policies across Pages `_headers` and Fastify  |

### Future Split Option (Stage 19+)

If static asset latency or API cold-start UX matters later, `apps/web/dist` can move unchanged to Cloudflare Pages with zero framework rewrite. The modular-monolith design keeps both options open.

### Key Configuration Choices

- **No Redis, Elasticsearch, or always-on worker:** PostgreSQL handles relational data, sessions, rate limits, and `'simple'` FTS.
- **No artificial keep-alive pings:** Accept Render Free's 15-min idle spin-down (~1 min cold start) and Neon Free's 5-min compute scale-to-zero to remain compliant with provider fair-use policies.
- **Database pool:** Set `DATABASE_POOL_MAX=5` (conservative for 512 MB RAM and Neon Free compute limits).
