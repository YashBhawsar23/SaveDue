import type {
  AiErrorCode,
  AiFinishReason,
  AiProviderErrorCode,
  AiValidationCategory,
  AllowlistedAiInput,
} from "@saved-resources/shared/enrichment";

export interface AiTokenUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
}

export interface AiAdapterCallOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  nowMs?: () => number;
}

export type AiAdapterCallResult =
  | {
      ok: true;
      provider: string;
      model: string;
      isSynthetic: boolean;
      rawJsonText: string;
      durationMs: number;
      finishReason?: AiFinishReason;
      usage?: AiTokenUsage;
      responseBytes?: number;
    }
  | {
      ok: false;
      code: AiErrorCode;
      retryable: boolean;
      retryAfterMs?: number;
      httpStatus?: number | null;
      durationMs: number;
      finishReason?: AiFinishReason;
      providerErrorCode?: AiProviderErrorCode;
      validationCategory?: AiValidationCategory;
      usage?: AiTokenUsage;
      responseBytes?: number;
    };

/**
 * Minimal provider-independent AI enrichment adapter contract (ADR-0009).
 * Provider-specific SDKs, HTTP endpoints, authentication headers, and response
 * parsing live strictly behind implementations of this interface.
 */
export interface AiEnrichmentAdapter {
  readonly provider: string;
  readonly model: string;
  readonly isEnabled: boolean;
  readonly isSynthetic: boolean;
  enrich(input: AllowlistedAiInput, options: AiAdapterCallOptions): Promise<AiAdapterCallResult>;
}
