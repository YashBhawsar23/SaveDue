import type { AiEnrichmentAdapter } from "../types.js";

/**
 * Default production no-op adapter when AI enrichment is disabled.
 * Performs zero network calls and consumes zero external quota.
 */
export function createDisabledAiAdapter(): AiEnrichmentAdapter {
  return {
    provider: "disabled",
    model: "none",
    isEnabled: false,
    isSynthetic: false,
    async enrich() {
      return {
        ok: false,
        code: "AI_DISABLED",
        retryable: false,
        durationMs: 0,
      };
    },
  };
}
