# 02 — Implementation Plan (Stage 09)

1. **Dependencies:** Install `linkedom@0.18.15` and `@mozilla/readability@0.6.0` in `@saved-resources/worker` with `htmlparser2@^12.0.0` override (`0` audit vulnerabilities).
2. **Migration `0009_webpage_extraction.sql`:** Strictly additive `app.resource_extractions` table, `ENABLE`/`FORCE RLS`, zero `SECURITY DEFINER`, column-restricted least-privilege grants for app and worker roles, advance `stage_version` to `'stage-09'`.
3. **Shared Contracts (`packages/shared/src/extraction*.ts`):** Browser-safe URL eligibility & privacy classifier, limits, error codes, safe UTF-8/code-point truncation, and Zod schemas.
4. **SSRF-Safe Retriever (`apps/worker/src/extraction/{ip-policy,fetcher}.ts`):** Default-deny global-unicast IPv4/IPv6 validator, bounded DNS, IP pinning, peer verification, strict TLS, manual redirects, byte/header/encoding/content-type/timeout limits.
5. **Isolated Parser (`apps/worker/src/extraction/{parser-worker,parser}.ts`):** Single-pass `linkedom` + Readability inside memory- and time-bounded `node:worker_threads`.
6. **Integration (`extractions-repo.ts`, `resources-repo.ts`, `resources-routes.ts`, `handler.ts`, `worker/src/index.ts`):** Save-first transactional scheduling, manual extract/retry endpoint with query consent & cooldown/quotas, lease-fenced worker lifecycle, bounded `Retry-After`, stale/dead-letter read reconciliation.
7. **Frontend (`ResourceDetailPage.tsx`, `LibraryPage.tsx`, `resources-api.ts`, `response-guards.ts`):** Accessible status badges, plain-text extracted metadata, collapsible text, privacy modal for query-bearing links, bounded smart polling.
8. **Testing, Self-Review, Docs & Archive:** Unit, real PG 18.6 integration, Chromium Playwright + `axe-core` E2E, 5× targeted repeat, performance measurements, ADR-0020, 12 Stage 09 docs, and `F:\saved-resources-stage-09-review.zip`.
