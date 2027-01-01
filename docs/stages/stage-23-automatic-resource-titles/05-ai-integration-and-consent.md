# Stage 23 — AI Integration and Consent Considerations

- **AI-free default:** All deterministic metadata, JSON-LD, heading, Readability, candidate scoring, and URL-slug fallback resolution runs strictly **without** calling any AI provider. Users who disable AI receive full automatic title functionality.
- **Zero extra AI calls:** Optional Groq enrichment for opted-in users reuses the existing single enrichment request; no separate title-generation request was added.
- **Prompt grounding (`apps/worker/src/ai/prompt.ts`):** Added explicit instruction requiring `suggestedTitle` to be concise (ideally 5–15 words), factual, plain-text, and grounded strictly inside `<untrusted_webpage_data>` without inventing durations, names, genders, or outcomes or returning error/CAPTCHA/URL-only titles.
- **Output validation (`apps/worker/src/ai/handler.ts`):** Passes `validOutput.value.suggestedTitle` through `evaluateTitleQuality()` before persistence. Invalid, error-page, CAPTCHA, or URL-only AI title suggestions are safely discarded to `null` without failing the rest of a valid enrichment result.
- **Consent & manual-title separation preserved:** AI remains opt-in, off by default, quota-limited, and never writes into `resources.user_title` without explicit user acceptance.
