import { isValidCalendarDate } from "./search-validation.js";

export const ENRICHMENT_JOB_TYPE = "resource.enrich";
export const ENRICHMENT_PROMPT_VERSION = "v2";
export const ENRICHMENT_SCHEMA_VERSION = "1.0";

export const ENRICHMENT_STATUSES = [
  "disabled",
  "not_requested",
  "queued",
  "processing",
  "completed",
  "failed",
  "quota_limited",
] as const;
export type EnrichmentStatus = (typeof ENRICHMENT_STATUSES)[number];

export const ENRICHMENT_PURPOSES = [
  "article",
  "job_posting",
  "course",
  "tool",
  "documentation",
  "research",
  "event",
  "product",
  "reference",
  "other",
] as const;
export type EnrichmentPurpose = (typeof ENRICHMENT_PURPOSES)[number];

export const DEADLINE_PRECISIONS = ["exact_date", "month_year", "ambiguous", "relative"] as const;
export type DeadlinePrecision = (typeof DEADLINE_PRECISIONS)[number];

export const SUGGESTION_REVIEW_DECISIONS = [
  "pending",
  "accepted",
  "rejected",
  "corrected",
] as const;
export type SuggestionReviewDecision = (typeof SUGGESTION_REVIEW_DECISIONS)[number];

export const AI_ERROR_CODES = [
  "AI_DISABLED",
  "AI_CONSENT_REQUIRED",
  "EXTRACTION_NOT_READY",
  "EXTRACTION_EMPTY",
  "SENSITIVE_CONTENT_SKIPPED",
  "INPUT_TOO_LARGE",
  "GLOBAL_RPM_LIMIT",
  "GLOBAL_RPD_LIMIT",
  "GLOBAL_TPM_LIMIT",
  "GLOBAL_TPD_LIMIT",
  "USER_DAILY_LIMIT",
  "QUOTA_EXCEEDED",
  "QUEUE_FULL",
  "RETRY_COOLDOWN",
  "PROVIDER_AUTH_ERROR",
  "PROVIDER_RATE_LIMITED",
  "PROVIDER_QUOTA_EXHAUSTED",
  "PROVIDER_UNAVAILABLE",
  "PROVIDER_TIMEOUT",
  "PROVIDER_REQUEST_FAILED",
  "PROVIDER_OUTPUT_TRUNCATED",
  "PROVIDER_CONTENT_FILTERED",
  "RESPONSE_TOO_LARGE",
  "INVALID_AI_OUTPUT",
  "ENRICHMENT_CANCELLED",
  "STALE_GENERATION",
  "RETRIES_EXHAUSTED",
] as const;
export type AiErrorCode = (typeof AI_ERROR_CODES)[number];

export const AI_FINISH_REASONS = [
  "stop",
  "length",
  "content_filter",
  "tool_calls",
  "function_call",
  "other",
  "missing",
] as const;
export type AiFinishReason = (typeof AI_FINISH_REASONS)[number];

export const AI_PROVIDER_ERROR_CODES = [
  "json_validate_failed",
  "rate_limit_exceeded",
  "invalid_api_key",
  "model_not_found",
  "model_decommissioned",
  "context_length_exceeded",
  "invalid_request_error",
  "request_too_large",
  "server_error",
  "service_unavailable",
  "unknown",
] as const;
export type AiProviderErrorCode = (typeof AI_PROVIDER_ERROR_CODES)[number];

export const AI_VALIDATION_CATEGORIES = [
  "empty_content",
  "response_too_large",
  "envelope_invalid_json",
  "envelope_malformed",
  "provider_json_validate_failed",
  "invalid_json",
  "non_object",
  "forbidden_key",
  "schema_invalid_type",
  "schema_too_big",
  "schema_too_small",
  "schema_invalid_value",
  "schema_unrecognized_keys",
  "schema_invalid_date",
  "schema_other",
] as const;
export type AiValidationCategory = (typeof AI_VALIDATION_CATEGORIES)[number];

