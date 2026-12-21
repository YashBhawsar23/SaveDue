# ADR-0009: Provider-Independent AI Integration

- **Status:** Proposed (deferred to Stage 10)
- **Date:** 2026-12-21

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

No AI SDK, API key, or prompt logic is added before Stage 10.

## Reconsideration Triggers

Future requirement for provider-specific structured-output/tool-calling features (Stage 10/16).
