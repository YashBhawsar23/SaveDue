import { performance } from "node:perf_hooks";
import {
  AI_LIMITS,
  sanitizeAiFinishReason,
  sanitizeAiProviderErrorCode,
  type AiProviderErrorCode,
  type AllowlistedAiInput,
} from "@saved-resources/shared/enrichment";
import {
  ENRICHMENT_JSON_SCHEMA,
  ENRICHMENT_SYSTEM_PROMPT,
  buildBoundedEnrichmentUserPrompt,
} from "../prompt.js";
import type {
  AiAdapterCallOptions,
  AiAdapterCallResult,
  AiEnrichmentAdapter,
  AiTokenUsage,
} from "../types.js";

/** Strict hard cap (UTF-8 bytes) when inspecting non-2xx provider error bodies. */
export const MAX_ERROR_BODY_BYTES = 4_096;
/**
 * Explicit hard cap (UTF-8 bytes) for the outer successful chat-completion JSON envelope.
 * Allows overhead around the `AI_LIMITS.MAX_PROVIDER_RESPONSE_BYTES` (32 KiB) inner content,
 * which is independently enforced by `validateAndNormalizeAiOutput`.
 */
export const MAX_PROVIDER_ENVELOPE_BYTES = AI_LIMITS.MAX_PROVIDER_RESPONSE_BYTES * 2;

function safeTokenCount(raw: unknown): number | null {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= 10_000_000
    ? raw
    : null;
}

function extractAllowlistedUsage(envelope: unknown): AiTokenUsage | undefined {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) return undefined;
  const rawUsage = (envelope as { usage?: unknown }).usage;
  if (!rawUsage || typeof rawUsage !== "object" || Array.isArray(rawUsage)) return undefined;
  const u = rawUsage as {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
    completion_tokens_details?: { reasoning_tokens?: unknown } | null;
  };
  return {
    promptTokens: safeTokenCount(u.prompt_tokens),
    completionTokens: safeTokenCount(u.completion_tokens),
    reasoningTokens: safeTokenCount(u.completion_tokens_details?.reasoning_tokens),
    totalTokens: safeTokenCount(u.total_tokens),
  };
}

/**
 * Reads a bounded non-2xx provider error body strictly to classify an
 * allowlisted provider error code.
 * - Enforces an exact `MAX_ERROR_BODY_BYTES` (4,096 B) cap and cancels unread/oversized bodies.
 * - Safe fallback: oversized, non-JSON, missing, or unallowlisted bodies yield `"unknown"`,
 *   which callers classify conservatively as non-retryable `PROVIDER_REQUEST_FAILED`.
 * - Timeout, cancellation, and stream-transport errors are intentionally NOT swallowed so
 *   the outer catch preserves `PROVIDER_TIMEOUT`, `ENRICHMENT_CANCELLED`, and `PROVIDER_UNAVAILABLE`.
 * - Raw messages, `failed_generation` text, and bodies are discarded immediately and NEVER
 *   returned, logged, or trusted as structured error codes.
 */
async function readAllowlistedProviderErrorCode(response: Response): Promise<AiProviderErrorCode> {
  try {
    if (
      !response.body ||
      typeof (response.body as { getReader?: unknown }).getReader !== "function"
    ) {
      return "unknown";
    }
    const readRes = await readResponseTextBounded(response, MAX_ERROR_BODY_BYTES);
    if (!readRes.ok) return "unknown";
    try {
      const parsed = JSON.parse(readRes.text) as {
        error?: { code?: unknown; type?: unknown } | null;
      };
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "unknown";
      const code = sanitizeAiProviderErrorCode(parsed?.error?.code);
      if (code !== "unknown") return code;
      return sanitizeAiProviderErrorCode(parsed?.error?.type);
    } catch {
      return "unknown";
    }
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

export const GROQ_CHAT_COMPLETIONS_URL = "https://api.groq.com/openai/v1/chat/completions";

export interface GroqAdapterOptions {
  apiKey: string;
  model: string;
  /** Test-only fetch seam; defaults to native global `fetch`. */
  fetchFn?: typeof fetch;
}

function parseBoundedRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const trimmed = headerVal.trim();
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(AI_LIMITS.MAX_RETRY_AFTER_MS, secs * 1000);
    }
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(AI_LIMITS.MAX_RETRY_AFTER_MS, Math.max(0, dateMs - Date.now()));
  }
  return undefined;
}

