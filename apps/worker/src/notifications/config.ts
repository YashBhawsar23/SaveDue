import {
  NOTIFICATION_LIMITS,
  REMINDER_EMAIL_TRANSPORTS,
  formatZodIssues,
  nodeEnvSchema,
  validateTrustedAppOrigin,
  type ReminderEmailTransport,
} from "@saved-resources/shared";
import { z } from "zod";

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const notificationWorkerConfigSchema = z
  .object({
    NODE_ENV: nodeEnvSchema.default("development"),
    REMINDER_EMAIL_TRANSPORT: z.enum(REMINDER_EMAIL_TRANSPORTS).default("disabled"),
    REMINDER_EMAIL_OUTBOX_DIR: z.string().trim().min(1).max(512).optional(),
    REMINDER_BREVO_API_KEY: z.string().trim().min(8).max(512).optional(),
    REMINDER_EMAIL_FROM_ADDRESS: z.string().trim().email().max(254).optional(),
    REMINDER_EMAIL_FROM_NAME: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine((v) => !hasControlChars(v), {
        message: "REMINDER_EMAIL_FROM_NAME must not contain control characters.",
      })
      .default("SaveDue"),
    REMINDER_EMAIL_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
    REMINDER_APP_PUBLIC_ORIGIN: z
      .string()
      .trim()
      .superRefine((v, ctx) => {
        const check = validateTrustedAppOrigin(v);
        if (!check.ok) {
          ctx.addIssue({ code: "custom", message: check.reason });
        }
      })
      .transform((v) => new URL(v).origin)
      .default("http://127.0.0.1:5173"),
    REMINDER_DISCOVERY_BATCH_SIZE: z.coerce
      .number()
      .int()
      .min(1)
      .max(NOTIFICATION_LIMITS.MAX_DISCOVERY_BATCH)
      .default(NOTIFICATION_LIMITS.DEFAULT_DISCOVERY_BATCH),
    REMINDER_EMAIL_GLOBAL_HOURLY_LIMIT: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_000)
      .default(NOTIFICATION_LIMITS.DEFAULT_GLOBAL_HOURLY_EMAIL_LIMIT),
    REMINDER_EMAIL_GLOBAL_DAILY_LIMIT: z.coerce
      .number()
      .int()
      .min(1)
      .max(50_000)
      .default(NOTIFICATION_LIMITS.DEFAULT_GLOBAL_DAILY_EMAIL_LIMIT),
    REMINDER_EMAIL_PER_USER_DAILY_LIMIT: z.coerce
      .number()
      .int()
      .min(1)
      .max(1_000)
      .default(NOTIFICATION_LIMITS.DEFAULT_PER_USER_DAILY_EMAIL_LIMIT),
    REMINDER_UNSUBSCRIBE_TTL_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(365)
      .default(NOTIFICATION_LIMITS.UNSUBSCRIBE_TOKEN_TTL_DAYS),
  })
  .superRefine((data, ctx) => {
    if (
      data.NODE_ENV === "production" &&
      (data.REMINDER_EMAIL_TRANSPORT === "local-outbox" ||
        data.REMINDER_EMAIL_TRANSPORT === "memory")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["REMINDER_EMAIL_TRANSPORT"],
        message: "local-outbox and memory transports are forbidden when NODE_ENV=production.",
      });
    }
    if (data.REMINDER_EMAIL_TRANSPORT === "brevo") {
      if (!data.REMINDER_BREVO_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["REMINDER_BREVO_API_KEY"],
          message: "Required when REMINDER_EMAIL_TRANSPORT=brevo.",
        });
      }
      if (!data.REMINDER_EMAIL_FROM_ADDRESS) {
        ctx.addIssue({
          code: "custom",
          path: ["REMINDER_EMAIL_FROM_ADDRESS"],
          message: "Required when REMINDER_EMAIL_TRANSPORT=brevo.",
        });
      }
    }
    if (
      data.NODE_ENV === "production" &&
      data.REMINDER_EMAIL_TRANSPORT === "brevo" &&
      !data.REMINDER_APP_PUBLIC_ORIGIN.startsWith("https://")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["REMINDER_APP_PUBLIC_ORIGIN"],
        message: "Must use https:// in production when email delivery is enabled.",
      });
    }
  });