export const AI_VALIDATION_FIELDS = [
  "root",
  "suggestedTitle",
  "summary",
  "purpose",
  "purposeDetail",
  "categorySuggestions",
  "tagSuggestions",
  "nextActions",
  "deadlineCandidates",
  "deadlineCandidates.label",
  "deadlineCandidates.dateIso",
  "deadlineCandidates.rawText",
  "deadlineCandidates.precision",
  "deadlineCandidates.timeText",
  "deadlineCandidates.timezoneMentioned",
  "deadlineCandidates.evidence",
  "deadlineCandidates.isExpired",
  "uncertaintyNotes",
  "unknown",
] as const;
export type AiValidationField = (typeof AI_VALIDATION_FIELDS)[number];

const FINISH_REASON_SET = new Set<string>(AI_FINISH_REASONS);
const PROVIDER_ERROR_CODE_SET = new Set<string>(AI_PROVIDER_ERROR_CODES);
const VALIDATION_CATEGORY_SET = new Set<string>(AI_VALIDATION_CATEGORIES);
const VALIDATION_FIELD_SET = new Set<string>(AI_VALIDATION_FIELDS);

export function sanitizeAiFinishReason(raw: unknown): AiFinishReason {
  if (typeof raw !== "string" || raw.trim().length === 0) return "missing";
  const normalized = raw.trim().toLowerCase();
  return FINISH_REASON_SET.has(normalized) ? (normalized as AiFinishReason) : "other";
}

export function sanitizeAiProviderErrorCode(raw: unknown): AiProviderErrorCode {
  if (typeof raw !== "string" || raw.trim().length === 0) return "unknown";
  const normalized = raw.trim().toLowerCase();
  return PROVIDER_ERROR_CODE_SET.has(normalized) ? (normalized as AiProviderErrorCode) : "unknown";
}

export function sanitizeAiValidationCategory(raw: unknown): AiValidationCategory | null {
  if (typeof raw !== "string") return null;
  return VALIDATION_CATEGORY_SET.has(raw) ? (raw as AiValidationCategory) : null;
}

export function sanitizeAiValidationField(raw: unknown): AiValidationField | null {
  if (typeof raw !== "string") return null;
  return VALIDATION_FIELD_SET.has(raw) ? (raw as AiValidationField) : null;
}

/**
 * Verified free-tier hard ceilings per approved provider/model as of 2026-12-25.
 * Configuration values exceeding these ceilings or selecting unverified models
 * are rejected at startup so free-tier caps are never silently exceeded.
 */
export const APPROVED_PROVIDER_MODEL_LIMITS = {
  groq: {
    "openai/gpt-oss-20b": {
      maxRpm: 10,
      maxRpd: 100,
      maxTpm: 8_000,
      maxTpd: 200_000,
    },
  },
} as const;

/**
 * Conservative defaults derived from verified Groq free-tier documentation
 * for `openai/gpt-oss-20b` (10 RPM, 100 RPD, 8,000 TPM, 200,000 TPD) as of
 * 2026-12-25, with deliberate safety headroom below hard provider ceilings.
 */
