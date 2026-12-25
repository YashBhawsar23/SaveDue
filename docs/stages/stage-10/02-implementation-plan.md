# Stage 10 — Implementation Plan

## 1. Scope

Implement **Stage 10: AI Enrichment and Intelligent Categorisation** satisfying:

- `FR-RESOURCE-010`: Separate user-authored resource fields from AI-generated enrichment; never silently overwrite manual edits.
- `FR-AI-004`: Generate structured summary, likely purpose, suggested categories/tags (matched locally against existing user organisation items), and suggested next actions.
- `FR-AI-005`: Strict Zod schema validation before persistence; explicit AI labelling in UI.
- `FR-AI-006`: Visible enrichment lifecycle status (`disabled`, `not_requested`, `queued`, `processing`, `completed`, `failed`, `quota_limited`).
- `FR-AI-007`: Bounded retries with backoff and clean manual fallback.
- `FR-AI-008` (suggestion portion only): Detect deadline candidates with verbatim evidence requiring explicit user confirmation. **No automatic reminders** (deferred to Stage 11).
- `FR-AI-009`: Provider-independent adapter interface (`disabled`, `groq`, `test-deterministic`).
- `FR-AI-010`: Exclude private notes, credentials, emails, session tokens, internal IDs, and query-bearing URLs from AI payloads by default.
- `NFR-COST-001`: Zero recurring cost (₹0 / \$0 per month).
- `NFR-REL-001`: AI remains strictly optional; application remains fully functional when disabled, rate-limited, or unavailable.

## 2. Explicit Non-Goals (Out of Scope)

- No automatic reminder creation or notification scheduling (Stage 11/12).
- No embeddings, `pgvector`, semantic search, or RAG (Stage 16).
- No paid AI APIs, credit-card-required tiers, Redis, local LLMs, or server-side Chromium.
- No commits, pushes, merges, deployments, or modifications to migrations `0001`–`0010`.

## 3. Planned Workstreams

1. **Provider Evaluation:** Research current zero-cost, privacy-respecting inference options (`03-ai-provider-evaluation.md`).
2. **Shared Contracts (`packages/shared`):**
   - `enrichment.ts`: constants, `AI_LIMITS`, `buildAllowlistedAiInput()`, `hasPotentialSensitiveContent()`, `describeAiErrorCode()`, `normalizeOrganisationCandidate()`, `isDeadlineDateExpired()`.
   - `enrichment-schemas.ts`: strict Zod schemas for AI output, job payloads, API requests/responses, and discriminated suggestion review actions.
3. **Database Layer (`packages/database`):**
   - Additive reversible migration `0011_ai_enrichment.sql` (`app.user_preferences.ai_enrichment_enabled`, `app.resource_enrichments`, `app.ai_usage_ledger`, 3 minimal `SECURITY DEFINER` functions, column-restricted RLS grants, `stage_version = 'stage-10'`).
   - `enrichments-repo.ts`: consent preferences, capacity-bounded job enqueue, suggestion review CAS, worker fenced attempt/budget/persist lifecycle, ledger cleanup.
   - `extractions-repo.ts`: invalidate stale enrichment records & cancel queued `resource.enrich` jobs on resource URL change.
   - `health.ts`: default `requiredStageVersion` updated to `"stage-10"`.
4. **Worker AI Pipeline (`apps/worker/src/ai/`):**
   - Adapter interface + `disabled`, `test-deterministic` (forbidden in production, `isSynthetic: true`), and `groq` (native `fetch()`, strict JSON schema, bounded streaming read, zero SDK deps).
   - Prompt separation (`<untrusted_webpage_data>`), strict output validation/normalization, concurrency-gated handler registered in `apps/worker/src/index.ts`.
5. **API Routes (`apps/api/src/enrichment-routes.ts`):**
   - `GET/PATCH /api/ai/preferences`
   - `GET/POST /api/resources/:resourceId/enrichment`
   - `POST /api/resources/:resourceId/enrichment/suggestions`
   - Mounted from `resources-routes.ts`; explicit `Cache-Control: no-store`; zero AI secrets in API process.
6. **Frontend (`apps/web`):**
   - `enrichment-api.ts` + `"/api/ai"` added to `PROTECTED_API_PREFIXES`.
   - `AiPreferencesCard.tsx` on Account settings page.
   - `EnrichmentPanel.tsx` on Resource detail page with distinct dashed framing, synthetic output badge, local category/tag matching, snapshot-bound confirmation dialog, and explicit deadline review.
7. **Verification & Handover:**
   - Unit, PostgreSQL integration (incl. 5× repeat on `enrichment.integration.test.ts`), fresh `0001`–`0011` migration drill, worker CLI checks, Playwright + axe E2E (`stage10.spec.ts`), bundle leak check, `npm audit`, coverage, docs (`01`–`12`), and verified Stage 10 review archive.
