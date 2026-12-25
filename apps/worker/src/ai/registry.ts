import { createDisabledAiAdapter } from "./adapters/disabled.js";
import { createGroqAiAdapter } from "./adapters/groq.js";
import { createDeterministicAiAdapter } from "./adapters/test-deterministic.js";
import type { AiWorkerConfig } from "./config.js";
import type { AiEnrichmentAdapter } from "./types.js";

/**
 * Selects the configured provider adapter from validated worker-only config.
 * Core domain services and the worker handler depend strictly on `AiEnrichmentAdapter`.
 */
export function createAiAdapterFromConfig(config: AiWorkerConfig): AiEnrichmentAdapter {
  switch (config.provider) {
    case "groq":
      if (!config.apiKey) {
        throw new Error("AI_API_KEY is required when AI_PROVIDER=groq.");
      }
      return createGroqAiAdapter({
        apiKey: config.apiKey,
        model: config.model,
      });
    case "test-deterministic":
      return createDeterministicAiAdapter({
        model: config.model,
      });
    case "disabled":
    default:
      return createDisabledAiAdapter();
  }
}
