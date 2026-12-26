# Stage 16 — Provider and Zero-Cost Assessment

All findings below are grounded in official provider documentation checked on 2026-12-26. Zero external accounts were created and zero real user data was transmitted.

## 1. Provider Comparison Matrix

| Provider                                       | Embeddings Endpoint?                                   | Free Tier (`₹0`, no card)                                                   | Data Training / Retention on Free Tier                                                                                                    | Commercial Use                                              | Compliant?                            |
| ---------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------- |
| **Groq (existing Stage 10 provider)**          | **No** (chat/audio only; no `/v1/embeddings` endpoint) | N/A                                                                         | N/A                                                                                                                                       | N/A                                                         | **NO**                                |
| **Google Gemini API (`gemini-embedding-001`)** | Yes                                                    | Yes (quota limited)                                                         | **Yes — inputs may be used for model training and human review** (outside EEA/CH/UK); official terms warn against sensitive/personal data | Allowed under API terms                                     | **NO (privacy blocker)**              |
| **Cohere API (Trial Key)**                     | Yes                                                    | Yes (1,000 calls/mo cap)                                                    | 30-day logging retention; strict ZDR requires paid enterprise                                                                             | **Prohibited** (prototyping/non-commercial evaluation only) | **NO (commercial-use & cap blocker)** |
| **Hugging Face Inference Providers**           | Yes (via partner routing)                              | **No free monthly credits** ($0 for free accounts; $2/mo requires paid PRO) | Gateway doesn't store; downstream partner policies apply                                                                                  | Depends on partner                                          | **NO (cost blocker)**                 |
| **OpenAI / Voyage / Paid Tiers**               | Yes                                                    | No (paid usage-based billing)                                               | Zero training on API                                                                                                                      | Yes                                                         | **NO (`NFR-COST-001` blocker)**       |

### Official Documentation Sources Checked (2026-12-26)

- **Groq API Reference (no embeddings endpoint):** https://console.groq.com/docs/api-reference
- **Google Gemini API Additional Terms of Service (free-tier training / human review):** https://ai.google.dev/gemini-api/terms
- **Cohere API Pricing & Trial Key Restrictions:** https://cohere.com/pricing
- **Hugging Face Inference Providers Pricing:** https://huggingface.co/docs/inference-providers/pricing
- **Hugging Face Inference Providers Security & Data Policies:** https://huggingface.co/docs/inference-providers/security

## 2. Decision

No external embedding provider currently satisfies all mandatory SaveDue constraints simultaneously (`₹0/$0`, no credit card, no training/human review of private data, commercial use allowed). Semantic embeddings remain **deferred** until either a compliant zero-cost provider emerges or dedicated hardware allows local model inference outside the ~512 MB constrained runtime.
