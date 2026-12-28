import {
  formatZodIssues,
  isValidEmailFormat,
  logLevelSchema,
  nodeEnvSchema,
  normalizeEmail,
} from "@saved-resources/shared";
import { z } from "zod";
import { parseTrustedProxyCidr, type ParsedCidr } from "./proxy-ip.js";

const booleanStringSchema = z.enum(["true", "false"]).transform((value) => value === "true");

const emailTransportSchema = z.enum(["local-outbox", "memory", "brevo", "unconfigured"]);
const aiProviderSchema = z.enum(["disabled", "groq", "test-deterministic"]);
const reminderEmailTransportSchema = z.enum(["disabled", "local-outbox", "memory", "brevo"]);

export type EmailTransportMode = z.infer<typeof emailTransportSchema>;
export type ApiAiProviderMode = z.infer<typeof aiProviderSchema>;

const FORBIDDEN_PLACEHOLDER_SECRETS = new Set([
  "changeme",
  "secret",
  "development-secret",
  "replace-me",
  "your-secret-here",
]);

function parseStrictOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const apiConfigSchema = z
  .object({
    NODE_ENV: nodeEnvSchema.default("development"),
    LOG_LEVEL: logLevelSchema.default("info"),
    API_HOST: z.string().trim().min(1, "Must not be empty").optional(),
    API_PORT: z.coerce
      .number()
      .int("Must be an integer")
      .min(1, "Must be between 1 and 65535")
      .max(65535, "Must be between 1 and 65535")
      .optional(),
    PORT: z.coerce
      .number()
      .int("Must be an integer")
      .min(1, "Must be between 1 and 65535")
      .max(65535, "Must be between 1 and 65535")
      .optional(),
    SERVE_STATIC_WEB: booleanStringSchema.optional(),
    WEB_DIST_DIR: z.string().trim().min(1).max(512).optional(),
    API_DOCS_ENABLED: booleanStringSchema.optional(),
    BETTER_AUTH_SECRET: z.string().min(32, "Must be at least 32 characters").max(512).optional(),
    APP_PUBLIC_ORIGIN: z.string().trim().min(1).optional(),
    API_PUBLIC_ORIGIN: z.string().trim().min(1).optional(),
    TRUSTED_ORIGINS: z.string().trim().optional(),
    AUTH_TRUST_PROXY: booleanStringSchema.default(false),
    TRUSTED_PROXY_CIDRS: z.string().trim().optional(),
    AUTH_HASH_CONCURRENCY_MAX: z.coerce.number().int().min(1).max(16).default(2),
    AUTH_HASH_QUEUE_MAX: z.coerce.number().int().min(0).max(64).default(4),
    EMAIL_TRANSPORT: emailTransportSchema.optional(),
    EMAIL_OUTBOX_DIR: z.string().trim().min(1).max(260).optional(),
    BREVO_API_KEY: z.string().trim().min(16, "Must be at least 16 characters").max(512).optional(),
    EMAIL_FROM_ADDRESS: z.string().trim().max(254).optional(),
    EMAIL_FROM_NAME: z.string().trim().min(1).max(80).optional(),
    EMAIL_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(500).max(15000).default(5000),
    BETA_ALLOWLIST_ENABLED: booleanStringSchema.default(false),
    BETA_ALLOWED_EMAILS: z.string().optional(),
    WORKER_DISPATCH_ENABLED: booleanStringSchema.default(false),
    WORKER_DISPATCH_SECRET: z
      .string()
      .min(32, "Must be at least 32 characters")
      .max(512)
      .optional(),
    WORKER_DISPATCH_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(55000),
    WORKER_DISPATCH_MIN_INTERVAL_MS: z.coerce.number().int().min(0).max(3600000).default(60000),
    IMMEDIATE_WORKER_DISPATCH_ENABLED: booleanStringSchema.optional(),
    WORKER_IMMEDIATE_COALESCE_MS: z.coerce.number().int().min(0).max(10000).default(750),
    WORKER_IMMEDIATE_MIN_INTERVAL_MS: z.coerce.number().int().min(0).max(60000).default(5000),
    WORKER_IMMEDIATE_MAX_FOLLOW_UPS: z.coerce.number().int().min(0).max(10).default(3),
    WORKER_IMMEDIATE_FAILURE_COOLDOWN_MS: z.coerce.number().int().min(0).max(300000).default(30000),
    WORKER_MAX_OLD_SPACE_MB: z.coerce.number().int().min(64).max(256).default(160),
    OPS_METRICS_ENABLED: booleanStringSchema.default(false),
    OPS_METRICS_SECRET: z.string().min(32, "Must be at least 32 characters").max(512).optional(),
    AI_PROVIDER: aiProviderSchema.optional(),
    AI_ENRICHMENT_ENABLED: booleanStringSchema.optional(),
    AI_API_KEY: z.string().trim().min(1).max(256).optional(),
    REMINDER_EMAIL_TRANSPORT: reminderEmailTransportSchema.optional(),
    REMINDER_BREVO_API_KEY: z.string().trim().min(16).max(512).optional(),
    REMINDER_EMAIL_FROM_ADDRESS: z.string().trim().max(254).optional(),
    OWNER_ADMIN_ENABLED: booleanStringSchema.default(false),
    OWNER_USER_ID: z.string().trim().min(1).max(128).optional(),
    OWNER_EXPECTED_EMAIL: z.string().trim().max(254).optional(),
    OWNER_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(10).max(86400).default(60),
    OWNER_RATE_LIMIT_READ_MAX: z.coerce.number().int().min(1).max(1000).default(60),
    SESSION_EXPIRES_IN_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .max(30 * 24 * 3600)
      .default(7 * 24 * 3600),
    SESSION_UPDATE_AGE_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(7 * 24 * 3600)
      .default(24 * 3600),
    SESSION_ABSOLUTE_MAX_SECONDS: z.coerce
      .number()
      .int()
      .min(3600)
      .max(90 * 24 * 3600)
      .default(30 * 24 * 3600),
    SESSION_FRESH_AGE_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(24 * 3600)
      .default(3600),
    EMAIL_VERIFICATION_EXPIRES_IN_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .max(7 * 24 * 3600)
      .default(24 * 3600),
    PASSWORD_RESET_EXPIRES_IN_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .max(24 * 3600)
      .default(1800),
    AUTH_RATE_LIMIT_ENABLED: booleanStringSchema.default(true),
    AUTH_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(10).max(86400).default(900),
    AUTH_RATE_LIMIT_SIGN_IN_MAX: z.coerce.number().int().min(2).max(1000).default(10),
    AUTH_RATE_LIMIT_REGISTER_MAX: z.coerce.number().int().min(2).max(1000).default(10),
    AUTH_RATE_LIMIT_EMAIL_MAX: z.coerce.number().int().min(1).max(100).default(5),
    CATEGORY_QUOTA_PER_USER: z.coerce.number().int().min(1).max(1000).default(100),
    TAG_QUOTA_PER_USER: z.coerce.number().int().min(1).max(5000).default(500),
    BULK_WRITE_MAX: z.coerce.number().int().min(1).max(60).default(10),
    RESOURCE_QUOTA_PER_USER: z.coerce.number().int().min(1).max(100000).default(1000),
    RESOURCE_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(10).max(86400).default(60),
    RESOURCE_RATE_LIMIT_READ_MAX: z.coerce.number().int().min(1).max(10000).default(120),
    RESOURCE_RATE_LIMIT_WRITE_MAX: z.coerce.number().int().min(1).max(10000).default(60),
  })
  .superRefine((data, ctx) => {
    const defaultOrigin = "http://127.0.0.1:5173";
    const appOriginRaw = data.APP_PUBLIC_ORIGIN ?? defaultOrigin;
    const appOrigin = parseStrictOrigin(appOriginRaw);
    if (!appOrigin) {
      ctx.addIssue({
        code: "custom",
        path: ["APP_PUBLIC_ORIGIN"],
        message: "Must be a valid HTTP(S) origin with no path, query, or fragment",
      });
      return;
    }

    const apiOriginRaw = data.API_PUBLIC_ORIGIN ?? appOrigin;
    const apiOrigin = parseStrictOrigin(apiOriginRaw);
    if (!apiOrigin) {
      ctx.addIssue({
        code: "custom",
        path: ["API_PUBLIC_ORIGIN"],
        message: "Must be a valid HTTP(S) origin with no path, query, or fragment",
      });
      return;
    }

    if (data.TRUSTED_ORIGINS) {
      const entries = data.TRUSTED_ORIGINS.split(",")
        .map((v) => v.trim())
        .filter((v) => v.length > 0);
      for (const entry of entries) {
        if (entry === "*" || !parseStrictOrigin(entry)) {
          ctx.addIssue({
            code: "custom",
            path: ["TRUSTED_ORIGINS"],
            message: "Must contain only explicit HTTP(S) origins (wildcards forbidden)",
          });
          break;
        }
      }
    }

    if (data.BETTER_AUTH_SECRET) {
      const lower = data.BETTER_AUTH_SECRET.toLowerCase();
      if (FORBIDDEN_PLACEHOLDER_SECRETS.has(lower) || /^(.)\1+$/.test(data.BETTER_AUTH_SECRET)) {
        ctx.addIssue({
          code: "custom",
          path: ["BETTER_AUTH_SECRET"],
          message: "Must be a cryptographically random secret, not a placeholder or repeated value",
        });
      }
    }

    if (data.SESSION_ABSOLUTE_MAX_SECONDS < data.SESSION_EXPIRES_IN_SECONDS) {
      ctx.addIssue({
        code: "custom",
        path: ["SESSION_ABSOLUTE_MAX_SECONDS"],
        message: "Must be greater than or equal to SESSION_EXPIRES_IN_SECONDS",
      });
    }

    const parsedTrustedProxyCidrs: ParsedCidr[] = [];
    if (data.TRUSTED_PROXY_CIDRS) {
      const entries = data.TRUSTED_PROXY_CIDRS.split(",")
        .map((v) => v.trim())
        .filter((v) => v.length > 0);
      for (const entry of entries) {
        const parsed = parseTrustedProxyCidr(entry);
        if (!parsed) {
          ctx.addIssue({
            code: "custom",
            path: ["TRUSTED_PROXY_CIDRS"],
            message:
              "Must contain only valid IPv4/IPv6 addresses or non-zero-prefix CIDRs (0.0.0.0/0 and ::/0 forbidden)",
          });
          break;
        }
        parsedTrustedProxyCidrs.push(parsed);
      }
    }

    if (data.PORT !== undefined && data.API_PORT !== undefined && data.PORT !== data.API_PORT) {
      ctx.addIssue({
        code: "custom",
        path: ["API_PORT"],
        message: "Conflicts with PORT; specify only one or ensure both match exactly",
      });
    }

    if (data.EMAIL_FROM_ADDRESS && !isValidEmailFormat(data.EMAIL_FROM_ADDRESS)) {
      ctx.addIssue({
        code: "custom",
        path: ["EMAIL_FROM_ADDRESS"],
        message: "Must be a valid email address",
      });
    }

    if (data.EMAIL_FROM_NAME && hasControlChars(data.EMAIL_FROM_NAME)) {
      ctx.addIssue({
        code: "custom",
        path: ["EMAIL_FROM_NAME"],
        message: "Must not contain control characters",
      });
    }

    const effectiveTransportPreview: EmailTransportMode =
      data.EMAIL_TRANSPORT ??
      (data.NODE_ENV === "test"
        ? "memory"
        : data.NODE_ENV === "production"
          ? "unconfigured"
          : "local-outbox");

    if (effectiveTransportPreview === "brevo") {
      if (!data.BREVO_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["BREVO_API_KEY"],
          message: "Required when EMAIL_TRANSPORT=brevo",
        });
      }
      if (!data.EMAIL_FROM_ADDRESS || !isValidEmailFormat(data.EMAIL_FROM_ADDRESS)) {
        ctx.addIssue({
          code: "custom",
          path: ["EMAIL_FROM_ADDRESS"],
          message: "A valid verified sender email is required when EMAIL_TRANSPORT=brevo",
        });
      }
    }

    if (data.BETA_ALLOWLIST_ENABLED) {
      const rawList = data.BETA_ALLOWED_EMAILS?.trim() ?? "";
      if (!rawList) {
        ctx.addIssue({
          code: "custom",
          path: ["BETA_ALLOWED_EMAILS"],
          message: "Must contain at least one valid email when BETA_ALLOWLIST_ENABLED=true",
        });
      } else {
        const entries = rawList.split(",");
        for (const entry of entries) {
          const normalized = normalizeEmail(entry);
          if (!normalized || !isValidEmailFormat(normalized)) {
            ctx.addIssue({
              code: "custom",
              path: ["BETA_ALLOWED_EMAILS"],
              message: "Contains an empty or malformed email address entry",
            });
            break;
          }
        }
      }
    }

    if (data.WORKER_DISPATCH_ENABLED) {
      if (!data.WORKER_DISPATCH_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["WORKER_DISPATCH_SECRET"],
          message: "Required when WORKER_DISPATCH_ENABLED=true (minimum 32 characters)",
        });
      }
      if (data.BETTER_AUTH_SECRET && data.WORKER_DISPATCH_SECRET === data.BETTER_AUTH_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["WORKER_DISPATCH_SECRET"],
          message: "Must be distinct from BETTER_AUTH_SECRET",
        });
      }
    }

    if (data.OPS_METRICS_ENABLED) {
      if (!data.OPS_METRICS_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["OPS_METRICS_SECRET"],
          message: "Required when OPS_METRICS_ENABLED=true (minimum 32 characters)",
        });
      }
      if (data.BETTER_AUTH_SECRET && data.OPS_METRICS_SECRET === data.BETTER_AUTH_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["OPS_METRICS_SECRET"],
          message: "Must be distinct from BETTER_AUTH_SECRET",
        });
      }
    }

    // FIX-S19R-06: All three internal/auth secrets must be pairwise distinct.
    if (
      data.WORKER_DISPATCH_ENABLED &&
      data.OPS_METRICS_ENABLED &&
      data.WORKER_DISPATCH_SECRET &&
      data.OPS_METRICS_SECRET &&
      data.WORKER_DISPATCH_SECRET === data.OPS_METRICS_SECRET
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["OPS_METRICS_SECRET"],
        message: "Must be distinct from WORKER_DISPATCH_SECRET",
      });
    }

    // FIX-S19R-04: Reconcile AI_PROVIDER and AI_ENRICHMENT_ENABLED with zero contradictions.
    const explicitProvider = data.AI_PROVIDER;
    const explicitAiFlag = data.AI_ENRICHMENT_ENABLED;
    const effectiveProvider: ApiAiProviderMode = explicitProvider ?? "disabled";
    if (data.NODE_ENV === "production" && effectiveProvider === "test-deterministic") {
      ctx.addIssue({
        code: "custom",
        path: ["AI_PROVIDER"],
        message: "test-deterministic provider is strictly forbidden in production",
      });
    }
    if (explicitAiFlag === true && effectiveProvider === "disabled") {
      ctx.addIssue({
        code: "custom",
        path: ["AI_ENRICHMENT_ENABLED"],
        message: "Cannot be true when AI_PROVIDER is disabled or unset",
      });
    }
    if (explicitAiFlag === false && effectiveProvider !== "disabled") {
      ctx.addIssue({
        code: "custom",
        path: ["AI_ENRICHMENT_ENABLED"],
        message: "Cannot be false when an active AI_PROVIDER is configured",
      });
    }
    if (effectiveProvider === "groq" && !data.AI_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["AI_API_KEY"],
        message: "AI_API_KEY is required when AI_PROVIDER=groq",
      });
    }

    // FIX-S19R-06: Validate enabled worker reminder-email settings before accepting prod traffic.
    if (data.NODE_ENV === "production" && data.WORKER_DISPATCH_ENABLED) {
      const remTransport = data.REMINDER_EMAIL_TRANSPORT ?? "disabled";
      if (remTransport === "local-outbox" || remTransport === "memory") {
        ctx.addIssue({
          code: "custom",
          path: ["REMINDER_EMAIL_TRANSPORT"],
          message: "Development and test reminder email transports are forbidden in production",
        });
      }
      if (remTransport === "brevo") {
        if (!data.REMINDER_BREVO_API_KEY) {
          ctx.addIssue({
            code: "custom",
            path: ["REMINDER_BREVO_API_KEY"],
            message: "Required when REMINDER_EMAIL_TRANSPORT=brevo",
          });
        }
        if (
          !data.REMINDER_EMAIL_FROM_ADDRESS ||
          !isValidEmailFormat(normalizeEmail(data.REMINDER_EMAIL_FROM_ADDRESS))
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["REMINDER_EMAIL_FROM_ADDRESS"],
            message:
              "A valid verified sender email is required when REMINDER_EMAIL_TRANSPORT=brevo",
          });
        }
      }
    }

    if (data.OWNER_ADMIN_ENABLED) {
      if (!data.OWNER_USER_ID || hasControlChars(data.OWNER_USER_ID)) {
        ctx.addIssue({
          code: "custom",
          path: ["OWNER_USER_ID"],
          message: "Required valid user ID when OWNER_ADMIN_ENABLED=true",
        });
      }
      if (data.OWNER_EXPECTED_EMAIL) {
        const normalized = normalizeEmail(data.OWNER_EXPECTED_EMAIL);
        if (!normalized || !isValidEmailFormat(normalized)) {
          ctx.addIssue({
            code: "custom",
            path: ["OWNER_EXPECTED_EMAIL"],
            message: "Must be a valid email address when provided",
          });
        }
      }
    } else if (data.OWNER_EXPECTED_EMAIL) {
      const normalized = normalizeEmail(data.OWNER_EXPECTED_EMAIL);
      if (!normalized || !isValidEmailFormat(normalized)) {
        ctx.addIssue({
          code: "custom",
          path: ["OWNER_EXPECTED_EMAIL"],
          message: "Must be a valid email address when provided",
        });
      }
    }

    if (data.AUTH_TRUST_PROXY && parsedTrustedProxyCidrs.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["TRUSTED_PROXY_CIDRS"],
        message: "Must specify at least one valid proxy IP/CIDR entry when AUTH_TRUST_PROXY=true",
      });
    }

    if (data.NODE_ENV === "production") {
      if (!data.AUTH_RATE_LIMIT_ENABLED) {
        ctx.addIssue({
          code: "custom",
          path: ["AUTH_RATE_LIMIT_ENABLED"],
          message: "Authentication rate limiting cannot be disabled in production",
        });
      }
      if (!data.BETTER_AUTH_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["BETTER_AUTH_SECRET"],
          message: "Required in production (minimum 32 characters)",
        });
      }
      if (!data.APP_PUBLIC_ORIGIN || !appOrigin.startsWith("https://")) {
        ctx.addIssue({
          code: "custom",
          path: ["APP_PUBLIC_ORIGIN"],
          message: "Must be an explicit https:// origin in production",
        });
      }
      if (!apiOrigin.startsWith("https://")) {
        ctx.addIssue({
          code: "custom",
          path: ["API_PUBLIC_ORIGIN"],
          message: "Must be an explicit https:// origin in production",
        });
      }
      const effectiveTransport = data.EMAIL_TRANSPORT ?? "unconfigured";
      if (effectiveTransport === "local-outbox" || effectiveTransport === "memory") {
        ctx.addIssue({
          code: "custom",
          path: ["EMAIL_TRANSPORT"],
          message: "Development and test email transports are forbidden in production",
        });
      }
      if (effectiveTransport === "unconfigured") {
        ctx.addIssue({
          code: "custom",
          path: ["EMAIL_TRANSPORT"],
          message: "A production email provider must be configured before running in production",
        });
      }
    } else if (
      data.APP_PUBLIC_ORIGIN &&
      !appOrigin.startsWith("https://") &&
      !isLoopbackOrigin(appOrigin)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["APP_PUBLIC_ORIGIN"],
        message: "Non-HTTPS origins are permitted only for loopback local development",
      });
    }
  })
  .transform((data) => {
    const appOrigin = parseStrictOrigin(data.APP_PUBLIC_ORIGIN ?? "http://127.0.0.1:5173")!;
    const apiOrigin = parseStrictOrigin(data.API_PUBLIC_ORIGIN ?? appOrigin)!;
    const extraOrigins = (data.TRUSTED_ORIGINS ?? "")
      .split(",")
      .map((v) => v.trim())
      .filter((v) => v.length > 0)
      .map((v) => parseStrictOrigin(v)!)
      .filter(Boolean);
    const trustedOrigins = [...new Set([appOrigin, apiOrigin, ...extraOrigins])];
    const emailTransport: EmailTransportMode =
      data.EMAIL_TRANSPORT ??
      (data.NODE_ENV === "test"
        ? "memory"
        : data.NODE_ENV === "production"
          ? "unconfigured"
          : "local-outbox");

    // Authoritative proxy trust: when AUTH_TRUST_PROXY is false, discard all
    // configured CIDRs so forwarded headers can never influence client identity.
    const trustedProxyCidrs: ParsedCidr[] = data.AUTH_TRUST_PROXY
      ? (data.TRUSTED_PROXY_CIDRS ?? "")
          .split(",")
          .map((v) => v.trim())
          .filter((v) => v.length > 0)
          .map((v) => parseTrustedProxyCidr(v)!)
          .filter(Boolean)
      : [];

    const betaAllowedEmails = data.BETA_ALLOWLIST_ENABLED
      ? new Set(
          (data.BETA_ALLOWED_EMAILS ?? "")
            .split(",")
            .map((entry) => normalizeEmail(entry))
            .filter((entry) => entry.length > 0),
        )
      : new Set<string>();

    const effectiveHost =
      data.API_HOST ?? (data.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");
    const effectivePort = data.PORT ?? data.API_PORT ?? 3001;

    return {
      NODE_ENV: data.NODE_ENV,
      LOG_LEVEL: data.LOG_LEVEL,
      API_HOST: effectiveHost,
      API_PORT: effectivePort,
      SERVE_STATIC_WEB: data.SERVE_STATIC_WEB ?? data.NODE_ENV === "production",
      WEB_DIST_DIR: data.WEB_DIST_DIR,
      API_DOCS_ENABLED: data.API_DOCS_ENABLED ?? data.NODE_ENV !== "production",
      BETTER_AUTH_SECRET: data.BETTER_AUTH_SECRET,
      APP_PUBLIC_ORIGIN: appOrigin,
      API_PUBLIC_ORIGIN: apiOrigin,
      TRUSTED_ORIGINS: trustedOrigins,
      AUTH_TRUST_PROXY: data.AUTH_TRUST_PROXY,
      TRUSTED_PROXY_CIDRS: trustedProxyCidrs,
      AUTH_HASH_CONCURRENCY_MAX: data.AUTH_HASH_CONCURRENCY_MAX,
      AUTH_HASH_QUEUE_MAX: data.AUTH_HASH_QUEUE_MAX,
      EMAIL_TRANSPORT: emailTransport,
      EMAIL_OUTBOX_DIR: data.EMAIL_OUTBOX_DIR,
      BREVO_API_KEY: data.BREVO_API_KEY,
      EMAIL_FROM_ADDRESS: data.EMAIL_FROM_ADDRESS
        ? normalizeEmail(data.EMAIL_FROM_ADDRESS)
        : undefined,
      EMAIL_FROM_NAME: data.EMAIL_FROM_NAME ?? "SaveDue",
      EMAIL_REQUEST_TIMEOUT_MS: data.EMAIL_REQUEST_TIMEOUT_MS,
      BETA_ALLOWLIST_ENABLED: data.BETA_ALLOWLIST_ENABLED,
      BETA_ALLOWED_EMAILS: betaAllowedEmails,
      WORKER_DISPATCH_ENABLED: data.WORKER_DISPATCH_ENABLED,
      WORKER_DISPATCH_SECRET: data.WORKER_DISPATCH_ENABLED
        ? data.WORKER_DISPATCH_SECRET
        : undefined,
      WORKER_DISPATCH_TIMEOUT_MS: data.WORKER_DISPATCH_TIMEOUT_MS,
      WORKER_DISPATCH_MIN_INTERVAL_MS: data.WORKER_DISPATCH_MIN_INTERVAL_MS,
      IMMEDIATE_WORKER_DISPATCH_ENABLED: data.WORKER_DISPATCH_ENABLED
        ? (data.IMMEDIATE_WORKER_DISPATCH_ENABLED ?? true)
        : false,
      WORKER_IMMEDIATE_COALESCE_MS: data.WORKER_IMMEDIATE_COALESCE_MS,
      WORKER_IMMEDIATE_MIN_INTERVAL_MS: data.WORKER_IMMEDIATE_MIN_INTERVAL_MS,
      WORKER_IMMEDIATE_MAX_FOLLOW_UPS: data.WORKER_IMMEDIATE_MAX_FOLLOW_UPS,
      WORKER_IMMEDIATE_FAILURE_COOLDOWN_MS: data.WORKER_IMMEDIATE_FAILURE_COOLDOWN_MS,
      WORKER_MAX_OLD_SPACE_MB: data.WORKER_MAX_OLD_SPACE_MB,
      OPS_METRICS_ENABLED: data.OPS_METRICS_ENABLED,
      OPS_METRICS_SECRET: data.OPS_METRICS_ENABLED ? data.OPS_METRICS_SECRET : undefined,
      AI_PROVIDER: data.AI_PROVIDER ?? ("disabled" as ApiAiProviderMode),
      AI_ENRICHMENT_CONFIGURED:
        data.AI_PROVIDER !== undefined || data.AI_ENRICHMENT_ENABLED !== undefined,
      AI_ENRICHMENT_ENABLED:
        data.AI_PROVIDER !== undefined ? data.AI_PROVIDER !== "disabled" : false,
      OWNER_ADMIN_ENABLED: data.OWNER_ADMIN_ENABLED,
      OWNER_USER_ID: data.OWNER_ADMIN_ENABLED ? data.OWNER_USER_ID : undefined,
      OWNER_EXPECTED_EMAIL:
        data.OWNER_ADMIN_ENABLED && data.OWNER_EXPECTED_EMAIL
          ? normalizeEmail(data.OWNER_EXPECTED_EMAIL)
          : undefined,
      OWNER_RATE_LIMIT_WINDOW_SECONDS: data.OWNER_RATE_LIMIT_WINDOW_SECONDS,
      OWNER_RATE_LIMIT_READ_MAX: data.OWNER_RATE_LIMIT_READ_MAX,
      SESSION_EXPIRES_IN_SECONDS: data.SESSION_EXPIRES_IN_SECONDS,
      SESSION_UPDATE_AGE_SECONDS: data.SESSION_UPDATE_AGE_SECONDS,
      SESSION_ABSOLUTE_MAX_SECONDS: data.SESSION_ABSOLUTE_MAX_SECONDS,
      SESSION_FRESH_AGE_SECONDS: data.SESSION_FRESH_AGE_SECONDS,
      EMAIL_VERIFICATION_EXPIRES_IN_SECONDS: data.EMAIL_VERIFICATION_EXPIRES_IN_SECONDS,
      PASSWORD_RESET_EXPIRES_IN_SECONDS: data.PASSWORD_RESET_EXPIRES_IN_SECONDS,
      AUTH_RATE_LIMIT_ENABLED: data.AUTH_RATE_LIMIT_ENABLED,
      AUTH_RATE_LIMIT_WINDOW_SECONDS: data.AUTH_RATE_LIMIT_WINDOW_SECONDS,
      AUTH_RATE_LIMIT_SIGN_IN_MAX: data.AUTH_RATE_LIMIT_SIGN_IN_MAX,
      AUTH_RATE_LIMIT_REGISTER_MAX: data.AUTH_RATE_LIMIT_REGISTER_MAX,
      AUTH_RATE_LIMIT_EMAIL_MAX: data.AUTH_RATE_LIMIT_EMAIL_MAX,
      CATEGORY_QUOTA_PER_USER: data.CATEGORY_QUOTA_PER_USER,
      TAG_QUOTA_PER_USER: data.TAG_QUOTA_PER_USER,
      BULK_WRITE_MAX: data.BULK_WRITE_MAX,
      RESOURCE_QUOTA_PER_USER: data.RESOURCE_QUOTA_PER_USER,
      RESOURCE_RATE_LIMIT_WINDOW_SECONDS: data.RESOURCE_RATE_LIMIT_WINDOW_SECONDS,
      RESOURCE_RATE_LIMIT_READ_MAX: data.RESOURCE_RATE_LIMIT_READ_MAX,
      RESOURCE_RATE_LIMIT_WRITE_MAX: data.RESOURCE_RATE_LIMIT_WRITE_MAX,
    };
  });

export type ApiConfig = z.infer<typeof apiConfigSchema>;

/**
 * Validates API process environment variables once at startup.
 * Throws a sanitised error message without echoing raw variable values.
 */
export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const result = apiConfigSchema.safeParse({
    NODE_ENV: env.NODE_ENV || undefined,
    LOG_LEVEL: env.LOG_LEVEL || undefined,
    API_HOST: env.API_HOST || undefined,
    API_PORT: env.API_PORT || undefined,
    PORT: env.PORT || undefined,
    SERVE_STATIC_WEB: env.SERVE_STATIC_WEB || undefined,
    WEB_DIST_DIR: env.WEB_DIST_DIR || undefined,
    API_DOCS_ENABLED: env.API_DOCS_ENABLED || undefined,
    BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET || undefined,
    APP_PUBLIC_ORIGIN: env.APP_PUBLIC_ORIGIN || undefined,
    API_PUBLIC_ORIGIN: env.API_PUBLIC_ORIGIN || undefined,
    TRUSTED_ORIGINS: env.TRUSTED_ORIGINS || undefined,
    AUTH_TRUST_PROXY: env.AUTH_TRUST_PROXY || undefined,
    TRUSTED_PROXY_CIDRS: env.TRUSTED_PROXY_CIDRS || undefined,
    AUTH_HASH_CONCURRENCY_MAX: env.AUTH_HASH_CONCURRENCY_MAX || undefined,
    AUTH_HASH_QUEUE_MAX: env.AUTH_HASH_QUEUE_MAX || undefined,
    EMAIL_TRANSPORT: env.EMAIL_TRANSPORT || undefined,
    EMAIL_OUTBOX_DIR: env.EMAIL_OUTBOX_DIR || undefined,
    BREVO_API_KEY: env.BREVO_API_KEY || undefined,
    EMAIL_FROM_ADDRESS: env.EMAIL_FROM_ADDRESS || undefined,
    EMAIL_FROM_NAME: env.EMAIL_FROM_NAME || undefined,
    EMAIL_REQUEST_TIMEOUT_MS: env.EMAIL_REQUEST_TIMEOUT_MS || undefined,
    BETA_ALLOWLIST_ENABLED: env.BETA_ALLOWLIST_ENABLED || undefined,
    BETA_ALLOWED_EMAILS: env.BETA_ALLOWED_EMAILS,
    WORKER_DISPATCH_ENABLED: env.WORKER_DISPATCH_ENABLED || undefined,
    WORKER_DISPATCH_SECRET: env.WORKER_DISPATCH_SECRET || undefined,
    WORKER_DISPATCH_TIMEOUT_MS: env.WORKER_DISPATCH_TIMEOUT_MS || undefined,
    WORKER_DISPATCH_MIN_INTERVAL_MS: env.WORKER_DISPATCH_MIN_INTERVAL_MS || undefined,
    IMMEDIATE_WORKER_DISPATCH_ENABLED: env.IMMEDIATE_WORKER_DISPATCH_ENABLED || undefined,
    WORKER_IMMEDIATE_COALESCE_MS: env.WORKER_IMMEDIATE_COALESCE_MS || undefined,
    WORKER_IMMEDIATE_MIN_INTERVAL_MS: env.WORKER_IMMEDIATE_MIN_INTERVAL_MS || undefined,
    WORKER_IMMEDIATE_MAX_FOLLOW_UPS: env.WORKER_IMMEDIATE_MAX_FOLLOW_UPS || undefined,
    WORKER_IMMEDIATE_FAILURE_COOLDOWN_MS: env.WORKER_IMMEDIATE_FAILURE_COOLDOWN_MS || undefined,
    WORKER_MAX_OLD_SPACE_MB: env.WORKER_MAX_OLD_SPACE_MB || undefined,
    OPS_METRICS_ENABLED: env.OPS_METRICS_ENABLED || undefined,
    OPS_METRICS_SECRET: env.OPS_METRICS_SECRET || undefined,
    AI_PROVIDER: env.AI_PROVIDER || undefined,
    AI_ENRICHMENT_ENABLED: env.AI_ENRICHMENT_ENABLED || undefined,
    AI_API_KEY: env.AI_API_KEY || undefined,
    REMINDER_EMAIL_TRANSPORT: env.REMINDER_EMAIL_TRANSPORT || undefined,
    REMINDER_BREVO_API_KEY: env.REMINDER_BREVO_API_KEY || undefined,
    REMINDER_EMAIL_FROM_ADDRESS: env.REMINDER_EMAIL_FROM_ADDRESS || undefined,
    OWNER_ADMIN_ENABLED: env.OWNER_ADMIN_ENABLED || undefined,
    OWNER_USER_ID: env.OWNER_USER_ID || undefined,
    OWNER_EXPECTED_EMAIL: env.OWNER_EXPECTED_EMAIL || undefined,
    OWNER_RATE_LIMIT_WINDOW_SECONDS: env.OWNER_RATE_LIMIT_WINDOW_SECONDS || undefined,
    OWNER_RATE_LIMIT_READ_MAX: env.OWNER_RATE_LIMIT_READ_MAX || undefined,
    SESSION_EXPIRES_IN_SECONDS: env.SESSION_EXPIRES_IN_SECONDS || undefined,
    SESSION_UPDATE_AGE_SECONDS: env.SESSION_UPDATE_AGE_SECONDS || undefined,
    SESSION_ABSOLUTE_MAX_SECONDS: env.SESSION_ABSOLUTE_MAX_SECONDS || undefined,
    SESSION_FRESH_AGE_SECONDS: env.SESSION_FRESH_AGE_SECONDS || undefined,
    EMAIL_VERIFICATION_EXPIRES_IN_SECONDS: env.EMAIL_VERIFICATION_EXPIRES_IN_SECONDS || undefined,
    PASSWORD_RESET_EXPIRES_IN_SECONDS: env.PASSWORD_RESET_EXPIRES_IN_SECONDS || undefined,
    AUTH_RATE_LIMIT_ENABLED: env.AUTH_RATE_LIMIT_ENABLED || undefined,
    AUTH_RATE_LIMIT_WINDOW_SECONDS: env.AUTH_RATE_LIMIT_WINDOW_SECONDS || undefined,
    AUTH_RATE_LIMIT_SIGN_IN_MAX: env.AUTH_RATE_LIMIT_SIGN_IN_MAX || undefined,
    AUTH_RATE_LIMIT_REGISTER_MAX: env.AUTH_RATE_LIMIT_REGISTER_MAX || undefined,
    AUTH_RATE_LIMIT_EMAIL_MAX: env.AUTH_RATE_LIMIT_EMAIL_MAX || undefined,
    CATEGORY_QUOTA_PER_USER: env.CATEGORY_QUOTA_PER_USER,
    TAG_QUOTA_PER_USER: env.TAG_QUOTA_PER_USER,
    BULK_WRITE_MAX: env.BULK_WRITE_MAX,
    RESOURCE_QUOTA_PER_USER: env.RESOURCE_QUOTA_PER_USER || undefined,
    RESOURCE_RATE_LIMIT_WINDOW_SECONDS: env.RESOURCE_RATE_LIMIT_WINDOW_SECONDS || undefined,
    RESOURCE_RATE_LIMIT_READ_MAX: env.RESOURCE_RATE_LIMIT_READ_MAX || undefined,
    RESOURCE_RATE_LIMIT_WRITE_MAX: env.RESOURCE_RATE_LIMIT_WRITE_MAX || undefined,
  });

  if (!result.success) {
    throw new Error(`Invalid API configuration: ${formatZodIssues(result.error.issues)}`);
  }

  return result.data;
}
