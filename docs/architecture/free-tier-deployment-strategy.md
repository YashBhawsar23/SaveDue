# Free-Tier and Zero-Cost Deployment Strategy

> **Status:** Project-wide architectural constraint established prior to Stage 03 implementation.
> **Budget ceiling:** **₹0 (\$0) per month** for recurring infrastructure and third-party services.
> **Verification status:** All listed third-party cloud providers are **preliminary candidates only**. No provider accounts have been created, no pricing/terms audits have been finalised for production, and no deployment compatibility has been verified.

---

## 1. Mandatory Zero-Cost Operating Requirement

Saved Resources must be developed, tested, and deployed using exclusively free, open-source software and genuinely free-tier infrastructure services, with a maximum approved recurring expenditure of **₹0 (\$0) per month**.

This constraint applies to every current and future stage and covers:

- Frontend and backend hosting
- Relational databases and connection pooling
- Authentication and identity management
- Background processing and job scheduling
- AI inference and embedding generation
- Webpage extraction
- Transactional email delivery
- Storage and database backups
- Monitoring, logging, and error tracking
- Search
- Third-party APIs and integrations
- Automated testing and CI/CD
- DNS, custom-domain requirements, and deployment-related services

### Prohibited Patterns

- Mandatory paid dependencies or paid-only APIs
- Automatic plan upgrades, metered overages, or paid fallback providers
- Time-limited trials or expiring databases treated as permanent primary architecture
- Creating multiple free accounts to circumvent provider quotas
- Violating provider terms of service, fair-use policies, or commercial-use restrictions

If a required capability cannot be satisfied **securely** within ₹0 (\$0) per month, work must pause on that integration to document the limitation, propose no-cost alternatives, and obtain explicit owner approval before changing any requirement or budget.

---

## 2. Preliminary Infrastructure Provider Candidates

| Concern                        | Preliminary Candidate                                     | Role / Notes                                                                                                      | Verification Status                         |
| ------------------------------ | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Backend API hosting            | **Render Free**                                           | Lightweight stateless Node.js/Fastify service targeting ~512 MB RAM                                               | Preliminary / unverified (Stage 19)         |
| Static frontend hosting        | **Cloudflare Pages**                                      | Optional static Vite SPA delivery (`apps/web/dist`)                                                               | Preliminary / unverified (Stage 19)         |
| Durable PostgreSQL database    | **Neon Free** (or suitable durable free-tier alternative) | Primary relational store, FTS, and future durable job queue; **do not** use expiring free DBs as primary database | Preliminary / unverified (Stage 19)         |
| Authentication                 | **Better Auth** (self-hosted in PostgreSQL)               | Approved in Stage 03 (`2804644`); zero external SaaS cost or per-MAU vendor lock-in                               | Approved (Stage 03, `S3-39` owner-accepted) |
| Scheduled execution / triggers | **Cloudflare Workers Cron Triggers** (or equivalent)      | Authenticated trigger invoking bounded batch worker execution                                                     | Preliminary / unverified (Stage 08)         |
| AI inference                   | **Cloudflare Workers AI** (or other suitable free tier)   | Accessed via provider-independent adapter with strict quotas and privacy minimisation                             | Preliminary / unverified (Stage 10)         |
| Transactional email            | **Resend** (or other suitable free tier)                  | Accessed via provider-independent adapter; local outbox remains approved for Stage 03 dev/testing                 | Preliminary / unverified (Stage 12)         |
| CI/CD & automated testing      | **GitHub Actions**                                        | Existing CI workflow (`ubuntu-latest`, disposable `postgres:18` service, read-only permissions)                   | Active baseline (verify each stage)         |

Before selecting or integrating any external provider in its dedicated stage, verify its current official:

1. Pricing and overage/billing behaviour (no surprise charges or mandatory credit card auto-billing).
2. Free-tier eligibility and fair-use limits.
3. Regional availability and latency relative to target users.
4. Commercial-use terms and service restrictions.
5. Security posture, encryption defaults, and data-residency/privacy policies.
6. Portability and exit path (avoid vendor lock-in).

---

## 3. Provider Eligibility and Commercial-Use Considerations

- Free tiers frequently restrict commercial use, background traffic, sleep behaviour, outbound email volumes, or shared-IP reputation.
- Open-source packages adopted into the repository must use permissive or otherwise compatible licences (reviewed per stage before installation).
- Do not assume a free tier allows indefinite public SaaS traffic without re-checking current provider terms prior to public launch (Stage 19–20).

