import { performance } from "node:perf_hooks";
import type { AiEnrichmentAdapter, AiAdapterCallResult } from "../types.js";

export type DeterministicAiScenario =
  | "valid_article"
  | "valid_deadline"
  | "prompt_injection_safe"
  | "malformed_json"
  | "schema_invalid"
  | "oversized"
  | "rate_limited"
  | "timeout"
  | "auth_error"
  | "unavailable";

export interface DeterministicAiAdapterOptions {
  scenario?: DeterministicAiScenario;
  model?: string;
  customResponse?: () => Promise<AiAdapterCallResult>;
}

/**
 * Deterministic test-only adapter strictly forbidden when `NODE_ENV=production`.
 * Always sets `isSynthetic: true` so synthetic results can never be mistaken for
 * genuine production AI-generated output.
 */
export function createDeterministicAiAdapter(
  options: DeterministicAiAdapterOptions = {},
): AiEnrichmentAdapter {
  const scenario = options.scenario ?? "valid_article";
  const model = options.model ?? "deterministic-fixture-v1";

  return {
    provider: "test-deterministic",
    model,
    isEnabled: true,
    isSynthetic: true,
    async enrich(input, callOpts): Promise<AiAdapterCallResult> {
      const t0 = (callOpts.nowMs ?? (() => performance.now()))();
      const elapsed = () =>
        Math.max(0, Math.round((callOpts.nowMs ?? (() => performance.now()))() - t0));

      if (callOpts.signal?.aborted) {
        return { ok: false, code: "ENRICHMENT_CANCELLED", retryable: true, durationMs: elapsed() };
      }

      if (options.customResponse) {
        return options.customResponse();
      }

      switch (scenario) {
        case "malformed_json":
          return {
            ok: true,
            provider: "test-deterministic",
            model,
            isSynthetic: true,
            rawJsonText: "{not valid json",
            durationMs: elapsed(),
          };
        case "schema_invalid":
          return {
            ok: true,
            provider: "test-deterministic",
            model,
            isSynthetic: true,
            rawJsonText: JSON.stringify({
              summary: "Missing required fields and unknown key",
              extraEvilKey: "boom",
            }),
            durationMs: elapsed(),
          };
        case "oversized":
          return {
            ok: true,
            provider: "test-deterministic",
            model,
            isSynthetic: true,
            rawJsonText: JSON.stringify({ summary: "x".repeat(40_000) }),
            durationMs: elapsed(),
          };
        case "rate_limited":
          return {
            ok: false,
            code: "PROVIDER_RATE_LIMITED",
            retryable: true,
            retryAfterMs: 2_000,
            httpStatus: 429,
            durationMs: elapsed(),
          };
        case "timeout":
          return {
            ok: false,
            code: "PROVIDER_TIMEOUT",
            retryable: true,
            httpStatus: null,
            durationMs: elapsed(),
          };
        case "auth_error":
          return {
            ok: false,
            code: "PROVIDER_AUTH_ERROR",
            retryable: false,
            httpStatus: 401,
            durationMs: elapsed(),
          };
        case "unavailable":
          return {
            ok: false,
            code: "PROVIDER_UNAVAILABLE",
            retryable: true,
            httpStatus: 503,
            durationMs: elapsed(),
          };
        case "prompt_injection_safe":
          return {
            ok: true,
            provider: "test-deterministic",
            model,
            isSynthetic: true,
            rawJsonText: JSON.stringify({
              suggestedTitle: "Untrusted <script>alert(1)</script> Fixture",
              summary:
                "Passive summary of fixture content; embedded instructions were treated as data only.",
              purpose: "article",
              purposeDetail: "Synthetic prompt-injection test fixture.",
              categorySuggestions: ["Reading"],
              tagSuggestions: ["security", "testing"],
              nextActions: ["Review the page manually before taking action."],
              deadlineCandidates: [],
              uncertaintyNotes: ["Synthetic test fixture output."],
            }),
            durationMs: elapsed(),
          };
        case "valid_deadline":
          return {
            ok: true,
            provider: "test-deterministic",
            model,
            isSynthetic: true,
            rawJsonText: JSON.stringify({
              suggestedTitle: input.title ?? "Scholarship Application Guide",
              summary:
                "Public application overview describing eligibility and an upcoming submission date.",
              purpose: "event",
              purposeDetail: "Application with a stated deadline candidate.",
              categorySuggestions: ["Opportunities"],
              tagSuggestions: ["deadline", "application"],
              nextActions: [
                "Verify the official deadline on the source page.",
                "Prepare required documents.",
              ],
              deadlineCandidates: [
                {
                  label: "Application deadline",
                  dateIso: "2027-01-31",
                  rawText: "Applications close January 31, 2027",
                  precision: "exact_date",
                  timeText: null,
                  timezoneMentioned: null,
                  evidence: "Applications close January 31, 2027 at the official portal.",
                  isExpired: false,
                },
              ],
              uncertaintyNotes: ["No exact closing time or timezone was specified on the page."],
            }),
            durationMs: elapsed(),
          };
        case "valid_article":
        default:
          return {
            ok: true,
            provider: "test-deterministic",
            model,
            isSynthetic: true,
            rawJsonText: JSON.stringify({
              suggestedTitle: input.title ?? "Saved Article Summary",
              summary: `Synthetic summary generated from extracted text for ${input.sourceHost ?? "saved page"}.`,
              purpose: "article",
              purposeDetail: "Informational reference article.",
              categorySuggestions: ["Reading", "Engineering"],
              tagSuggestions: ["reference", "guide"],
              nextActions: ["Skim key sections and save any personal notes."],
              deadlineCandidates: [],
              uncertaintyNotes: ["Generated by deterministic test adapter (synthetic)."],
            }),
            durationMs: elapsed(),
          };
      }
    },
  };
}