export const AI_LIMITS = {
  GLOBAL_RPM_LIMIT: 8,
  GLOBAL_RPD_LIMIT: 90,
  GLOBAL_TPM_LIMIT: 6_400,
  GLOBAL_TPD_LIMIT: 160_000,
  PER_USER_DAILY_LIMIT: 15,
  USER_MAX_PENDING_JOBS: 10,
  GLOBAL_MAX_PENDING_JOBS: 50,
  PER_RESOURCE_RETRY_COOLDOWN_SECONDS: 60,
  MAX_ATTEMPTS: 3,
  CONCURRENCY: 1,
  PROVIDER_TIMEOUT_MS: 12_000,
  MAX_RETRY_AFTER_MS: 300_000,
  MAX_COMPLETION_TOKENS: 1_600,
  PROMPT_OVERHEAD_TOKENS: 1_050,
  MAX_INPUT_TITLE_CHARS: 200,
  MAX_INPUT_DESCRIPTION_CHARS: 500,
  MAX_INPUT_SITE_NAME_CHARS: 100,
  MAX_INPUT_LANGUAGE_CHARS: 24,
  MAX_INPUT_HOST_CHARS: 253,
  MAX_INPUT_TEXT_CHARS: 6_000,
  MAX_INPUT_PAYLOAD_BYTES: 7_500,
  MAX_PROVIDER_RESPONSE_BYTES: 32_768,
  MAX_SUGGESTED_TITLE_CHARS: 200,
  MAX_SUMMARY_CHARS: 800,
  MAX_PURPOSE_DETAIL_CHARS: 200,
  MAX_CATEGORY_SUGGESTIONS: 3,
  MAX_CATEGORY_SUGGESTION_CHARS: 60,
  MAX_TAG_SUGGESTIONS: 8,
  MAX_TAG_SUGGESTION_CHARS: 40,
  MAX_NEXT_ACTIONS: 5,
  MAX_NEXT_ACTION_CHARS: 160,
  MAX_DEADLINE_CANDIDATES: 3,
  MAX_DEADLINE_LABEL_CHARS: 120,
  MAX_DEADLINE_RAW_TEXT_CHARS: 120,
  MAX_DEADLINE_EVIDENCE_CHARS: 240,
  MAX_DEADLINE_TIME_CHARS: 40,
  MAX_DEADLINE_TZ_CHARS: 40,
  MAX_UNCERTAINTY_NOTES: 4,
  MAX_UNCERTAINTY_NOTE_CHARS: 200,
  MAX_PROVIDER_NAME_CHARS: 32,
  MAX_MODEL_NAME_CHARS: 128,
  USAGE_RETENTION_DAYS: 30,
} as const;

export interface AllowlistedAiInputSource {
  sourceHost: string | null;
  extractedTitle: string | null;
  extractedDescription: string | null;
  siteName: string | null;
  language: string | null;
  readableText: string | null;
}

export interface AllowlistedAiInput {
  sourceHost: string | null;
  title: string | null;
  description: string | null;
  siteName: string | null;
  language: string | null;
  excerpt: string;
}

function truncateClean(value: string | null | undefined, maxChars: number): string | null {
  if (!value) return null;
  const trimmed = value.replace(/\r\n?/g, "\n").trim();
  if (trimmed.length === 0) return null;
  return trimmed.length <= maxChars ? trimmed : trimmed.slice(0, maxChars).trimEnd();
}

const SENSITIVE_TEXT_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\b(?:sk-[a-zA-Z0-9]{20,}|gsk_[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|ghp_[a-zA-Z0-9]{30,}|glpat-[a-zA-Z0-9_-]{20,}|xox[baprs]-[a-zA-Z0-9-]{16,}|AIza[0-9A-Za-z_-]{35}|hf_[a-zA-Z0-9]{24,})\b/,
  /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{8,}\b/,
  /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^:\s]+:[^@\s]+@/i,
  /\bhttps?:\/\/[^/\s:@]+:[^@\s]+@[^\s"'<>]+/i,
];

const SENSITIVE_QUERY_PARAM_RE =
  /[?&](?:token|access_token|id_token|refresh_token|api_?key|key|secret|password|passwd|pwd|sig|signature|auth|authorization|session|sid|jwt|code|client_secret)=/i;

