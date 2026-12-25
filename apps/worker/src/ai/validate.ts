import {
  AI_LIMITS,
  aiStructuredOutputSchema,
  isDeadlineDateExpired,
  normalizeOrganisationCandidate,
  type AiStructuredOutput,
} from "@saved-resources/shared";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasForbiddenKeyRecursive(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenKeyRecursive(item, depth + 1));
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKeyRecursive((value as Record<string, unknown>)[key], depth + 1)) {
      return true;
    }
  }
  return false;
}

function deduplicateStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const key = normalizeOrganisationCandidate(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(raw.trim());
  }
  return out;
}

export type ValidateAiOutputResult =
  | { ok: true; value: AiStructuredOutput }
  | { ok: false; code: "RESPONSE_TOO_LARGE" | "INVALID_AI_OUTPUT" };

/**
 * Strictly parses and validates untrusted JSON returned by any AI adapter:
 * - Enforces hard UTF-8 response byte limit (`32 KiB`).
 * - Rejects malformed JSON, prototype-pollution keys, unknown fields,
 *   invalid enums, null bytes, and invalid calendar dates.
 * - Deduplicates category/tag suggestions case-insensitively.
 * - Computes `isExpired` authoritatively against UTC today instead of trusting model claims.
 */
export function validateAndNormalizeAiOutput(
  rawJsonText: string,
  todayUtcIso: string = new Date().toISOString().slice(0, 10),
): ValidateAiOutputResult {
  if (typeof rawJsonText !== "string" || rawJsonText.length === 0) {
    return { ok: false, code: "INVALID_AI_OUTPUT" };
  }
  if (Buffer.byteLength(rawJsonText, "utf8") > AI_LIMITS.MAX_PROVIDER_RESPONSE_BYTES) {
    return { ok: false, code: "RESPONSE_TOO_LARGE" };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(rawJsonText);
  } catch {
    return { ok: false, code: "INVALID_AI_OUTPUT" };
  }

  if (parsedRaw === null || typeof parsedRaw !== "object" || Array.isArray(parsedRaw)) {
    return { ok: false, code: "INVALID_AI_OUTPUT" };
  }
  if (hasForbiddenKeyRecursive(parsedRaw)) {
    return { ok: false, code: "INVALID_AI_OUTPUT" };
  }

  const check = aiStructuredOutputSchema.safeParse(parsedRaw);
  if (!check.success) {
    return { ok: false, code: "INVALID_AI_OUTPUT" };
  }

  const v = check.data;
  return {
    ok: true,
    value: {
      ...v,
      categorySuggestions: deduplicateStrings(v.categorySuggestions).slice(
        0,
        AI_LIMITS.MAX_CATEGORY_SUGGESTIONS,
      ),
      tagSuggestions: deduplicateStrings(v.tagSuggestions).slice(0, AI_LIMITS.MAX_TAG_SUGGESTIONS),
      nextActions: deduplicateStrings(v.nextActions).slice(0, AI_LIMITS.MAX_NEXT_ACTIONS),
      deadlineCandidates: v.deadlineCandidates.map((d) => ({
        ...d,
        // Never blindly trust model-claimed expiry; compute deterministically against UTC today.
        isExpired:
          d.precision === "exact_date" ? isDeadlineDateExpired(d.dateIso, todayUtcIso) : false,
      })),
    },
  };
}
