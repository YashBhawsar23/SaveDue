# Stage 10 — AI Provider Evaluation

- **Evaluation Date:** 2026-12-25
- **Mandatory Constraint:** `NFR-COST-001` (₹0 / \$0/month recurring cost, no credit card requirement, no automatic overages, no model training on user-submitted webpage data by default).

## 1. Summary Decision

| Provider                                         | Free Tier & Card                   | Training / Privacy Policy                                                                                                                                       | Structured Output                                                                 | Decision                                                                    |
| ------------------------------------------------ | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| **Groq Cloud REST API** (`openai/gpt-oss-20b`)   | Free tier, no credit card required | Services Agreement prohibits training/fine-tuning on customer inputs/outputs; default transient safety/error logs up to ~30 days (ZDR configurable in console)  | OpenAI-compatible strict `response_format: { type: "json_schema", strict: true }` | **Selected real adapter** (opt-in via `AI_PROVIDER=groq`)                   |
| **Google Gemini API** (Unpaid Services)          | Free tier quotas available         | Official Additional Terms explicitly allow Google to use submitted content to improve products/train ML models and allow human reviewers on **Unpaid Services** | Structured output supported                                                       | **Rejected as default** (violates privacy expectation for unpaid user data) |
| **Disabled adapter** (`disabled`)                | ₹0, zero network traffic           | Zero external data transfer                                                                                                                                     | N/A                                                                               | **Production default** (`AI_PROVIDER=disabled`)                             |
| **Deterministic fixture** (`test-deterministic`) | ₹0, offline                        | Zero external data transfer                                                                                                                                     | Fixed schema-valid output (`isSynthetic: true`)                                   | **Test/dev only** (forbidden when `NODE_ENV=production`)                    |

> **Default posture:** Both `apps/worker` (`AI_PROVIDER=disabled`) and `apps/api` (`AI_ENRICHMENT_ENABLED=false`) ship **disabled by default** in production. End users must also explicitly opt in (`app.user_preferences.ai_enrichment_enabled = false` by default).

## 2. Selected Adapter Details — Groq Cloud (`openai/gpt-oss-20b`)

- **Endpoint:** `https://api.groq.com/openai/v1/chat/completions`
- **Integration method:** Native Node.js `fetch()` in `apps/worker/src/ai/adapters/groq.ts` — **zero third-party AI SDK dependencies**, minimizing bundle/memory footprint and supply-chain surface.
- **Model:** `openai/gpt-oss-20b` (OpenAI open-weight 20B MoE model hosted on Groq LPU inference, 131,072-token context window). Note: `llama-3.1-8b-instant` was retired from the Groq free tier during evaluation and was not used.
- **Verified Free-Tier Limits (checked 2026-12-25):**
  - Observed conservative baseline used by SaveDue: **`10 RPM`, `100 RPD`, `8,000 TPM`, `200,000 TPD`**.
  - Groq documentation notes account/rollout ranges may vary (`10–30 RPM`, `100–1,000 RPD`) and quotas apply **organization-wide** across all API keys. SaveDue enforces hard caps **below** the conservative floor (`8 RPM`, `90 RPD`, `15/user/day`).
  - Official console & limits dashboard: https://console.groq.com
- **Data Retention & Privacy:**
  - Groq's Services Agreement states customer inputs/outputs are **not** used for model training or fine-tuning.
  - Default logging/safety monitoring retention may persist up to ~30 days; Zero Data Retention (ZDR) controls are available inside Groq Console under **Data Controls** for eligible accounts.
- **Security Controls in Adapter:**
  - `redirect: "error"` (refuses HTTP redirects to prevent credential leakage or SSRF).
  - Hard request timeout (`AI_REQUEST_TIMEOUT_MS`, default `12,000 ms`, bounded to job deadline).
  - Streaming response byte cap (`MAX_PROVIDER_RESPONSE_BYTES = 32,768`, raw envelope bounded at `2×` = `65,536` bytes).
  - Bounded `Retry-After` parsing (capped at `300,000 ms`).
  - Never logs raw prompts, API keys, or raw provider error response bodies.

## 3. Why Gemini Free Tier Was Rejected

Under Google's official [Gemini API Additional Terms of Service](https://ai.google.dev/gemini-api/terms):

- **Unpaid Services** content (prompts, system instructions, outputs) **may be used to provide, improve, and develop Google products and machine learning models**.
- **Human reviewers may read, annotate, and process** inputs and outputs on unpaid tiers.
- Only **Paid Services** (linked Cloud Billing account) opt out of training, which conflicts with `NFR-COST-001` (₹0 / no billing card).

## 4. Provider Independence & Swappability (`FR-AI-009`)

All provider specifics are confined strictly to `apps/worker/src/ai/adapters/`:

- `types.ts` defines the `AiEnrichmentAdapter` interface (`provider`, `model`, `isEnabled`, `isSynthetic`, `enrich(input, callOpts)`).
- `registry.ts` selects the adapter solely from validated `AiWorkerConfig`.
- Domain logic, database repositories, API routes, and React components have zero knowledge of Groq or any vendor-specific payload format.

## 5. Honest Limitations

- Live end-to-end calls against `api.groq.com` were **not** executed during Stage 10 verification because no live Groq API key is stored in the repository or local test environment. The Groq adapter was verified with deterministic mocked `fetch` tests covering success, 401/403, 429 + `Retry-After`, 5xx, timeout, abort, oversized responses, and malformed JSON envelopes.
- Free-tier provider quotas and terms can change upstream without notice; operators must verify current limits in https://console.groq.com before enabling `AI_PROVIDER=groq` in any deployment.
