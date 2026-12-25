# Stage 10 — Known Issues, Limitations, and Handover

## 1. Secure Default Posture

- **`AI_PROVIDER=disabled`** in `apps/worker` by default (`loadAiWorkerConfig()`).
- **`AI_ENRICHMENT_ENABLED=false`** in `apps/api` by default (`options.serverAiAvailable ?? process.env.AI_ENRICHMENT_ENABLED === "true"`).
- **`app.user_preferences.ai_enrichment_enabled = false`** by default for every account.
- **`test-deterministic`** adapter is strictly rejected when `NODE_ENV=production` and always persists `is_synthetic = true`.

## 2. Unverified Items & Explicit Limitations

1. **Live Groq Cloud API call:** No live Groq API key is stored in the repository or local environment, so end-to-end calls against `https://api.groq.com/openai/v1/chat/completions` were verified via deterministic mocked `fetch` tests rather than live external traffic. Operators must confirm current free-tier quotas and ZDR settings at https://console.groq.com before enabling `AI_PROVIDER=groq`.
2. **Remote GitHub Actions CI:** Stage 10 changes are uncommitted locally on `feature-testing` pending independent review; remote CI will run after approved commit/push.
3. **Shared-credential external quota caveat:** Groq enforces rate limits organization-wide across all API keys. Sharing one key across multiple environments (e.g., dev + staging) can trigger external HTTP `429` responses before SaveDue's PostgreSQL ledger hits `8 RPM` / `90 RPD`.
4. **No exactly-once external AI call guarantee & pre-dispatch boundary:** Budget is reserved atomically **before** dispatch (never refunded on uncertain external outcomes). `revalidateEnrichmentBeforeDispatch()` runs immediately before transport initiation; an unavoidable micro-window remains between that DB commit and socket packet departure, and already-transmitted requests cannot be recalled. Once persisted, idempotency prevents repeat provider calls for the same generation.
5. **Conservative token estimate (not exact tokenizer billing):** `estimateMaxEnrichmentTokens()` reserves `650 + ceil(serializedInputBytes / 2) + 900` tokens (`≤ 5,646` for `8,192 B` input) in `app.reserve_ai_budget_v2()`. This deliberately overestimates typical English requests to stay safely under Groq's `8,000 TPM` / `200,000 TPD` free-tier ceilings without shipping a tokenizer dependency.
6. **Heuristic sensitive-content screening:** `hasPotentialSensitiveContent()` screens all six transmitted fields for common key/token/JWT/userinfo-URI/sensitive-query patterns and redacts inline benign query URLs, but cannot detect every arbitrary secret or sensitive datum embedded in a public webpage.
7. **Automatic enrichment scope & recovery:** Newly extracted eligible links trigger automatic enrichment when server AI and user consent are both enabled (`auto_enrichment_pending = true`). Historical links saved earlier (`auto_enrichment_pending = false`) are **not** automatically backfilled when enabling AI. Temporary capacity skips (`quota_exceeded`, `queue_full`) retain `auto_enrichment_pending = true` for bounded per-candidate crash recovery (`app.list_pending_auto_enrichments` + `reconcilePendingAutoEnrichments()`).
8. **Stage 10-R2 strict model allowlist:** `apps/worker/src/ai/config.ts` validates `AI_MODEL` with `Object.hasOwn()` against `APPROVED_PROVIDER_MODEL_LIMITS.groq`, rejecting unknown and prototype-inherited names (`constructor`, `__proto__`, `toString`, `hasOwnProperty`).
9. **Preserved private-beta files:** Pre-existing uncommitted private-beta deployment preparation changes remain in the working tree outside Stage 10 scope; when staging Stage 10 later, stage `apps/web/vite.config.ts` selectively (only the `|ai` proxy regex change belongs to Stage 10).

## 3. Stage 11 Handover Contract (Reminders & Deadlines)

Stage 11 should read confirmed deadline candidates directly from `app.resource_enrichments` (`deadline_candidates` + `suggestion_reviews`):

- Only candidates whose owner review entry indicates explicit user confirmation (`decision: "accepted"` or `"corrected"`) should prefill a reminder creation form.
- Respect the user's configured IANA timezone (`app.user_preferences.timezone`) and **never** create reminders automatically without an explicit user save action.
- Preserve `is_synthetic` provenance and continue excluding private notes from any future AI calls.
- When updating/deleting resources, continue ensuring pending reminders and jobs are cancelled cleanly.