export interface NotificationWorkerConfig {
  transport: ReminderEmailTransport;
  outboxDir?: string | undefined;
  brevoApiKey?: string | undefined;
  fromAddress?: string | undefined;
  fromName: string;
  requestTimeoutMs: number;
  appPublicOrigin: string;
  discoveryBatchSize: number;
  globalHourlyEmailLimit: number;
  globalDailyEmailLimit: number;
  perUserDailyEmailLimit: number;
  unsubscribeTtlDays: number;
}

/**
 * Loads and validates server-only worker notification configuration.
 * Never echoes raw credential values on error.
 */
export function loadNotificationWorkerConfig(
  env: NodeJS.ProcessEnv = process.env,
): NotificationWorkerConfig {
  const parsed = notificationWorkerConfigSchema.safeParse({
    NODE_ENV: env.NODE_ENV || undefined,
    REMINDER_EMAIL_TRANSPORT: env.REMINDER_EMAIL_TRANSPORT || undefined,
    REMINDER_EMAIL_OUTBOX_DIR: env.REMINDER_EMAIL_OUTBOX_DIR || undefined,
    REMINDER_BREVO_API_KEY: env.REMINDER_BREVO_API_KEY || undefined,
    REMINDER_EMAIL_FROM_ADDRESS: env.REMINDER_EMAIL_FROM_ADDRESS || undefined,
    REMINDER_EMAIL_FROM_NAME: env.REMINDER_EMAIL_FROM_NAME || undefined,
    REMINDER_EMAIL_TIMEOUT_MS: env.REMINDER_EMAIL_TIMEOUT_MS || undefined,
    REMINDER_APP_PUBLIC_ORIGIN:
      env.REMINDER_APP_PUBLIC_ORIGIN || env.APP_PUBLIC_ORIGIN || undefined,
    REMINDER_DISCOVERY_BATCH_SIZE: env.REMINDER_DISCOVERY_BATCH_SIZE || undefined,
    REMINDER_EMAIL_GLOBAL_HOURLY_LIMIT: env.REMINDER_EMAIL_GLOBAL_HOURLY_LIMIT || undefined,
    REMINDER_EMAIL_GLOBAL_DAILY_LIMIT: env.REMINDER_EMAIL_GLOBAL_DAILY_LIMIT || undefined,
    REMINDER_EMAIL_PER_USER_DAILY_LIMIT: env.REMINDER_EMAIL_PER_USER_DAILY_LIMIT || undefined,
    REMINDER_UNSUBSCRIBE_TTL_DAYS: env.REMINDER_UNSUBSCRIBE_TTL_DAYS || undefined,
  });

  if (!parsed.success) {
    throw new Error(
      `Invalid worker notification configuration: ${formatZodIssues(parsed.error.issues)}`,
    );
  }

  return {
    transport: parsed.data.REMINDER_EMAIL_TRANSPORT,
    outboxDir: parsed.data.REMINDER_EMAIL_OUTBOX_DIR,
    brevoApiKey: parsed.data.REMINDER_BREVO_API_KEY,
    fromAddress: parsed.data.REMINDER_EMAIL_FROM_ADDRESS,
    fromName: parsed.data.REMINDER_EMAIL_FROM_NAME,
    requestTimeoutMs: parsed.data.REMINDER_EMAIL_TIMEOUT_MS,
    appPublicOrigin: parsed.data.REMINDER_APP_PUBLIC_ORIGIN,
    discoveryBatchSize: parsed.data.REMINDER_DISCOVERY_BATCH_SIZE,
    globalHourlyEmailLimit: parsed.data.REMINDER_EMAIL_GLOBAL_HOURLY_LIMIT,
    globalDailyEmailLimit: parsed.data.REMINDER_EMAIL_GLOBAL_DAILY_LIMIT,
    perUserDailyEmailLimit: parsed.data.REMINDER_EMAIL_PER_USER_DAILY_LIMIT,
    unsubscribeTtlDays: parsed.data.REMINDER_UNSUBSCRIBE_TTL_DAYS,
  };
}
