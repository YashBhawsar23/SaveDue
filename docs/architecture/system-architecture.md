# System Architecture

> **Status Notice:** This document describes the **target architecture** alongside currently implemented components. Stages 01–03 are approved and merged (`2804644`); Stage 04 (`app.resources` + `/api/resources`) is implemented locally with Stage 04-R remediation (**pending independent review**). Future capabilities remain labelled **Planned**.

---

## 1. Architectural Style

The system uses a **modular monolith** paired with a **separate background worker** process:

- **Frontend (`apps/web`):** React + TypeScript SPA built with Vite. Communicates exclusively with the Backend API over HTTPS/JSON (with same-origin proxy in local dev).
- **Backend API (`apps/api`):** Fastify + TypeScript REST API responsible for authentication, authorization, input validation, business rules, and persistence.
- **Background Worker (`apps/worker`):** Separate Node.js + TypeScript process responsible for asynchronous, retryable, and resource-bounded work (future job queue, webpage extraction, AI enrichment, reminder dispatch).
- **Shared Package (`packages/shared`):** Minimal shared schemas, constants, and pure validation helpers shared cleanly across workspaces.
- **Persistence (Planned — Stage 02+):** PostgreSQL as primary relational database, full-text search engine, initial durable job queue backing store, and optional `pgvector` store (Stage 16).

## 2. Currently Implemented (Through Stage 04-R) vs. Planned Components

| Component                                                                                     | Current Status                      |
| --------------------------------------------------------------------------------------------- | ----------------------------------- |
| `apps/web` (React + Vite + Tailwind auth & foundation UI)                                     | **Implemented (Stages 01–03)**      |
| `apps/api` (Fastify + `/health`, `/ready`, OpenAPI, auth, `/api/resources`)                   | **Implemented (Stage 04-R review)** |
| `apps/worker` (Standalone lifecycle + validated env + bounded smoke mode + graceful shutdown) | **Implemented (Stage 01)**          |
| `packages/shared` (Contracts, URL validation, safe Zod/logging/env helpers)                   | **Implemented (Stage 04-R review)** |
| `packages/database` (`pg` pool, transactions, RLS repos, readiness, migrations `0001`–`0004`) | **Implemented (Stage 04-R review)** |
| Isolated PostgreSQL 18.6 local cluster (`127.0.0.1:55432`) & least-privilege roles            | **Implemented (Stage 02)**          |
| Authentication & session management (Better Auth `1.7.31`)                                    | **Approved (Stage 03, `2804644`)**  |
| Core resource CRUD & RLS (`app.resources`, save-first, zero outbound fetch)                   | **Implemented (Stage 04-R review)** |
| Durable PostgreSQL job queue                                                                  | Planned (Stage 08)                  |
| Safe webpage extraction (LinkeDOM + Readability)                                              | Planned (Stage 09)                  |
| Provider-independent AI enrichment adapter                                                    | Planned (Stage 10)                  |
| Reminder scheduler & email delivery adapter                                                   | Planned (Stage 11–12)               |
| Browser extension (Manifest V3)                                                               | Planned (Stage 15)                  |

## 3. High-Level System Architecture (Planned Target)

```mermaid
flowchart TB
  subgraph Client["User Devices (Untrusted Network)"]
    Browser["Web Browser (apps/web)"]
    Ext["Browser Extension (Planned - Stage 15)"]
  end

  subgraph App["Application Boundary (Trusted Internal Runtime)"]
    API["Backend API (apps/api - Fastify)"]
    Worker["Background Worker (apps/worker - Node.js)"]
  end

  subgraph Data["Persistence Boundary"]
    PG[("PostgreSQL (Planned - Stage 02+)\nRelational Data, FTS, Job Queue")]
  end

  subgraph External["External Services (Untrusted / Failure-Prone)"]
    Target["Public Target Webpages (Planned - Stage 09)"]
    AI["AI Provider Adapter (Planned - Stage 10)"]
    Email["Email Provider Adapter (Planned - Stage 12)"]
  end

  Browser -->|"HTTPS REST/JSON"| API
  Ext -->|"HTTPS REST/JSON (user-authorised)"| API
  API -->|"Least-privilege SQL"| PG
  Worker -->|"Job claims & updates (Planned - Stage 08)"| PG
  Worker -->|"SSRF-guarded HTTP GET"| Target
  Worker -->|"Sanitised content only (no private notes)"| AI
  Worker -->|"Idempotent transactional email"| Email
```

