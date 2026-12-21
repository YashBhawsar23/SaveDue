# ADR-0010: Secure Webpage Extraction Strategy

- **Status:** Proposed (deferred to Stage 09)
- **Date:** 2026-12-21

## Context

Users submit arbitrary external URLs that may point to slow servers, huge files, malicious HTML, internal IP addresses, cloud metadata endpoints, or redirect chains.

## Requirements

- Extract metadata and readable text safely without wasting RAM/CPU on headless browsers (`FR-AI-002`, `FR-AI-003`).
- Defend against SSRF, DNS rebinding, unsafe redirects, decompression bombs, and XSS (`TH-04`–`TH-08`, `TH-16`).
- Provide clean manual fallback for inaccessible, paywalled, or JS-only pages.

## Alternatives Considered

1. **Server-side headless browser (Playwright/Puppeteer) for every link:** High memory/CPU footprint, larger attack surface, slower execution, and unnecessary complexity for most readable articles.
2. **Lightweight HTTP retrieval + LinkeDOM + Mozilla Readability (in worker):** Fast, low-memory, deterministic parsing with explicit SSRF, redirect, byte, and timeout guards.

## Decision

Propose **native/guarded HTTP retrieval + LinkeDOM + Mozilla Readability** inside `apps/worker` for Stage 09, combined with strict SSRF IP-pinning, manual redirect re-validation, content-type checks, byte caps, and timeouts. Defer installing these packages until Stage 09.

## Rationale

Covers the majority of public articles and web pages safely and cheaply; authenticated/heavily scripted pages rely on manual entry or future explicit user-authorised extraction via the Stage 15 browser extension.

## Advantages

- Dramatically lower attack surface and compute cost than running headless Chromium server-side.
- Clear separation between untrusted parsing and the HTTP API.

## Trade-offs

- Some client-side-rendered SPAs or bot-protected sites cannot be extracted server-side and fall back gracefully to manual entry.

## Consequences

No webpage fetching or HTML parsing dependencies exist in Stage 01.

## Reconsideration Triggers

Measured extraction failure rate on high-value public pages justifying an isolated, separately budgeted rendering sandbox.