/**
 * Reads a UTF-8 response body strictly up to `maxBytes` (inclusive).
 * Cancels the underlying stream immediately when `Content-Length` or streamed
 * bytes exceed `maxBytes`. Propagates abort/timeout/transport exceptions so
 * callers can classify them accurately.
 */
async function readResponseTextBounded(
  response: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false }> {
  const cl = response.headers.get("content-length");
  if (cl !== null) {
    const trimmed = cl.trim();
    const num = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
    if (!Number.isSafeInteger(num) || num < 0 || num > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return { ok: false };
    }
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) return { ok: false };
    return { ok: true, text };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

/**
 * Lightweight native-fetch Groq Cloud adapter (zero SDK dependency, zero paid fallback).
 * Uses OpenAI-compatible strict `response_format: json_schema`.
 * Never logs raw prompts, API keys, or raw provider error bodies.
 */
export function createGroqAiAdapter(options: GroqAdapterOptions): AiEnrichmentAdapter {
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  return {
    provider: "groq",
    model: options.model,
    isEnabled: true,
    isSynthetic: false,
    async enrich(
      input: AllowlistedAiInput,
      callOpts: AiAdapterCallOptions,
    ): Promise<AiAdapterCallResult> {
      const nowMs = callOpts.nowMs ?? (() => performance.now());
      const startedAt = nowMs();
      const elapsed = () => Math.max(0, Math.round(nowMs() - startedAt));

      if (callOpts.signal?.aborted) {
        return { ok: false, code: "ENRICHMENT_CANCELLED", retryable: true, durationMs: elapsed() };
      }

      const timeoutMs = Math.max(
        250,
        Math.min(AI_LIMITS.PROVIDER_TIMEOUT_MS * 2, Math.floor(callOpts.timeoutMs)),
      );
      const controller = new AbortController();
      let timedOut = false;

      const onExternalAbort = () => controller.abort();
      callOpts.signal?.addEventListener("abort", onExternalAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      try {
        const builtPrompt = buildBoundedEnrichmentUserPrompt(input);
        if (!builtPrompt.ok || builtPrompt.serializedBytes > AI_LIMITS.MAX_INPUT_PAYLOAD_BYTES) {
          return {
            ok: false,
            code: "INPUT_TOO_LARGE",
            retryable: false,
            durationMs: elapsed(),
          };
        }

        const isGptOssModel = options.model.startsWith("openai/gpt-oss-");
        const body = JSON.stringify({
          model: options.model,
          temperature: 0.1,
          max_completion_tokens: AI_LIMITS.MAX_COMPLETION_TOKENS,
          // GPT-OSS models on Groq do NOT support `reasoning_format`; use
          // `reasoning_effort` + `include_reasoning` per official Groq docs.
          ...(isGptOssModel
            ? {
                reasoning_effort: "low",
                include_reasoning: false,
              }
            : {}),
          messages: [
            { role: "system", content: ENRICHMENT_SYSTEM_PROMPT },
            { role: "user", content: builtPrompt.prompt },
          ],
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "savedue_enrichment_v1",
              strict: true,
              schema: ENRICHMENT_JSON_SCHEMA,
            },
          },
        });

        const res = await fetchFn(GROQ_CHAT_COMPLETIONS_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${options.apiKey}`,
          },
          body,
          signal: controller.signal,
          redirect: "error",
        });

        if (res.status === 401 || res.status === 403) {
          await res.body?.cancel().catch(() => {});
          return {
            ok: false,
            code: "PROVIDER_AUTH_ERROR",
            retryable: false,
            httpStatus: res.status,
            durationMs: elapsed(),
          };
        }
        if (res.status === 429) {
          const retryAfterMs = parseBoundedRetryAfterMs(res.headers.get("retry-after"));
          await res.body?.cancel().catch(() => {});
          return {
            ok: false,
            code: "PROVIDER_RATE_LIMITED",
            retryable: true,
            ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
            httpStatus: 429,
            durationMs: elapsed(),
          };
        }
        if (res.status >= 500) {
          const retryAfterMs = parseBoundedRetryAfterMs(res.headers.get("retry-after"));
          await res.body?.cancel().catch(() => {});
          return {
            ok: false,
            code: "PROVIDER_UNAVAILABLE",
            retryable: true,
            ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
            httpStatus: res.status,
            durationMs: elapsed(),
          };
        }
        if (!res.ok) {
          const providerErrorCode = await readAllowlistedProviderErrorCode(res);
          // Groq returns HTTP 400 with `error.code = "json_validate_failed"` when the model
          // emits malformed JSON that fails structured-output validation — a recoverable glitch.
          if (res.status === 400 && providerErrorCode === "json_validate_failed") {
            return {
              ok: false,
              code: "INVALID_AI_OUTPUT",
              retryable: true,
              httpStatus: res.status,
              providerErrorCode,
              validationCategory: "provider_json_validate_failed",
              durationMs: elapsed(),
            };
          }
          return {
            ok: false,
            code: "PROVIDER_REQUEST_FAILED",
            retryable: false,
            httpStatus: res.status,
            providerErrorCode,
            durationMs: elapsed(),
          };
        }

        const readRes = await readResponseTextBounded(res, MAX_PROVIDER_ENVELOPE_BYTES);
        if (!readRes.ok) {
          return {
            ok: false,
            code: "RESPONSE_TOO_LARGE",
            retryable: false,
            httpStatus: res.status,
            validationCategory: "response_too_large",
            durationMs: elapsed(),
          };
        }

        const responseBytes = Buffer.byteLength(readRes.text, "utf8");
        let envelope: unknown;
        try {
          envelope = JSON.parse(readRes.text);
        } catch {
          return {
            ok: false,
            code: "INVALID_AI_OUTPUT",
            retryable: true,
            httpStatus: res.status,
            validationCategory: "envelope_invalid_json",
            responseBytes,
            durationMs: elapsed(),
          };
        }

        const usage = extractAllowlistedUsage(envelope);
        const choices = (envelope as { choices?: unknown })?.choices;
        const firstChoice =
          Array.isArray(choices) &&
          choices.length > 0 &&
          choices[0] &&
          typeof choices[0] === "object"
            ? (choices[0] as {
                finish_reason?: unknown;
                message?: { content?: unknown } | null;
              })
            : null;
        if (!firstChoice) {
          return {
            ok: false,
            code: "INVALID_AI_OUTPUT",
            retryable: true,
            httpStatus: res.status,
            finishReason: "missing",
            validationCategory: "envelope_malformed",
            ...(usage ? { usage } : {}),
            responseBytes,
            durationMs: elapsed(),
          };
        }

        const finishReason = sanitizeAiFinishReason(firstChoice.finish_reason);
        if (finishReason === "length") {
          return {
            ok: false,
            code: "PROVIDER_OUTPUT_TRUNCATED",
            retryable: true,
            httpStatus: res.status,
            finishReason,
            ...(usage ? { usage } : {}),
            responseBytes,
            durationMs: elapsed(),
          };
        }
        if (finishReason === "content_filter") {
          return {
            ok: false,
            code: "PROVIDER_CONTENT_FILTERED",
            retryable: false,
            httpStatus: res.status,
            finishReason,
            ...(usage ? { usage } : {}),
            responseBytes,
            durationMs: elapsed(),
          };
        }

        const content = firstChoice.message?.content;
        if (typeof content !== "string" || content.trim().length === 0) {
          return {
            ok: false,
            code: "INVALID_AI_OUTPUT",
            retryable: true,
            httpStatus: res.status,
            finishReason,
            validationCategory: "empty_content",
            ...(usage ? { usage } : {}),
            responseBytes,
            durationMs: elapsed(),
          };
        }

        return {
          ok: true,
          provider: "groq",
          model: options.model,
          isSynthetic: false,
          rawJsonText: content,
          finishReason,
          ...(usage ? { usage } : {}),
          responseBytes,
          durationMs: elapsed(),
        };
      } catch {
        if (timedOut) {
          return {
            ok: false,
            code: "PROVIDER_TIMEOUT",
            retryable: true,
            httpStatus: null,
            durationMs: elapsed(),
          };
        }
        if (callOpts.signal?.aborted) {
          return {
            ok: false,
            code: "ENRICHMENT_CANCELLED",
            retryable: true,
            httpStatus: null,
            durationMs: elapsed(),
          };
        }
        return {
          ok: false,
          code: "PROVIDER_UNAVAILABLE",
          retryable: true,
          httpStatus: null,
          durationMs: elapsed(),
        };
      } finally {
        clearTimeout(timer);
        callOpts.signal?.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}