---

## 4. Current and Anticipated Resource Constraints

Target initial backend compatibility with approximately **512 MB of RAM**, subject to actual runtime measurement once implemented.

Engineering practices required across all stages:

- **Bounded connection pools:** Keep `DATABASE_POOL_MAX` small and account for total connections across concurrent requests and serverless/edge triggers.
- **Parameterised, indexed queries:** Avoid unbounded full-table scans, N+1 loops, and unnecessary large column fetches.
- **Mandatory pagination:** Bound list/search endpoints with explicit page-size caps.
- **Limited processing concurrency:** Cap concurrent outbound fetches, HTML parsing, AI requests, and email dispatches.
- **Request and response size limits:** Enforce strict body limits on API routes and stream/byte caps on webpage downloads.
- **Bounded retries and timeouts:** Apply finite connect/query/HTTP timeouts and capped exponential backoff.
- **Controlled temporary storage:** Avoid accumulating temp files or large in-memory buffers.
- **Retention and cleanup policies:** Periodically prune expired sessions, consumed tokens, rate-limit counters, and aged job records.
- **Lightweight production dependencies:** Browser automation tools (e.g. Playwright) may be used only in dev/CI and must **never** become production backend dependencies.

---

## 5. Known Free-Tier Operational Limitations

- **Service suspension and cold starts:** Free web services may spin down when idle and experience cold-start latency on incoming requests.
- **Process restarts and ephemeral filesystems:** Never store durable user data, authentication state, uploaded files, or production email outboxes on a container's local disk.
- **Expiring databases:** **Render's expiring free PostgreSQL database must not be used as the durable primary database.**
- **Connection exhaustion:** Managed free PostgreSQL tiers typically enforce tight active-connection limits and may suspend idle compute; code must handle transient reconnects and pool exhaustion cleanly.
- **No artificial keep-alive traffic:** Do not generate synthetic ping traffic or otherwise attempt to circumvent provider idle-suspension policies.

---

## 6. Database Hosting and Portability Strategy

- Keep database access portable via standard PostgreSQL, `pg`, and versioned `node-pg-migrate` SQL migrations — avoiding proprietary vendor database SDKs.
- **Local vs. managed provisioning boundary:** Managed free PostgreSQL providers may restrict cluster-level administrative commands (e.g. `CREATE ROLE`, `ALTER DATABASE`, `current_setting('data_directory')`, or superuser bootstrap). Preserve all existing local bootstrap safeguards in `scripts/db-bootstrap-roles.mjs` and `scripts/pg-local.mjs`, and design a **separate**, provider-compatible least-privilege provisioning procedure at the relevant deployment stage (Stage 19).
- Avoid introducing Redis, Elasticsearch, or dedicated queue brokers when PostgreSQL already provides relational storage, full-text search, and future durable job queuing.

---

## 7. Authentication Compatibility

- **Better Auth** (self-hosted in PostgreSQL) is implemented and approved in Stage 03 (`2804644`), keeping identity, session, and credential storage inside our own PostgreSQL database at ₹0 (\$0) per month.
- Stage 04 resource management reuses the exact same PostgreSQL database, connection pool, and API process with bounded per-user quotas (`RESOURCE_QUOTA_PER_USER=1000`), keyset pagination (default `25`, max `100`), and durable PG rate limits — zero new paid services, caches, or external APIs.
- Zero-cost operation must **never** weaken password hashing parameters, session revocation, CSRF/origin validation, cookie security attributes, token protection, rate limiting, or Row-Level Security (RLS).

---

## 8. Future Background-Processing Deployment Strategy (Stage 08+)

Preserve logical separation between API request handling (`apps/api`) and background processing (`apps/worker`). Because always-running dedicated worker services typically require paid hosting, Stage 08+ must support **bounded batch execution** triggered via an approved free mechanism (e.g. Cloudflare Workers Cron Triggers or an equivalent authenticated scheduled trigger).

Required Stage 08+ design properties:

- PostgreSQL-backed durable job table (no in-memory timers or ephemeral queues for durability)
- Authenticated scheduled trigger endpoint/invocation
- Safe concurrent job claiming (`FOR UPDATE SKIP LOCKED` or equivalent)
- Expiring job leases and stale-lease recovery
- Bounded retry count with exponential backoff and dead-letter visibility
- Idempotent processing
- Clean recovery after service suspension, cold starts, or restarts
- Overdue reminder reconciliation on wake-up (Stage 11–12)

