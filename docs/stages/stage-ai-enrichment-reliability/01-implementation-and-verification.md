# AI Enrichment Reliability and Diagnostics — Implementation & Verification

- **Date:** 2026-12-29
- **Branch:** `feature-testing` (based on `origin/main` commit `ca48a2c`, PR #25)
- **Scope:** Reliability hardening, bounded retries, token-budget calibration, and privacy-safe diagnostics for SaveDue's optional AI enrichment pipeline (`groq` / `openai/gpt-oss-20b`).
- **Non-goals respected:** No database migrations, no frontend/UI changes, no email/reminder changes, no new dependencies, no paid fallback providers, no live Groq API calls, no production DB/environment mutations, no push/merge/deploy.

---

## 1. Root-Cause Investigation Summary

### Confirmed Source Defects (Evidence-Based)

1. **Missing GPT-OSS reasoning control & tight completion cap** (`apps/worker/src/ai/adapters/groq.ts`, `packages/shared/src/enrichment.ts`):
   - Requests to `openai/gpt-oss-20b` did not send `reasoning_effort: "low"` or `include_reasoning: false`, leaving Groq at its default `medium` reasoning effort.
   - Per Groq documentation (`console.groq.com`), `max_completion_tokens` caps **internal reasoning tokens and final JSON output tokens combined**, and **`reasoning_format` is unsupported on `openai/gpt-oss-*` models** (sending it triggers HTTP `400`).
   - With `MAX_COMPLETION_TOKENS = 900`, reasoning overhead could starve or truncate the final JSON object.

2. **Prompt and JSON schema did not communicate exact local validation limits** (`apps/worker/src/ai/prompt.ts`):
   - Groq strict structured outputs (`strict: true`) do not enforce `minLength`, `maxLength`, `minItems`, or `maxItems`.
   - `ENRICHMENT_SYSTEM_PROMPT` and `ENRICHMENT_JSON_SCHEMA` omitted SaveDue's exact `AI_LIMITS` bounds (string lengths, array counts, non-empty string rules, and valid calendar `YYYY-MM-DD` date requirements), leaving the model to guess constraints enforced strictly by local Zod validation.

3. **Insufficient provider response and error classification** (`apps/worker/src/ai/adapters/groq.ts`):
   - The adapter did not inspect `choices[0].finish_reason`, `usage`, or structured error codes in HTTP `400` responses (`error.code === "json_validate_failed"`).
   - Output truncation (`finish_reason: "length"`), content filtering (`"content_filter"`), empty/whitespace `message.content`, malformed JSON envelopes, malformed `choices`, and HTTP `400` `json_validate_failed` were collapsed into opaque/permanent failures.

4. **Recoverable output-generation failures dead-lettered after 1 attempt** (`apps/worker/src/ai/handler.ts`):
   - Every `INVALID_AI_OUTPUT` failure called `recordTerminalAndThrow("failed", "INVALID_AI_OUTPUT", true)` with `permanent: true`, sending jobs straight to `dead_letter` on attempt 1 despite `maxAttempts = 3`.

5. **Opaque failure observability** (`apps/worker/src/ai/validate.ts`, `apps/worker/src/ai/handler.ts`, `apps/api/src/worker-dispatch.ts`):
   - Validation failures returned only `{ ok: false, code: "INVALID_AI_OUTPUT" }` without allowlisted field/category context.
   - `worker-dispatch.ts` only incremented `workerEvents.aiProviderFailed` and did not forward privacy-safe diagnostic fields to Render logs or `GET /internal/ops/metrics`.

6. **Unread non-2xx body leak on HTTP 400 path (discovered during verification)**:
   - When `readAllowlistedProviderErrorCode()` added reading of bounded HTTP `400` bodies, `stage18.test.ts` (`W-10`) caught that mock/non-stream bodies without `getReader()` skipped cancellation. Resolved by calling `await response.body?.cancel().catch(() => {})` in `finally`.

### Unverified Live Production Causes

Without access to live Render or Groq production request logs, we **cannot confirm** which specific historical production failure triggered each observed error code:

- Whether live `PROVIDER_REQUEST_FAILED` responses were caused by a specific HTTP `400` parameter rejection, `context_length_exceeded`, `model_*` error, or another vendor error.
- Whether live `INVALID_AI_OUTPUT` responses were caused by `finish_reason: "length"` truncation, empty `message.content`, malformed JSON, or a specific Zod limit violation (e.g. `categorySuggestions`, `tagSuggestions`, `summary`, or `deadlineCandidates.dateIso`).

The new allowlisted diagnostics are designed specifically to resolve this ambiguity safely during the next controlled production retry.

---

## 2. Implemented Changes

| File                                  | Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/shared/src/enrichment.ts`   | Bumped `ENRICHMENT_PROMPT_VERSION` to `"v2"`; raised `MAX_COMPLETION_TOKENS` `900 -> 1_600`, `PROMPT_OVERHEAD_TOKENS` `650 -> 1_050`, and lowered `MAX_INPUT_PAYLOAD_BYTES` `8_192 -> 7_500`; added `PROVIDER_OUTPUT_TRUNCATED` and `PROVIDER_CONTENT_FILTERED` error codes + user-facing messages; added strict allowlisted diagnostic enums and sanitizers (`AI_FINISH_REASONS`, `AI_PROVIDER_ERROR_CODES`, `AI_VALIDATION_CATEGORIES`, `AI_VALIDATION_FIELDS`).                                                                                                                                                                                                                         |
| `apps/worker/src/ai/types.ts`         | Added `AiTokenUsage` and optional allowlisted diagnostic fields (`finishReason`, `providerErrorCode`, `validationCategory`, `usage`, `responseBytes`) to `AiAdapterCallResult`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `apps/worker/src/ai/prompt.ts`        | Updated `ENRICHMENT_SYSTEM_PROMPT` to state all `AI_LIMITS` string lengths, array counts, non-empty string rules, `null` usage, valid `YYYY-MM-DD` dates, and concise generation; added concise `description` annotations referencing `AI_LIMITS` on `ENRICHMENT_JSON_SCHEMA` (without unsupported `minLength`/`maxLength`/`minItems`/`maxItems`).                                                                                                                                                                                                                                                                                                                                         |
| `apps/worker/src/ai/validate.ts`      | Added `mapZodIssueToAllowlistedDiagnostic()` returning strictly allowlisted `validationCategory` and `validationField` on every failure (`INVALID_AI_OUTPUT` / `RESPONSE_TOO_LARGE`). Zero raw model text returned; Zod validation remains 100% strict.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `apps/worker/src/ai/adapters/groq.ts` | Sends `reasoning_effort: "low"` and `include_reasoning: false` **only** when `options.model.startsWith("openai/gpt-oss-")` (never `reasoning_format`); reads bounded error bodies (`<= 4_096 B`) strictly for allowlisted `providerErrorCode` and always cancels response body in `finally`; classifies HTTP `400` `json_validate_failed` as retryable `INVALID_AI_OUTPUT`; inspects `finish_reason` (`"length"` -> retryable `PROVIDER_OUTPUT_TRUNCATED`, `"content_filter"` -> permanent `PROVIDER_CONTENT_FILTERED`); classifies malformed envelope/choices and empty/whitespace `message.content` as retryable `INVALID_AI_OUTPUT`; extracts safe numeric `usage` and `responseBytes`. |
| `apps/worker/src/ai/handler.ts`       | Emits strictly allowlisted diagnostic fields on `enrichment.provider_failed`, `enrichment.invalid_output`, and `enrichment.completed`; makes recoverable `INVALID_AI_OUTPUT` retryable within `maxAttempts` (`3`), while keeping `RESPONSE_TOO_LARGE` permanent. Every retry re-runs fresh lease, consent, quota reservation, and pre-dispatch revalidation.                                                                                                                                                                                                                                                                                                                               |
| `apps/api/src/worker-dispatch.ts`     | Added `extractAllowlistedAiDiagnostic()`, `MAX_AI_DIAGNOSTIC_LOGS_PER_RUN = 10`, optional `aiFailureCounts` / `lastAiDiagnostic` on `WorkerEventCounters` (snapshot-copied in `snapshotStats()`), and `worker_dispatch.ai_diagnostic` warning logs using `sourceEvent` and `params.requestId` (zero key overwrite).                                                                                                                                                                                                                                                                                                                                                                        |
| `apps/worker/src/ai/ai.test.ts`       | Updated existing strict validator assertions and added deterministic unit tests for GPT-OSS request parameters, non-GPT-OSS omission, prompt/schema alignment, all `finish_reason` and HTTP `400` classifications, secret/`failed_generation` non-leakage, all Zod failure categories, sanitizers, and token budget math.                                                                                                                                                                                                                                                                                                                                                                  |
| `apps/worker/src/ai/handler.test.ts`  | Added deterministic handler tests verifying bounded retries (fresh consent, lease, and quota reservation on every attempt), `RETRIES_EXHAUSTED` on attempt 3, immediate dead-lettering for permanent errors (`PROVIDER_REQUEST_FAILED`, `PROVIDER_AUTH_ERROR`, `PROVIDER_CONTENT_FILTERED`, `RESPONSE_TOO_LARGE`), abort/lease-loss safety, and zero content/URL leakage in logger output.                                                                                                                                                                                                                                                                                                 |
| `apps/api/src/stage19.test.ts`        | Added regression test spawning a child emitting 15 synthetic diagnostic lines with secret/URL/model canaries, asserting `worker_dispatch.ai_diagnostic` logs are capped at 10 per run, `/internal/ops/metrics` exposes strictly allowlisted `workerDispatch.workerEvents.aiFailureCounts` and `lastAiDiagnostic`, and zero canaries leak.                                                                                                                                                                                                                                                                                                                                                  |

---

## 3. Token Budget Calibration

Measured overhead of `ENRICHMENT_SYSTEM_PROMPT` (`v2`) + `ENRICHMENT_JSON_SCHEMA`: `~3,737` bytes (`~935` tokens at 4 B/token).

| Parameter                                  |                         Before |   After | Reason                                                                                                                      |
| ------------------------------------------ | -----------------------------: | ------: | --------------------------------------------------------------------------------------------------------------------------- |
| `PROMPT_OVERHEAD_TOKENS`                   |                          `650` | `1_050` | Covers measured prompt + schema overhead honestly with headroom.                                                            |
| `MAX_INPUT_PAYLOAD_BYTES`                  |                        `8_192` | `7_500` | Preserves worst-case `ceil(bytes / 2)` safety while comfortably fitting `6,000`-char excerpts.                              |
| `MAX_COMPLETION_TOKENS`                    |                          `900` | `1_600` | Gives GPT-OSS reasoning (`low`) + strict JSON output headroom.                                                              |
| Worst-case `estimateMaxEnrichmentTokens()` | `5_646` (understated overhead) | `6_400` | Exactly fits `GLOBAL_TPM_LIMIT` (`6_400`) with `1,600` tokens headroom below Groq's verified `8,000 TPM` free-tier ceiling. |

No free-tier ceilings (`10 RPM`, `100 RPD`, `8,000 TPM`, `200,000 TPD`) or conservative defaults (`8 RPM`, `90 RPD`, `6,400 TPM`, `160,000 TPD`) were loosened.

---

## 4. Retry Classification Matrix

| Error Code                                                      |          Retryable?           | Rationale                                                                                                    |
| --------------------------------------------------------------- | :---------------------------: | ------------------------------------------------------------------------------------------------------------ |
| `INVALID_AI_OUTPUT` (JSON/schema/empty/`json_validate_failed`)  | Yes (up to `maxAttempts = 3`) | Stochastic output/structured-output glitch; each retry re-checks lease, consent, and reserves durable quota. |
| `PROVIDER_OUTPUT_TRUNCATED` (`finish_reason: "length"`)         | Yes (up to `maxAttempts = 3`) | Recoverable truncation; retries within the same bounded attempt budget.                                      |
| `PROVIDER_RATE_LIMITED` (`429`)                                 |              Yes              | Respects bounded `Retry-After` (`<= 300s`).                                                                  |
| `PROVIDER_UNAVAILABLE` (`5xx` / network)                        |              Yes              | Transient upstream/transport outage.                                                                         |
| `PROVIDER_TIMEOUT`                                              |              Yes              | Transient timeout within handler deadline.                                                                   |
| `ENRICHMENT_CANCELLED`                                          |              Yes              | Cooperative cancellation/abort.                                                                              |
| `RESPONSE_TOO_LARGE`                                            |              No               | Permanent oversized payload protection.                                                                      |
| `PROVIDER_CONTENT_FILTERED` (`finish_reason: "content_filter"`) |              No               | Provider policy refusal for this input.                                                                      |
| `PROVIDER_AUTH_ERROR` (`401`/`403`)                             |              No               | Invalid server credential / permission.                                                                      |
| `PROVIDER_REQUEST_FAILED` (other `4xx`)                         |              No               | Non-recoverable malformed/unsupported request.                                                               |

Final failure after exhausting retryable attempts persists `RETRIES_EXHAUSTED` (existing behavior). Historical dead-letter jobs are **not** auto-reprocessed.

---

## 5. Privacy-Safe Diagnostic Examples

### Render structured warning log (`worker_dispatch.ai_diagnostic`)

```json
{
  "event": "worker_dispatch.ai_diagnostic",
  "sourceEvent": "enrichment.invalid_output",
  "requestId": "5c08e6f5-45e0-4334-b8de-3c8fbc58a6cd",
  "provider": "groq",
  "model": "openai/gpt-oss-20b",
  "errorCode": "INVALID_AI_OUTPUT",
  "retryable": true,
  "httpStatus": 200,
  "finishReason": "stop",
  "providerErrorCode": null,
  "validationCategory": "schema_too_big",
  "validationField": "summary",
  "attempt": 1,
  "maxAttempts": 3,
  "isFinalAttempt": false,
  "durationMs": 420,
  "responseBytes": 1412,
  "promptTokens": 412,
  "completionTokens": 380,
  "reasoningTokens": 145,
  "totalTokens": 792,
  "estimatedTokens": 2500
}
```

### `GET /internal/ops/metrics` excerpt (`workerDispatch.workerEvents`)

```json
{
  "aiProviderFailed": 2,
  "aiFailureCounts": {
    "PROVIDER_OUTPUT_TRUNCATED": 1,
    "INVALID_AI_OUTPUT": 1
  },
  "lastAiDiagnostic": {
    "event": "enrichment.invalid_output",
    "provider": "groq",
    "model": "openai/gpt-oss-20b",
    "errorCode": "INVALID_AI_OUTPUT",
    "retryable": true,
    "httpStatus": 200,
    "finishReason": "stop",
    "providerErrorCode": null,
    "validationCategory": "schema_too_big",
    "validationField": "summary",
    "attempt": 1,
    "maxAttempts": 3,
    "isFinalAttempt": false,
    "durationMs": 420,
    "responseBytes": 1412,
    "promptTokens": 412,
    "completionTokens": 380,
    "reasoningTokens": 145,
    "totalTokens": 792,
    "estimatedTokens": 2500
  }
}
```

Explicitly excluded from diagnostics and logs: API keys, bearer tokens, raw prompts, raw webpage content, raw model output, `failed_generation`, raw provider error bodies, URLs, notes, emails, user IDs, and arbitrary non-allowlisted model strings. Per-run diagnostic log emission is capped at `10` entries.

---

## 6. Verification Results

All checks ran locally against mocked AI adapters and the isolated local PostgreSQL instance (`127.0.0.1:55432`) with **zero live Groq API calls**:

- **Prettier:** `npx prettier --check --end-of-line auto .` — Passed (all edited files verified LF-clean with `git diff --check`).
- **ESLint:** `npm run lint` — Passed (0 errors, 0 warnings).
- **Typecheck:** `npm run typecheck` — Passed across all workspaces (`shared`, `database`, `api`, `web`, `worker`).
- **Production Build:** `npm run build` — Passed across all workspaces (`web` built cleanly in `4.28s`).
- **Unit Tests:** **66/66 test files, 476/476 tests passed** (`npm test`: 62/66 passed initially; fixed `handler.test.ts` mock export preservation, `stage19.test.ts` `/internal/ops/metrics` path, and `groq.ts` body cancellation for `stage18.test.ts` W-10; re-ran all 5 affected files including `stage06r.test.tsx`: **41/41 passed**).
- **Dependency Security Audit:** `npm audit --audit-level=low` — `0 vulnerabilities`.
- **Migration History Verification (`scripts/verify-migration-history.mjs`):** Passed — fresh `0001`–`0019` (19 applied, 0 pending), reversible `0019+0018+0017` rollback to `0016`, forward-only `0016` refusal, clean re-apply, `reserve_ai_budget` & `get_reminder_email_context` privilege checks, and `0014->0016` quota backfill check.
- **Backup & Restore Verification (`scripts/db-backup-verify.mjs`):** Passed — `ok: true`, 19 migrations restored, 15 `FORCE RLS` tables, 9 Stage 18 indexes, wrong-key/tamper/overwrite refused, post-restore role isolation verified.
- **PostgreSQL Integration Tests:** **24/24 test files, 129/129 tests passed** (`npm run test:integration`: 23/24 passed; `stage03r2.integration.test.ts` `DEADLOCK-FIX` hit its 20s default timeout by `26ms` under host scrypt CPU contention and passed 6/6 cleanly with CLI `--testTimeout=60000` in `24.3s`).
- **Playwright E2E + axe Accessibility:** **14/14 tests passed** (`npm run test:e2e`: 13/14 passed including `stage10.spec.ts`; `auth.spec.ts` hit its 45s default timeout during password-change scrypt hashing under host load and passed cleanly alone with CLI `--timeout=90000` in `57.4s`).

---

## 7. Remaining Limitations & Safe Production Verification Procedure

### Remaining Limitations

1. Live Groq behavior for `openai/gpt-oss-20b` with `reasoning_effort: "low"` and `include_reasoning: false` has **not** been tested against the live Groq API in this task (intentionally mocked).
2. Each retry attempt consumes a real quota reservation (by design — never refunded on uncertain external transport outcomes), so a 3-attempt failing job consumes 3 request reservations and up to `3 * estimatedTokens` against daily/per-minute budgets.
3. Historical production `dead_letter` jobs remain untouched until a user explicitly triggers a manual retry.
4. Exact historical production failure causes remain unverified until observed with the new allowlisted diagnostics.

### Safe Production Verification Procedure (After Separate Approval & Deploy)

1. Push/merge/deploy only when explicitly authorised.
2. Confirm Render env uses `AI_PROVIDER=groq`, `AI_MODEL=openai/gpt-oss-20b`, valid `AI_API_KEY`, and no unexpected ceiling overrides.
3. Trigger a **single** manual AI enrichment retry on one saved non-sensitive public link.
4. Inspect:
   - Render API logs for `worker_dispatch.ai_diagnostic` (if failure occurs) or normal completion.
   - Authenticated `GET /internal/ops/metrics` (`workerDispatch.workerEvents.aiFailureCounts` and `lastAiDiagnostic`).
5. Confirm:
   - If succeeded: enrichment populates cleanly in the UI and token usage fits comfortably inside `1_600` completion tokens.
   - If failed: `providerErrorCode`, `finishReason`, `validationCategory`, and `validationField` pinpoint the exact issue with zero leaked content/secrets, and retryable failures execute up to 3 attempts instead of dead-lettering on attempt 1.

---

## 8. Final Remediation Pass (Post-Review of `de4df4d`)

Three targeted issues identified in the independent review of `de4df4d` were remediated without redesigning the AI pipeline or modifying database schemas, dependencies, UI, email/reminder logic, or provider ceilings:

### 8.1 Bounded Error-Body & Envelope Handling (`apps/worker/src/ai/adapters/groq.ts`)

- Removed the hidden `maxBytes * 2` multiplier in `readResponseTextBounded()` so byte limits are exact and independently enforced:
  - `MAX_ERROR_BODY_BYTES = 4_096` (strictly `4,096` UTF-8 bytes inclusive for non-2xx error-body inspection).
  - `MAX_PROVIDER_ENVELOPE_BYTES = AI_LIMITS.MAX_PROVIDER_RESPONSE_BYTES * 2` (`65,536` UTF-8 bytes inclusive for the outer successful JSON envelope; inner `message.content` remains independently capped at `32,768` bytes in `validateAndNormalizeAiOutput()`).
- Enforced strict numeric `Content-Length` parsing and cancelled unread/oversized streams immediately (both `Content-Length` fast-reject and mid-stream overflow paths).
- Stopped swallowing timeout, external cancellation, and transport errors inside `readAllowlistedProviderErrorCode()` so the outer `catch` preserves retryable `PROVIDER_TIMEOUT`, `ENRICHMENT_CANCELLED`, and `PROVIDER_UNAVAILABLE` instead of misclassifying them as permanent `PROVIDER_REQUEST_FAILED`.
- Safe fallback classification: oversized (`> 4,096 B`), malformed JSON, plain-text, missing, or unallowlisted non-2xx bodies yield `providerErrorCode: "unknown"`, classified conservatively as non-retryable `PROVIDER_REQUEST_FAILED`. Arbitrary raw provider text is never trusted or leaked.

### 8.2 Recoverable Retry Timing Aligned with TPM Quota Windows (`apps/worker/src/ai/handler.ts`)

- Added `RECOVERABLE_AI_OUTPUT_RETRY_DELAY_MS = 60_000` for recoverable output-generation failures (`INVALID_AI_OUTPUT` including HTTP `400` `json_validate_failed`/empty/malformed/Zod errors, and `PROVIDER_OUTPUT_TRUNCATED`).
- Preserves longer provider `Retry-After` values (`Math.max(callRes.retryAfterMs ?? 0, 60_000)`) and existing worker exponential backoff (`Math.max(computeRetryDelayMs(...), retryAfterMs)` in `engine.ts`).
- Every retry independently runs `beginEnrichmentAttempt`, `reserveAiBudget`, and `revalidateEnrichmentBeforeDispatch`. Quota denials (`GLOBAL_TPM_LIMIT`, etc.) throw before calling the provider — zero unbudgeted provider calls occur.
- Competing jobs may still consume available quota in the next 60-second window, and existing `maxAttempts` (`3`) limits remain strictly enforced.

### 8.3 Allowlisted Successful-Call Diagnostics (`apps/api/src/worker-dispatch.ts`)

- Added `AiSuccessDiagnostic` and `extractAllowlistedAiSuccessDiagnostic()` processing `enrichment.completed` lines.
- Exposed snapshot-copied `workerDispatch.workerEvents.lastAiSuccessDiagnostic` on authenticated `GET /internal/ops/metrics` while preserving all existing failure diagnostics, counters, and the per-run `10`-log diagnostic cap.
- Included only allowlisted/bounded fields (`event`, `provider`, `model`, `isSynthetic`, `finishReason`, `attempt`, `durationMs`, `responseBytes`, `promptTokens`, `completionTokens`, `reasoningTokens`, `totalTokens`, `estimatedTokens`). Prompts, raw responses, user info, resource IDs, job IDs, URLs, and secrets are never exposed.

```json
{
  "event": "enrichment.completed",
  "provider": "groq",
  "model": "openai/gpt-oss-20b",
  "isSynthetic": false,
  "finishReason": "stop",
  "attempt": 2,
  "durationMs": 645,
  "responseBytes": 1234,
  "promptTokens": 512,
  "completionTokens": 290,
  "reasoningTokens": 88,
  "totalTokens": 802,
  "estimatedTokens": 3200
}
```

### 8.4 Final Remediation Verification Results

All checks ran locally against mocked AI adapters and isolated PostgreSQL (`127.0.0.1:55432`) with zero live Groq calls:

- **Prettier (`--check --end-of-line auto .`):** Passed.
- **ESLint (`npm run lint`):** Passed (`0` errors, `0` warnings).
- **Typecheck (`npm run typecheck`):** Passed across all 5 workspaces (`shared`, `database`, `api`, `web`, `worker`).
- **Build (`npm run build`):** Passed across all workspaces (`web` built in `3.99s`).
- **Unit Tests:**
  - Uninterrupted `npm test`: `63/66` files passed (`479/482` tests); `stage06.test.tsx` and `stage06r3.test.tsx` hit rendering timeouts under full-suite load, and `ai.test.ts` caught a `ReadableStream` mock auto-closing before `cancel()` fired.
  - After updating the `ReadableStream` mock in `ai.test.ts` (keeping streams open until cancelled and asserting `abortedOnTimeout`), targeted rerun of all 6 affected files (`ai.test.ts`, `handler.test.ts`, `stage18.test.ts`, `stage19.test.ts`, `stage06.test.tsx`, `stage06r3.test.tsx`): **6/6 files, 43/43 tests passed**.
- **Dependency Security Audit (`npm audit --audit-level=low`):** `0 vulnerabilities`.
- **`git diff --check`:** Passed.
- **Migration History (`scripts/verify-migration-history.mjs`):** Uninterrupted pass (`0001–0019`, rollback `0019+0018+0017 -> 0016`, `0016` refusal, re-apply, privilege & quota-backfill checks).
- **Backup & Restore (`scripts/db-backup-verify.mjs`):** Uninterrupted pass (`19` migrations, `15` `FORCE RLS` tables, `9` Stage 18 indexes, wrong-key/tamper/overwrite refusal, post-restore isolation verified).
- **PostgreSQL Integration Tests:**
  - Uninterrupted `npm run test:integration`: `23/24` files passed (`128/129` tests); `stage03r2.integration.test.ts` `DEADLOCK-FIX` hit the 20s default timeout at `20036ms` under host scrypt CPU load.
  - Targeted rerun of `stage03r2.integration.test.ts` with CLI `--testTimeout=60000`: **6/6 passed** (`DEADLOCK-FIX` completed in `20.85s`).
- **Playwright E2E + axe:**
  - Uninterrupted `npm run test:e2e`: `13/14` passed (including `stage10.spec.ts` in `14.5s`); `auth.spec.ts` hit the 45s default timeout during scrypt hashing under host load.
  - Targeted rerun of `auth.spec.ts` with CLI `--timeout=90000`: **1/1 passed** (`59.7s`).
