# ADR-0017: Core Application UI, Design System, and User-Scoped Query Cache

## Status

Accepted (Stage 06)

## Context

Stages 03–05 delivered secure authentication, account lifecycle management, resource CRUD, categories, tags, plain-text private notes, and atomic bulk operations. Stage 06 replaces the minimal Stage 03 screens with the core **SaveDue** web application UI while keeping:

- `NFR-COST-001` (₹0/month recurring expenditure),
- `apps/web` free of Zod and server-only packages,
- strict per-user data isolation and zero sensitive browser persistence,
- existing React 19 + Vite + Tailwind CSS v4 + Fastify + PostgreSQL architecture intact.

## Decision

1. **Design tokens via Tailwind v4 `@theme` and `:root` custom properties** (`docs/design/design-system.md`) using an original warm stone + deep forest teal palette, system fonts, and inline stroke SVGs (zero external font/icon CDNs or icon-library dependencies).
2. **Adopt `@tanstack/react-query@5.108.9` (MIT)** strictly wrapped in `UserQueryProvider` keyed by `${userId}:${sessionId}:${sessionGeneration}`, with disposable `QueryClient` instances that cancel in-flight queries and clear cache on unmount, sign-out, account deletion, `401` expiry, same-user re-login, or account switch.
3. **Optional expected-context consistency headers (Stage 06-R / 06-R2)**: authenticated browser clients capture `{ userId, sessionId, generation }` at dispatch time and attach non-secret `x-sr-expected-user-id` and `x-sr-expected-session-id` headers on protected endpoints and on `POST /api/auth/sign-out`. Server `requireVerifiedAuth` and the `/sign-out` pre-dispatch check validate these strictly against the active verified session cookie and reject mismatches with HTTP `409 SESSION_CONTEXT_MISMATCH` before reading/writing private data, revoking a newer session, or forwarding renewal cookies (these headers never grant authentication or authorisation). Combined with `BroadcastChannel("savedue-auth-events")` carrying only non-sensitive lifecycle signals (broadcast on genuine sign-in and confirmed sign-out), strict `401`-only `already_invalid` sign-out semantics, and bounded focus/visibility revalidation.
4. **Extract Zod-free validation helpers** into `@saved-resources/shared/organisation-validation` so client forms share exact Stage 05 limits and Unicode rules without pulling Zod into the browser bundle.
5. **Preserve explicit concurrency, original URLs & honest scope**: all resource/dictionary mutations send `expectedVersion`, preserve drafts/selections on `409` conflicts with non-destructive 3-way recovery, submit validated `originalUrl`, and label loaded-item filters honestly when more cursor pages remain.
6. **Preserve Stage 03 security/a11y invariants**: `transition-none` on all primary navigation links, `sanitizeReturnPath` on all router navigations, `HttpOnly` cookie sessions with zero `localStorage`/`sessionStorage` secrets, plain-text rendering of notes/titles/descriptions, portalled modals with `#root` `inert`, and safe external `http`/`https` links only.

## Consequences

- Clean, calm, responsive desktop/tablet/mobile UI with `123.80 kB` gzipped initial JS (well under the `~150 kB` target).
- Zero risk of cross-account stale cache leakage in single-browser account switching.
- Only one new runtime dependency (`@tanstack/react-query@5.108.9`, MIT).
- Server-side search/filtering, webpage extraction, AI enrichment, and reminders remain deferred to later stages.