## 4. Future Key Sequences

### 4.1 Save-First Link Saving Sequence (Planned — Stages 04 & 08)

Saving a link never blocks on webpage extraction or AI availability.

```mermaid
sequenceDiagram
  actor User
  participant Web as apps/web
  participant API as apps/api
  participant DB as PostgreSQL (Planned)
  participant Worker as apps/worker

  User->>Web: Paste URL (+ optional note/reminder)
  Web->>API: POST /api/resources (authenticated)
  API->>API: Validate URL & session, enforce user scope
  API->>DB: Transaction: insert resource + enqueue extraction job
  DB-->>API: Committed (processing_status = pending)
  API-->>Web: 201 Created (returns resource immediately)
  Web-->>User: Resource visible right away

  Note over Worker,DB: Asynchronous processing (decoupled from save latency)
  Worker->>DB: Claim pending job (lease + heartbeat)
  Worker-->>DB: Record progress & results
```

### 4.2 Webpage Extraction and AI Enrichment Sequence (Planned — Stages 09 & 10)

```mermaid
sequenceDiagram
  participant Worker as apps/worker
  participant Guard as SSRF & Limit Guard
  participant Site as Public Webpage
  participant Parser as LinkeDOM + Readability
  participant AI as AI Provider Adapter
  participant DB as PostgreSQL (Planned)

  Worker->>DB: Claim extraction/enrichment job
  Worker->>Guard: Validate URL, DNS resolution & IP policy
  Guard-->>Worker: Safe public target confirmed (or reject)
  Worker->>Site: HTTP GET (timeout, max bytes, re-check redirects)
  Site-->>Worker: HTML response (untrusted input)
  Worker->>Parser: Parse & extract metadata + readable text
  Parser-->>Worker: Sanitised plain-text excerpt

  alt AI enabled & available
    Worker->>AI: Prompt (untrusted excerpt + user category names; NO private notes)
    AI-->>Worker: Structured JSON response (untrusted)
    Worker->>Worker: Validate output with strict Zod schema
    Worker->>DB: Save AI-labelled fields (never overwrite user-authored fields)
  else AI disabled / unavailable / failed
    Worker->>DB: Keep extracted metadata; record AI status for retry or manual edit
  end
```

### 4.3 Reminder Scheduling and Notification Sequence (Planned — Stages 11 & 12)

```mermaid
sequenceDiagram
  participant Worker as apps/worker
  participant DB as PostgreSQL (Planned)
  participant Email as Email Provider Adapter
  participant Web as apps/web

  Worker->>DB: Poll due reminders (UTC <= now, unclaimed)
  DB-->>Worker: Claimed due reminders (idempotency key)
  Worker->>DB: Insert in-app notification row
  alt User enabled email reminders
    Worker->>Email: Send reminder email (idempotency key)
    alt Delivery succeeds
      Email-->>Worker: Accepted
      Worker->>DB: Mark delivery sent
    else Transient failure
      Email-->>Worker: Error / timeout
      Worker->>DB: Schedule bounded backoff retry
    end
  end
  Web->>DB: User reads / snoozes / completes notification via API
```

## 5. Security Trust Boundaries (Planned Target)

