# ADR-0009: Provider-Independent AI Integration

- **Status:** Accepted (implemented in Stage 10)
- **Date:** 2026-12-21 (accepted 2026-12-25)

## Context

AI enrichment adds high user value (descriptions, purpose identification, category/tag suggestions, next actions, optional deadline detection), but AI models evolve rapidly, pricing changes, providers experience outages, and users must not be locked into one vendor.

## Requirements

- AI must be an enhancement, not a hard dependency (`NFR-REL-001`).
- Strict schema validation of all AI outputs (`FR-AI-005`).
- Private notes excluded from AI payloads by default (`FR-AI-010`).
- Provider swap or disablement without changing domain logic (`FR-AI-009`).

## Alternatives Considered

1. **Direct SDK coupling throughout domain services:** Creates vendor lock-in and makes testing/disabling difficult.
2. **Provider-independent adapter interface:** Small internal contract returning schema-validated enrichment DTOs, backed by replaceable provider adapters and a disabled/no-op adapter.

## Decision

Define a minimal **provider-independent AI adapter interface** when Stage 10 begins, with strict Zod output validation and zero direct provider SDK imports outside the adapter module. No AI provider or SDK is selected or installed in Stage 01.

## Rationale

Prevents lock-in, simplifies deterministic unit testing, and enforces privacy boundaries in a single auditable place.

## Advantages

- App stays fully usable when AI is disabled or unavailable.
- Easy A/B evaluation of models/costs without domain refactoring.

## Trade-offs

- Slightly restricts provider-specific proprietary features unless explicitly exposed via optional adapter options.

## Consequences

Implemented in Stage 10 (`apps/worker/src/ai/`):

- `AiEnrichmentAdapter` interface in `apps/worker/src/ai/types.ts` with three adapters: `disabled` (production default), `groq` (native `fetch()` to `https://api.groq.com/openai/v1/chat/completions`, default model `openai/gpt-oss-20b`, zero SDK dependencies), and `test-deterministic` (forbidden when `NODE_ENV=production`, always sets `isSynthetic: true`).
- `apps/api` holds zero AI credentials or provider code; only `apps/worker` loads `AI_PROVIDER` / `AI_API_KEY`.
- Strict Zod output validation, allowlisted public input (`buildAllowlistedAiInput()`), durable PostgreSQL quota reservation (`app.reserve_ai_budget()`), and explicit user consent (`app.user_preferences.ai_enrichment_enabled = false` by default).
- See `docs/stages/stage-10/03-ai-provider-evaluation.md` for verified free-tier limits and privacy rationale.

## Reconsideration Triggers

Future requirement for provider-specific structured-output/tool-calling features (Stage 10/16).