The actual durable worker, queue tables, and scheduler are **deferred to Stage 08** and must not be implemented in Stage 03.

---

## 9. AI and Email Provider Independence

### AI (Stage 10+)

- Use a provider-independent adapter so free inference providers can be swapped or disabled without changing core domain logic.
- Enforce per-user quotas, application-wide quotas, request/response token budgets, capped retries/concurrency, appropriate caching, and graceful degradation when quotas are exhausted.
- Exclude private notes, credentials, session tokens, and unrelated personal data from AI prompts by default.
- Do **not** use free AI tiers whose terms permit unacceptable retention, training, or disclosure of sensitive user data.

### Transactional Email (Stage 03 & Stage 12+)

- The local development outbox / disposable in-memory test adapter approach remains approved for Stage 03, with fail-closed production behaviour when no production email transport is configured.
- No domain purchase or external email provider account is required during Stage 03.
- Before selecting a production email provider (Stage 12 / 19), document sender-domain ownership, SPF/DKIM/DMARC DNS verification prerequisites, daily/monthly sending quotas, bounce handling, and deliverability limitations.

---

## 10. Usage Limits and Zero-Spend Safeguards

- Prefer providers offering hard non-billable free quotas or enforceable ₹0 (\$0) spending caps without automatic overages.
- Never configure automatic paid fallback providers.
- Track quota consumption explicitly within PostgreSQL where needed (e.g. future AI request counts, email sends, rate-limit windows).
- Add a mandatory **zero-cost / free-tier feasibility check** to the acceptance criteria of every stage from Stage 03 through Stage 20.

---

## 11. Resource-Exhaustion Behaviour

When a quota, memory ceiling, connection limit, or free-tier cap is reached:

- Defer optional asynchronous work (extraction, AI enrichment) without losing saved user data or durable queued jobs.
- Return clear, sanitised failure responses (e.g. `429` or `503` without internal details).
- Temporarily restrict the exhausted action rather than crashing the process or bypassing rate limits.
- **Never** bypass authentication, weaken password hashing, disable RLS, skip CSRF checks, or expose sensitive data to save resources.

---

## 12. Privacy and Security Considerations

- Free-tier selection must not compromise TLS in transit, secret isolation, least-privilege database access, multi-user data isolation, or minimal logging.
- Avoid sending unnecessary PII to any third-party free service (hosting logs, analytics, AI, or email).
- Keep all real secrets out of Git, logs, review archives, and frontend `VITE_*` variables.

---

## 13. Backup and Recovery Expectations

- Avoid mandatory paid object/file-storage infrastructure unless a concrete product requirement justifies it (and remains within budget).
- Plan **encrypted, restorable PostgreSQL backups** (e.g. scheduled logical backups stored in owner-controlled free storage with tested restore drills) and user-facing portable JSON/CSV exports (Stage 14) prior to public launch (Stage 19).
- Document clearly that immutable backup retention and automated point-in-time recovery capabilities on free database tiers are limited and must be verified before launch.

---

## 14. Future Scaling Strategy

- Maintain the modular monolith architecture so moving from free tiers to dedicated or horizontally scaled hosting later requires configuration and provisioning changes rather than a rewrite.
- Any transition away from ₹0 (\$0) per month requires explicit future project-owner approval backed by measured utilisation data.

---

## 15. Outstanding Provider Validation and Deployment Decisions

The following decisions remain **open and deferred** to their respective stages:

- Final Stage 03 Better Auth version and token/session/rate-limit verification
- Stage 08 durable job queue design and free scheduling trigger selection
- Stage 10 free AI inference provider selection, privacy terms review, and quota policy
- Stage 12 transactional email provider selection and sender-domain verification requirements
- Stage 19 hosting provider validation (Render Free, Cloudflare Pages, Neon Free or alternatives), managed PostgreSQL least-privilege provisioning workflow, backup/restore automation, and free observability options
- Stage 20 public launch readiness, domain/TLS verification, and `SECURITY.md` disclosure contact

## Stage 05 organisation

Stage 05 runs entirely on the existing PostgreSQL and Fastify instances. Bound page size, tag counts and bulk sizes limit work. Monitor storage for large notes and joins. No external service or paid API is needed.
