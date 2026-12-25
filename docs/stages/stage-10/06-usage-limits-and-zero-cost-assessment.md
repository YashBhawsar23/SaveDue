# Stage 10 — Usage Limits and Zero-Cost Assessment

## 1. Cost Model (`NFR-COST-001`)

| Component                                            | Monthly Cost | Notes                                                                                          |
| ---------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------- |
| AI provider default (`AI_PROVIDER=disabled`)         | **₹0 / \$0** | Zero outbound traffic                                                                          |
| Optional Groq Cloud free tier (`openai/gpt-oss-20b`) | **₹0 / \$0** | No credit card required; no automatic paid fallback                                            |
| Queue & durable rate-limit ledger                    | **₹0 / \$0** | Reuses existing PostgreSQL database (`app.background_jobs` + `app.ai_usage_ledger`) — no Redis |
| AI SDK dependencies                                  | **₹0 / \$0** | Zero added npm packages (native `fetch()`)                                                     |

## 2. Multi-Layer Durable Quotas & Limits (`AI_LIMITS`)

Derived from verified Groq free-tier limits for `openai/gpt-oss-20b` (`10 RPM`, `100 RPD`, `8,000 TPM`, `200,000 TPD` as of 2026-12-25) with deliberate safety headroom:

| Limit                          | Configured Default                                                                                                                    | Enforcement Point                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Global requests per minute     | **`8 RPM`** (`< 10` hard ceiling)                                                                                                     | Atomic `app.reserve_ai_budget_v2()` (advisory lock `910001001`, post-lock `clock_timestamp()`) |
| Global requests per day        | **`90 RPD`** (`< 100` hard ceiling)                                                                                                   | Atomic `app.reserve_ai_budget_v2()` (UTC day bucket)                                           |
| Global tokens per minute       | **`6,400 TPM`** (`< 8,000` hard ceiling)                                                                                              | Atomic `app.reserve_ai_budget_v2()` (`global_tokens_minute`)                                   |
| Global tokens per day          | **`160,000 TPD`** (`< 200,000` hard ceiling)                                                                                          | Atomic `app.reserve_ai_budget_v2()` (`global_tokens_day`)                                      |
| Per-user requests per day      | **`15 / user / day`**                                                                                                                 | Atomic `app.reserve_ai_budget_v2()` (SHA-256 hashed user day bucket)                           |
| Conservative token estimate    | `650 + ceil(serializedInputBytes / 2) + 900` (max `5,646` tokens for `8,192 B` input)                                                 | `estimateMaxEnrichmentTokens()` (conservative estimate, not exact tokenizer billing)           |
| Approved provider/model gate   | Only `openai/gpt-oss-20b` on `groq`; configs exceeding verified ceilings fail startup                                                 | `APPROVED_PROVIDER_MODEL_LIMITS` in `apps/worker/src/ai/config.ts`                             |
| Per-user pending jobs          | **`10`**                                                                                                                              | Enqueue check in `requestResourceEnrichment()`                                                 |
| Global pending jobs            | **`50`**                                                                                                                              | `app.admit_enrichment_capacity()` (advisory lock `910001002`)                                  |
| Per-resource retry cooldown    | **`60 seconds`**                                                                                                                      | `requestResourceEnrichment()` (`429 RETRY_COOLDOWN` + `Retry-After`)                           |
| API enrich endpoint rate limit | **`10 req / 60s / user`**                                                                                                             | Fastify `enforceRateLimit("res:enrich", ...)`                                                  |
| Max attempts / concurrency     | **`3` attempts, `1` concurrent**                                                                                                      | Worker handler + concurrency gate                                                              |
| Input bounds                   | `title ≤ 200`, `description ≤ 500`, `siteName ≤ 100`, `language ≤ 24`, `host ≤ 253`, `excerpt ≤ 6,000` chars; payload **`≤ 8,192 B`** | `buildAllowlistedAiInput()` + `buildEnrichmentUserPrompt()`                                    |
| Provider timeout               | **`12,000 ms`** (capped to job deadline)                                                                                              | `GroqAdapter` + `AiWorkerConfig`                                                               |
| Max provider response          | **`32,768 B`** structured / `65,536 B` HTTP envelope                                                                                  | Streaming reader in `groq.ts`                                                                  |
| Max completion tokens          | **`900` tokens**                                                                                                                      | Request body in `groq.ts`                                                                      |
| Ledger retention               | **`2 min`** (minute bucket), **`35 days`** (day buckets), batch cleanup via `cleanup_ai_usage_ledger`                                 | Migration `0011` + worker `--mode=cleanup`                                                     |

## 3. Exhaustion & Failure Behaviour

- **Global RPM exhausted:** Worker records `quota_limited` / `GLOBAL_RPM_LIMIT` and retries with a `60,000 ms` delay without calling the provider.
- **Global RPD or User RPD exhausted:** Worker records `quota_limited` (`GLOBAL_RPD_LIMIT` / `USER_DAILY_LIMIT`) permanently without calling the provider or consuming external quota.
- **Provider 429 / 5xx / timeout:** Safe user-facing status message via `describeAiErrorCode()`, bounded retry using capped `Retry-After` (max `300,000 ms`).
- **Provider 401/403 or invalid JSON:** Marked permanently `failed` with zero retries; manual resource viewing, editing, search, and organisation remain 100% functional.

## 4. Known Quota Caveats

- Because Groq applies rate limits **organization-wide**, sharing one Groq API key across multiple environments (e.g., dev + staging) can cause external `429` responses before SaveDue's database ledger hits `8 RPM` / `90 RPD`.
- Budget reservation happens **before** dispatch and is intentionally **not refunded** if a provider request fails mid-flight after leaving the worker — guaranteeing strict upper-bound spend/quota safety (no runaway retries on flaky networks) at the cost of conservative under-utilization on transient errors.
- No **exactly-once** external provider call guarantee is claimed if a worker crashes after the provider receives a request but before `persistEnrichmentSuccess()` commits; idempotency checks prevent re-calling only once a result is durably persisted.
