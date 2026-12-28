import {
  AI_LIMITS,
  aiStructuredOutputSchema,
  isDeadlineDateExpired,
  normalizeOrganisationCandidate,
  sanitizeAiValidationField,
  type AiStructuredOutput,
  type AiValidationCategory,
  type AiValidationField,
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

function mapZodIssueToAllowlistedDiagnostic(issue: {
  code?: string;
  path?: ReadonlyArray<PropertyKey>;
  message?: string;
}): { validationField: AiValidationField; validationCategory: AiValidationCategory } {
  const rawPath = (issue.path ?? []).filter((seg) => typeof seg === "string") as string[];
  const candidate = rawPath.join(".");
  const validationField =
    sanitizeAiValidationField(candidate) ??
    sanitizeAiValidationField(rawPath[0]) ??
    (rawPath.length === 0 ? "root" : "unknown");

  let validationCategory: AiValidationCategory;
  switch (issue.code) {
    case "invalid_type":
      validationCategory = "schema_invalid_type";
      break;
    case "too_big":
      validationCategory = "schema_too_big";
      break;
    case "too_small":
      validationCategory = "schema_too_small";
      break;
    case "invalid_value":
      validationCategory = "schema_invalid_value";
      break;
    case "unrecognized_keys":
      validationCategory = "schema_unrecognized_keys";
      break;
    case "custom":
      validationCategory =
        typeof issue.message === "string" && /calendar date/i.test(issue.message)
          ? "schema_invalid_date"
          : "schema_other";
      break;
    default:
      validationCategory = "schema_other";
  }

  return { validationField, validationCategory };
}

export type ValidateAiOutputResult =
  | { ok: true; value: AiStructuredOutput }
  | {
      ok: false;
      code: "RESPONSE_TOO_LARGE" | "INVALID_AI_OUTPUT";
      validationCategory?: AiValidationCategory;
      validationField?: AiValidationField;
    };

/**
 * Strictly parses and validates untrusted JSON returned by any AI adapter:
 * - Enforces hard UTF-8 response byte limit (`32 KiB`).
 * - Rejects malformed JSON, prototype-pollution keys, unknown fields,
 *   invalid enums, null bytes, and invalid calendar dates.
 * - Returns strictly allowlisted failure field/category metadata (zero raw model text).
 * - Deduplicates category/tag suggestions case-insensitively.
 * - Computes `isExpired` authoritatively against UTC today instead of trusting model claims.
 */
export function validateAndNormalizeAiOutput(
  rawJsonText: string,
  todayUtcIso: string = new Date().toISOString().slice(0, 10),
): ValidateAiOutputResult {
  if (typeof rawJsonText !== "string" || rawJsonText.length === 0) {
    return {
      ok: false,
      code: "INVALID_AI_OUTPUT",
      validationCategory: "empty_content",
      validationField: "root",
    };
  }
  if (Buffer.byteLength(rawJsonText, "utf8") > AI_LIMITS.MAX_PROVIDER_RESPONSE_BYTES) {
    return {
      ok: false,
      code: "RESPONSE_TOO_LARGE",
      validationCategory: "response_too_large",
      validationField: "root",
    };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(rawJsonText);
  } catch {
    return {
      ok: false,
      code: "INVALID_AI_OUTPUT",
      validationCategory: "invalid_json",
      validationField: "root",
    };
  }

  if (parsedRaw === null || typeof parsedRaw !== "object" || Array.isArray(parsedRaw)) {
    return {
      ok: false,
      code: "INVALID_AI_OUTPUT",
      validationCategory: "non_object",
      validationField: "root",
    };
  }
  if (hasForbiddenKeyRecursive(parsedRaw)) {
    return {
      ok: false,
      code: "INVALID_AI_OUTPUT",
      validationCategory: "forbidden_key",
      validationField: "root",
    };
  }

  const check = aiStructuredOutputSchema.safeParse(parsedRaw);
  if (!check.success) {
    const firstIssue = check.error.issues[0];
    const diag = firstIssue
      ? mapZodIssueToAllowlistedDiagnostic(firstIssue)
      : { validationField: "unknown" as const, validationCategory: "schema_other" as const };
    return {
      ok: false,
      code: "INVALID_AI_OUTPUT",
      validationCategory: diag.validationCategory,
      validationField: diag.validationField,
    };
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
