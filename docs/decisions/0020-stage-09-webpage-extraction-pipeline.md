# ADR-0020: Stage 09 Secure Webpage Extraction Pipeline

- **Status:** Accepted (Stage 09)
- **Date:** 2026-12-25
- **Related:** ADR-0010, ADR-0019, `NFR-COST-001`

## Context

Stage 09 implements asynchronous webpage retrieval, metadata extraction, and readable-text parsing for saved SaveDue links using the Stage 08 PostgreSQL-backed durable job queue. It must defend against SSRF, DNS rebinding, unsafe redirects, decompression bombs, XSS, parser CPU/memory exhaustion, and sensitive URL leakage while operating within ₹0 / \$0 recurring infrastructure cost (`NFR-COST-001`) and a ~512 MB RAM backend target.

## Decision

1. **Transport:** Implement a dedicated native `node:http`/`node:https` retriever (`apps/worker/src/extraction/fetcher.ts`) with:
   - Default-deny global-unicast IPv4/IPv6 validation (`ip-policy.ts`, including RFC 9637 `3fff::/20`).
   - Single bounded DNS lookup per hop validating **every** returned A/AAAA record (fail closed on mixed public/private results).
   - IP pinning via custom `lookup` callback + `agent: false` (zero second DNS lookup, zero connection reuse, zero env-proxy bypass).
   - Original hostname preserved for `Host`, TLS SNI, and strict TLS verification (`rejectUnauthorized: true`, `minVersion: "TLSv1.2"`).
   - Connected peer verification (`socket.remoteAddress`) on `connect`, `secureConnect`, and response.
   - Manual redirect handling (max 3 hops, shared deadline, HTTPS→HTTP downgrade blocked, full eligibility & privacy re-validation).
   - Strict limits: `2s` DNS, `3s` connect, `5s` first-byte, `15s` total network, `16 KiB` headers, `1 MiB` default / `2 MiB` hard max body, `identity` encoding only, `text/html` & `application/xhtml+xml` only.
2. **Parsing:** Add `linkedom@0.18.15` (ISC) and `@mozilla/readability@0.6.0` (Apache-2.0) to `@saved-resources/worker` only, with top-level npm override `"htmlparser2": "^12.0.0"` to eliminate 3 high-severity transitive `domutils <= 4.0.2` advisories. Parse inside a single-pass DOM inside a memory-bounded `node:worker_threads` worker (`maxOldGenerationSizeMb: 96`, `3s` termination timeout, `AbortSignal` cancellation).
3. **Persistence & Privileges:** Add strictly additive migration `0009_webpage_extraction.sql` introducing `app.resource_extractions` with `ENABLE`/`FORCE ROW LEVEL SECURITY` and zero `SECURITY DEFINER` functions. Keep `app.resources` user-authored fields completely separate and untouched. App roles cannot forge `extracted_*` columns; worker roles receive column-restricted `SELECT (id, user_id, normalised_url)` on `app.resources` scoped to actively leased running `resource.extract` jobs only.
4. **Save-First & Privacy:** Zero outbound requests during `POST /api/resources`. Query-bearing URLs stay `not_requested` (`QUERY_CONSENT_REQUIRED`) until explicit owner confirmation via a privacy modal. Recognisably sensitive auth/recovery/signed-access URLs are never extracted.

## Consequences

- Zero Chromium/Playwright/JSDOM production dependencies; zero paid APIs or external brokers.
- JavaScript-rendered SPAs, login walls, PDFs, and bot-protected pages gracefully fall back to manual editing.
- `npm audit` reports 0 vulnerabilities across all workspaces.
