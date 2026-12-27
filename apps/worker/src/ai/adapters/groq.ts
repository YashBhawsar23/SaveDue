import { performance } from "node:perf_hooks";
import { AI_LIMITS, type AllowlistedAiInput } from "@saved-resources/shared/enrichment";
import {
  ENRICHMENT_JSON_SCHEMA,
  ENRICHMENT_SYSTEM_PROMPT,
  buildBoundedEnrichmentUserPrompt,
} from "../prompt.js";
import type { AiAdapterCallOptions, AiAdapterCallResult, AiEnrichmentAdapter } from "../types.js";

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

async function readResponseTextBounded(
  response: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false }> {
  const cl = response.headers.get("content-length");
  if (cl !== null) {
    const num = Number(cl.trim());
    if (!Number.isFinite(num) || num < 0 || num > maxBytes * 2) {
      return { ok: false };
    }
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes * 2) return { ok: false };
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
      if (total > maxBytes * 2) {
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

        const body = JSON.stringify({
          model: options.model,
          temperature: 0.1,
          max_completion_tokens: AI_LIMITS.MAX_COMPLETION_TOKENS,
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
          await res.body?.cancel().catch(() => {});
          return {
            ok: false,
            code: "PROVIDER_REQUEST_FAILED",
            retryable: false,
            httpStatus: res.status,
            durationMs: elapsed(),
          };
        }

        const readRes = await readResponseTextBounded(res, AI_LIMITS.MAX_PROVIDER_RESPONSE_BYTES);
        if (!readRes.ok) {
          return {
            ok: false,
            code: "RESPONSE_TOO_LARGE",
            retryable: false,
            httpStatus: res.status,
            durationMs: elapsed(),
          };
        }

        let envelope: unknown;
        try {
          envelope = JSON.parse(readRes.text);
        } catch {
          return {
            ok: false,
            code: "INVALID_AI_OUTPUT",
            retryable: false,
            httpStatus: res.status,
            durationMs: elapsed(),
          };
        }

        const content = (envelope as { choices?: Array<{ message?: { content?: unknown } }> })
          ?.choices?.[0]?.message?.content;
        if (typeof content !== "string" || content.length === 0) {
          return {
            ok: false,
            code: "INVALID_AI_OUTPUT",
            retryable: false,
            httpStatus: res.status,
            durationMs: elapsed(),
          };
        }

        return {
          ok: true,
          provider: "groq",
          model: options.model,
          isSynthetic: false,
          rawJsonText: content,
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