const INLINE_HTTP_URL_WITH_QUERY_RE = /\b(https?:\/\/[^\s"'<>?#]+)\?[^\s"'<>#]+/gi;

/**
 * Splits text cleanly by Unicode code points (never breaking surrogate pairs).
 */
export function truncateByCodePoints(value: string, maxCodePoints: number): string {
  if (maxCodePoints <= 0) return "";
  const cps = Array.from(value);
  if (cps.length <= maxCodePoints) return value;
  return cps.slice(0, maxCodePoints).join("").trimEnd();
}

/**
 * Conservatively redacts inline `http(s)://host/path?query` URLs inside extracted
 * webpage fields so query strings are never transmitted unnecessarily to third-party
 * AI providers.
 */
export function redactInlineQueryUrls(value: string): string {
  return value.replace(INLINE_HTTP_URL_WITH_QUERY_RE, "$1?[query-redacted]");
}

/**
 * Estimates a conservative upper bound of total tokens (input + system/schema + completion)
 * before dispatching to a provider. Uses `ceil(bytes / 2)` for serialized UTF-8 input
 * because multilingual / CJK / JSON-escaped text can approach ~2 UTF-8 bytes per token.
 * This is a conservative pre-dispatch estimate, NOT exact provider tokenizer billing.
 */
export function estimateMaxEnrichmentTokens(
  serializedInputBytes: number,
  maxCompletionTokens: number = AI_LIMITS.MAX_COMPLETION_TOKENS,
): number {
  const safeBytes = Math.max(0, Math.floor(serializedInputBytes));
  const safeCompletion = Math.max(0, Math.floor(maxCompletionTokens));
  return AI_LIMITS.PROMPT_OVERHEAD_TOKENS + Math.ceil(safeBytes / 2) + safeCompletion;
}

/**
 * Constructs a strictly allowlisted, bounded AI input object containing ONLY
 * extracted public webpage fields. Redacts inline query-bearing URLs in text fields.
 * Never accepts complete user or resource objects, private notes, emails, credentials,
 * or query-bearing `sourceHost`.
 */
export function buildAllowlistedAiInput(source: AllowlistedAiInputSource): AllowlistedAiInput {
  let safeHost = truncateClean(source.sourceHost, AI_LIMITS.MAX_INPUT_HOST_CHARS);
  if (
    safeHost &&
    (safeHost.includes("/") ||
      safeHost.includes("?") ||
      safeHost.includes("#") ||
      safeHost.includes("@"))
  ) {
    try {
      safeHost = new URL(safeHost.includes("://") ? safeHost : `https://${safeHost}`).hostname
        .toLowerCase()
        .slice(0, AI_LIMITS.MAX_INPUT_HOST_CHARS);
    } catch {
      safeHost = null;
    }
  }

  const sanitizeField = (val: string | null | undefined, max: number): string | null => {
    const cleaned = truncateClean(val, max);
    return cleaned ? redactInlineQueryUrls(cleaned) : null;
  };

  return {
    sourceHost: safeHost,
    title: sanitizeField(source.extractedTitle, AI_LIMITS.MAX_INPUT_TITLE_CHARS),
    description: sanitizeField(source.extractedDescription, AI_LIMITS.MAX_INPUT_DESCRIPTION_CHARS),
    siteName: sanitizeField(source.siteName, AI_LIMITS.MAX_INPUT_SITE_NAME_CHARS),
    language: truncateClean(source.language, AI_LIMITS.MAX_INPUT_LANGUAGE_CHARS),
    excerpt: sanitizeField(source.readableText, AI_LIMITS.MAX_INPUT_TEXT_CHARS) ?? "",
  };
}

/**
 * Conservative screening across ALL SIX transmitted fields (`sourceHost`, `title`,
 * `description`, `siteName`, `language`, `excerpt`) for accidentally embedded
 * credentials, tokens, userinfo URIs, or sensitive query-bearing URLs BEFORE
 * redaction or dispatch to a third-party AI provider.
 * NOTE: Heuristic screening cannot detect every arbitrary secret or personal datum.
 */
export function hasPotentialSensitiveContent(
  input: AllowlistedAiInput | AllowlistedAiInputSource,
): boolean {
  const fields: Array<string | null | undefined> =
    "excerpt" in input
      ? [
          input.sourceHost,
          input.title,
          input.description,
          input.siteName,
          input.language,
          input.excerpt,
        ]
      : [
          input.sourceHost,
          input.extractedTitle,
          input.extractedDescription,
          input.siteName,
          input.language,
          input.readableText,
        ];

  // Hostname itself must never carry query, fragment, path, or userinfo.
  const host = fields[0];
  if (host && (host.includes("?") || host.includes("#") || host.includes("@"))) {
    return true;
  }

  for (const field of fields) {
    if (!field) continue;
    for (const pattern of SENSITIVE_TEXT_PATTERNS) {
      if (pattern.test(field)) {
        return true;
      }
    }
    if (SENSITIVE_QUERY_PARAM_RE.test(field)) {
      return true;
    }
  }
  return false;
}

export function describeAiErrorCode(code: string | null | undefined): string | null {
  if (!code) return null;
  switch (code) {
    case "AI_DISABLED":
      return "AI enrichment is currently disabled on this server.";
    case "AI_CONSENT_REQUIRED":
      return "Enable optional AI enrichment in Account settings to generate suggestions.";
    case "EXTRACTION_NOT_READY":
      return "Waiting for webpage details to be extracted before enriching.";
    case "EXTRACTION_EMPTY":
      return "Not enough readable webpage text was extracted for AI enrichment.";
    case "SENSITIVE_CONTENT_SKIPPED":
      return "Skipped AI enrichment because this page appeared to contain token-like or credential-like text.";
    case "INPUT_TOO_LARGE":
      return "Extracted webpage metadata exceeded the safe AI input size limit.";
    case "GLOBAL_RPM_LIMIT":
      return "AI service is temporarily busy. Enrichment will retry shortly.";
    case "GLOBAL_RPD_LIMIT":
      return "Daily server AI enrichment request budget has been reached. Try again tomorrow.";
    case "GLOBAL_TPM_LIMIT":
      return "AI token throughput limit reached temporarily. Enrichment will retry shortly.";
    case "GLOBAL_TPD_LIMIT":
      return "Daily server AI token budget has been reached. Try again tomorrow.";
    case "USER_DAILY_LIMIT":
      return "You have reached your daily AI enrichment limit. Try again tomorrow.";
    case "QUOTA_EXCEEDED":
      return "You have too many pending AI enrichment requests. Please wait for them to finish.";
    case "QUEUE_FULL":
      return "The AI enrichment queue is temporarily full. Your link remains saved safely.";
    case "RETRY_COOLDOWN":
      return "Please wait a moment before retrying AI enrichment for this link.";
    case "PROVIDER_RATE_LIMITED":
      return "The AI provider is temporarily rate-limited. Enrichment will retry automatically.";
    case "PROVIDER_QUOTA_EXHAUSTED":
      return "The AI provider free-tier quota is exhausted for now. Try again later.";
    case "PROVIDER_TIMEOUT":
      return "The AI provider took too long to respond.";
    case "PROVIDER_OUTPUT_TRUNCATED":
      return "The AI response was cut short before finishing. You can retry later or edit details manually.";
    case "PROVIDER_CONTENT_FILTERED":
      return "The AI provider declined to generate suggestions for this page.";
    case "INVALID_AI_OUTPUT":
    case "RESPONSE_TOO_LARGE":
      return "The AI provider returned an unexpected response and it was safely discarded.";
    case "PROVIDER_AUTH_ERROR":
    case "PROVIDER_UNAVAILABLE":
    case "PROVIDER_REQUEST_FAILED":
      return "The AI enrichment service is currently unavailable. Your link remains fully usable manually.";
    case "STALE_GENERATION":
    case "ENRICHMENT_CANCELLED":
      return "AI enrichment was cancelled because this link changed or AI was disabled.";
    case "RETRIES_EXHAUSTED":
      return "AI enrichment failed after several attempts. You can retry later or edit details manually.";
    default:
      return "AI enrichment could not be completed. You can retry later or edit details manually.";
  }
}

/**
 * Normalises a user/AI label locally for duplicate-avoiding matching against
 * existing user-created categories or tags (never transmitted to the provider).
 */
export function normalizeOrganisationCandidate(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export function isIsoCalendarDateValid(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && isValidCalendarDate(value);
}

/**
 * Returns true strictly when an exact YYYY-MM-DD candidate is strictly before
 * the provided UTC date (`todayUtcIso`, e.g. `2026-12-25`).
 */
export function isDeadlineDateExpired(dateIso: string | null, todayUtcIso: string): boolean {
  if (!dateIso || !isIsoCalendarDateValid(dateIso)) return false;
  return dateIso < todayUtcIso;
}
