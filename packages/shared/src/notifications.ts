import { APP_DISPLAY_NAME } from "./constants.js";
import { formatUtcToLocalInputs } from "./reminders.js";

export const NOTIFICATION_IN_APP_JOB_TYPE = "reminder.notify_in_app" as const;
export const NOTIFICATION_EMAIL_JOB_TYPE = "reminder.send_email" as const;

export const NOTIFICATION_CHANNELS = ["in_app", "email"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_KINDS = ["reminder_due"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const NOTIFICATION_VIEWS = ["all", "unread"] as const;
export type NotificationView = (typeof NOTIFICATION_VIEWS)[number];

export const DELIVERY_STATUSES = [
  "pending",
  "quota_deferred",
  "processing",
  "accepted",
  "retryable_failure",
  "permanent_failure",
  "ambiguous",
  "suppressed",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const REMINDER_EMAIL_TRANSPORTS = ["disabled", "memory", "local-outbox", "brevo"] as const;
export type ReminderEmailTransport = (typeof REMINDER_EMAIL_TRANSPORTS)[number];

export const NOTIFICATION_LIMITS = {
  DEFAULT_PAGE_SIZE: 25,
  MAX_PAGE_SIZE: 100,
  MAX_DISCOVERY_BATCH: 200,
  DEFAULT_DISCOVERY_BATCH: 50,
  MAX_TITLE_LENGTH: 240,
  MAX_EMAIL_TITLE_LENGTH: 120,
  UNSUBSCRIBE_TOKEN_BYTES: 32,
  UNSUBSCRIBE_TOKEN_TTL_DAYS: 90,
  MAX_EMAIL_ATTEMPTS: 5,
  MAX_IN_APP_ATTEMPTS: 5,
  MAX_EMAIL_RESPONSE_BYTES: 16_384,
  DEFAULT_GLOBAL_HOURLY_EMAIL_LIMIT: 60,
  DEFAULT_GLOBAL_DAILY_EMAIL_LIMIT: 250,
  DEFAULT_PER_USER_DAILY_EMAIL_LIMIT: 20,
} as const;

/**
 * Deterministic occurrence identity matching the Stage 11 handover contract:
 *   reminder:<id>:<due_at_epoch_ms>:<channel>
 */
export function buildReminderOccurrenceKey(
  reminderId: string,
  dueAtEpochMs: number,
  channel: NotificationChannel,
): string {
  return `reminder:${reminderId}:${Math.trunc(dueAtEpochMs)}:${channel}`;
}

/**
 * Strips ASCII control chars and line breaks so plain-text email subjects and
 * bodies cannot suffer header injection or terminal spoofing.
 */
export function sanitizeNotificationPlainText(
  raw: string | null | undefined,
  maxLen = 120,
): string {
  if (!raw) return "Saved link";
  let withoutControls = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    withoutControls += code <= 0x1f || code === 0x7f ? " " : raw[i]!;
  }
  const cleaned = withoutControls.replace(/\s+/g, " ").trim();
  if (!cleaned) return "Saved link";
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned;
}

export interface TrustedOriginValidationResult {
  ok: true;
  origin: string;
}

export interface TrustedOriginValidationError {
  ok: false;
  reason: string;
}

/**
 * Strictly validates that a configured public application origin is an exact
 * `http://` or `https://` origin with NO userinfo, non-root path, query string,
 * or fragment so generated links in emails cannot be redirected or spoofed.
 */
export function validateTrustedAppOrigin(
  raw: string,
): TrustedOriginValidationResult | TrustedOriginValidationError {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: "Origin must not be empty." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "Origin must be a valid URL." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "Origin must use http:// or https://." };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "Origin must not include userinfo credentials." };
  }
  if (parsed.pathname !== "/" && parsed.pathname !== "") {
    return { ok: false, reason: "Origin must not include a path." };
  }
  if (parsed.search !== "") {
    return { ok: false, reason: "Origin must not include a query string." };
  }
  if (parsed.hash !== "") {
    return { ok: false, reason: "Origin must not include a fragment." };
  }
  return { ok: true, origin: parsed.origin };
}

export interface ReminderEmailTemplateInput {
  dueAtIso: string;
  scheduledTimezone: string;
  appPublicOrigin: string;
  unsubscribeUrl: string;
}

export interface ReminderEmailTemplate {
  subject: string;
  text: string;
}

/**
 * Builds a privacy-preserving generic plain-text reminder email template.
 * By design, NEVER includes user-entered titles, saved URLs, query parameters,
 * private notes, extracted text, or AI output. Saved titles remain strictly in-app.
 */
export function buildReminderEmailTemplate(
  input: ReminderEmailTemplateInput,
): ReminderEmailTemplate {
  const originCheck = validateTrustedAppOrigin(input.appPublicOrigin);
  if (!originCheck.ok) {
    throw new Error(`Invalid trusted app origin: ${originCheck.reason}`);
  }
  const baseOrigin = originCheck.origin;
  const local = formatUtcToLocalInputs(input.dueAtIso, input.scheduledTimezone);
  const formattedLocal = `${local.localDate} ${local.localTime} (${local.offsetLabel})`;
  const safeTimezone = sanitizeNotificationPlainText(input.scheduledTimezone, 64);
  const remindersUrl = `${baseOrigin}/app/reminders`;
  const settingsUrl = `${baseOrigin}/settings`;

  const subject = `[${APP_DISPLAY_NAME}] You have a reminder due`;
  const text = [
    `Hello,`,
    ``,
    `A reminder you scheduled in ${APP_DISPLAY_NAME} is now due:`,
    ``,
    `  Scheduled for: ${formattedLocal} (${safeTimezone})`,
    ``,
    `Sign in to review your reminder details and open your saved link:`,
    `${remindersUrl}`,
    ``,
    `For your privacy, this email never includes saved titles, private notes, or saved link URLs.`,
    ``,
    `---`,
    `Manage reminder email preferences: ${settingsUrl}`,
    `Unsubscribe from reminder emails (confirmation required): ${input.unsubscribeUrl}`,
  ].join("\n");

  return { subject, text };
}

/**
 * Strict format check for base64url-encoded 32-byte unsubscribe tokens.
 */
export function isValidUnsubscribeTokenFormat(token: string): boolean {
  return /^[A-Za-z0-9_-]{32,128}$/.test(token);
}