```mermaid
flowchart LR
  TB1["TB1: Public Internet\n(Browsers, Extensions, Attackers)"]
  TB2["TB2: Application API\n(Auth, AuthZ, Validation, Rate Limits)"]
  TB3["TB3: Persistence Layer\n(PostgreSQL + Least-Privilege Roles / RLS)"]
  TB4["TB4: Background Worker\n(Job Isolation, Timeouts, Resource Caps)"]
  TB5["TB5: Untrusted External Origin\n(User-Submitted URLs, HTML, Redirects)"]
  TB6["TB6: Third-Party SaaS APIs\n(AI Providers, Email Providers)"]

  TB1 -->|"TLS, Origin/CSRF checks, Session"| TB2
  TB2 -->|"Parameterised SQL, user_id scope"| TB3
  TB4 -->|"Leased job claims, scoped updates"| TB3
  TB4 -->|"SSRF guard, no internal net, size/time cap"| TB5
  TB4 -->|"Minimised payload, schema validation"| TB6
```

## 6. Key Architectural Principles and Boundaries

### 6.1 Authentication and Resource Ownership Boundaries (Planned — Stage 03)

- Sessions are verified server-side on every protected endpoint.
- Every query, mutation, background job, and export is scoped explicitly to the authenticated `user_id`.
- PostgreSQL Row-Level Security (RLS) will be evaluated in Stages 02–03 as defence-in-depth alongside explicit application-layer checks.
- Cross-account requests must return uniform `404`/`403` responses without revealing whether another user's resource exists.

### 6.2 Error Propagation

- Internal exceptions, stack traces, database errors, and environment details are logged structurally with a correlation `requestId` on the server and **never** returned to clients in production.
- Stage 01 `apps/api` establishes a global error handler returning sanitised `{ error: { code, message }, requestId }` payloads for unexpected failures and `404` for unknown routes.

### 6.3 Failure Isolation

- Webpage extraction, AI calls, and email sends execute **outside** the HTTP request path inside `apps/worker` with explicit timeouts, byte caps, and bounded retries.
- Frontend continues operating cleanly when AI or email providers are offline.

### 6.4 Deployment Boundaries, Zero-Cost Constraint & Scaling Strategy

- **Mandatory zero-cost constraint (`NFR-COST-001`):** Recurring infrastructure and third-party services must remain at **₹0 (\$0) per month** using exclusively free, open-source software and genuinely free-tier services. See [`docs/architecture/free-tier-deployment-strategy.md`](free-tier-deployment-strategy.md).
- **Resource target:** Design backend runtime components for approximately **512 MB of RAM**, bounded PostgreSQL connection pools, limited concurrency, strict payload caps, and no durable reliance on local container filesystems.
- **Local dev (Stage 02):** Three local processes (`web` on `:5173`, `api` on `:3001`, `worker` smoke run) plus isolated local PostgreSQL `18.6` (`127.0.0.1:55432`) with no external paid dependencies.
- **Future background processing (Stage 08+):** Preserve logical separation between `apps/api` and `apps/worker`. Stage 08 implements `app.background_jobs` in PostgreSQL with `FOR UPDATE SKIP LOCKED`, fenced expiring leases, retries, dead-letter visibility, and a bounded `batch` execution CLI (`npm run worker:batch`) ready for a future authenticated free scheduled trigger (hosted scheduler deferred and unverified).
- **Early production (Stage 19+):** Preliminary free-tier candidates include Render Free (lightweight Node.js API), Cloudflare Pages (static frontend), Neon Free or another durable free-tier PostgreSQL provider (**never** an expiring free DB as primary storage), and GitHub Actions CI. All candidate providers remain unverified until Stage 19.
- **Horizontal scaling path:** Modular monolith design allows moving to scaled hosting later only with explicit owner approval. Separate Redis/queue infrastructure or microservices are excluded unless future approved requirements justify them.

### 6.5 Observability Strategy

- **Stage 01:** Structured JSON logs (`pino` via Fastify in `apps/api`, structured JSON logger in `apps/worker`), request IDs, explicit shutdown logs.
- **Future (Stage 19):** OpenTelemetry-compatible tracing, latency/error/queue-depth metrics, alert thresholds, and verified log-scrubbing policies.
