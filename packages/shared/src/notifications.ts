import { isValidIanaTimezone } from "./auth-validation.js";
import { resolveResourceDisplayTitle } from "./resource-title.js";
import { APP_DISPLAY_NAME } from "./constants.js";
import {
  EMAIL_THEME,
  escapeEmailHtml,
  renderEmailDocument,
  renderEmailEyebrow,
  renderEmailHeading,
  renderEmailInfoCard,
  renderEmailParagraph,
  renderEmailPrimaryButton,
  renderEmailSecondaryActions,
  renderEmailSensitiveActionUrlBox,
  sanitizeEmailInlineText,
  truncateEmailCodePoints,
} from "./email-templates.js";
import { formatUtcToLocalInputs } from "./reminders.js";

export { escapeEmailHtml };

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
  MAX_EMAIL_RESOURCE_TITLE_CODE_POINTS: 140,
  MAX_EMAIL_RESOURCE_DESCRIPTION_CODE_POINTS: 280,
  MAX_EMAIL_HOSTNAME_LENGTH: 120,
  UNSUBSCRIBE_TOKEN_BYTES: 32,
  UNSUBSCRIBE_TOKEN_TTL_DAYS: 90,
  MAX_EMAIL_ATTEMPTS: 5,
  MAX_IN_APP_ATTEMPTS: 5,
  MAX_EMAIL_RESPONSE_BYTES: 16_384,
  DEFAULT_GLOBAL_HOURLY_EMAIL_LIMIT: 60,
  DEFAULT_GLOBAL_DAILY_EMAIL_LIMIT: 250,
  DEFAULT_PER_USER_DAILY_EMAIL_LIMIT: 20,
} as const;

const RESOURCE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? " " : raw[i]!;
  }
  return out;
}

/**
 * Truncates text strictly by Unicode code points so surrogate pairs (emoji, CJK,
 * supplementary symbols) are never split mid-character.
 */
export function truncateUnicodeCodePoints(raw: string, maxCodePoints: number): string {
  return truncateEmailCodePoints(raw, maxCodePoints);
}

/**
 * Strips ASCII control chars and line breaks so plain-text email subjects and
 * notification titles cannot suffer header injection or terminal spoofing.
 */
export function sanitizeNotificationPlainText(
  raw: string | null | undefined,
  maxLen = 120,
): string {
  if (!raw) return "Saved link";
  const cleaned = stripControlChars(raw).replace(/\s+/g, " ").trim();
  if (!cleaned) return "Saved link";
  return truncateUnicodeCodePoints(cleaned, maxLen);
}

/**
 * Sanitizes optional user/extracted email display fields without inventing
 * placeholder text when blank.
 */
export function sanitizeEmailField(
  raw: string | null | undefined,
  maxCodePoints: number,
): string | null {
  return sanitizeEmailInlineText(raw, maxCodePoints);
}

function isSafeHostnameShape(candidate: string): boolean {
  if (candidate.length === 0 || candidate.length > 253) return false;
  if (
    candidate.includes("/") ||
    candidate.includes("\\") ||
    candidate.includes("@") ||
    candidate.includes("?") ||
    candidate.includes("#") ||
    /\s/.test(candidate)
  ) {
    return false;
  }
  return /^[a-z0-9.\-:[\]]+$/i.test(candidate);
}

/**
 * Safely derives a website hostname from a saved HTTP(S) URL (or validated
 * extracted `sourceHost` fallback), stripping credentials, paths, query
 * parameters, and fragments. Returns `null` when malformed or unsupported.
 */
export function deriveSafeEmailHostname(
  rawUrl: string | null | undefined,
  fallbackHost?: string | null | undefined,
): string | null {
  if (typeof rawUrl === "string" && rawUrl.trim().length > 0) {
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        const host = stripControlChars(parsed.hostname).trim().toLowerCase().replace(/\.+$/, "");
        if (isSafeHostnameShape(host)) {
          return truncateUnicodeCodePoints(host, NOTIFICATION_LIMITS.MAX_EMAIL_HOSTNAME_LENGTH);
        }
      }
    } catch {
      // Fall through to validated fallbackHost.
    }
  }

  if (typeof fallbackHost === "string" && fallbackHost.trim().length > 0) {
    const cleaned = stripControlChars(fallbackHost).trim().toLowerCase().replace(/\.+$/, "");
    if (isSafeHostnameShape(cleaned)) {
      return truncateUnicodeCodePoints(cleaned, NOTIFICATION_LIMITS.MAX_EMAIL_HOSTNAME_LENGTH);
    }
  }

  return null;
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

function validateUnsubscribeUrlForOrigin(rawUrl: string, trustedOrigin: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) {
    throw new Error("Invalid unsubscribe URL.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid unsubscribe URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Unsubscribe URL must use http:// or https://.");
  }
  if (parsed.origin !== trustedOrigin || parsed.pathname !== "/unsubscribe") {
    throw new Error("Unsubscribe URL must target the trusted app origin /unsubscribe route.");
  }
  return parsed.toString();
}

export interface ReminderEmailTemplateInput {
  resourceId: string;
  userTitle?: string | null | undefined;
  userDescription?: string | null | undefined;
  normalisedUrl?: string | null | undefined;
  sourceHost?: string | null | undefined;
  extractedTitle?: string | null | undefined;
  extractedDescription?: string | null | undefined;
  dueAtIso: string;
  scheduledTimezone: string;
  appPublicOrigin: string;
  unsubscribeUrl: string;
}

export interface ReminderEmailTemplate {
  subject: string;
  text: string;
  html: string;
}

/**
 * Builds the single canonical enhanced reminder email (HTML + plain-text alternatives)
 * aligned with SaveDue's royal-blue, yellow, warm-cream, and charcoal visual identity.
 *
 * Security & privacy invariants:
 * - Privacy-preserving subject never contains titles, descriptions, or URLs.
 * - Body includes only authorized saved/public title, safe hostname, concise
 *   description (when available), and scheduled due time.
 * - Never includes private notes, raw extracted text, full saved URLs, query
 *   parameters, credentials, fragments, or unaccepted AI suggestions.
 * - All dynamic values are sanitized and strictly HTML-escaped.
 * - Primary CTA points strictly to the authenticated SaveDue resource-detail route.
 * - Zero remote images, tracking pixels, external fonts, or JavaScript.
 */
export function buildReminderEmailTemplate(
  input: ReminderEmailTemplateInput,
): ReminderEmailTemplate {
  const originCheck = validateTrustedAppOrigin(input.appPublicOrigin);
  if (!originCheck.ok) {
    throw new Error(`Invalid trusted app origin: ${originCheck.reason}`);
  }
  const baseOrigin = originCheck.origin;

  if (!RESOURCE_UUID_RE.test(input.resourceId)) {
    throw new Error("Invalid resource identifier for reminder email.");
  }
  const resourceUrl = `${baseOrigin}/app/resources/${encodeURIComponent(input.resourceId)}`;
  const settingsUrl = `${baseOrigin}/settings`;
  const unsubscribeUrl = validateUnsubscribeUrlForOrigin(input.unsubscribeUrl, baseOrigin);

  const hostname = deriveSafeEmailHostname(input.normalisedUrl, input.sourceHost);
  const resolved = resolveResourceDisplayTitle({
    userTitle: input.userTitle,
    extractedTitle: input.extractedTitle,
    url: input.normalisedUrl ?? "",
  });
  // Outbound reminder emails intentionally exclude unverified URL-slug-derived titles
  // for stronger privacy: prefer user-authored title, reliable extracted title, or safe hostname.
  const emailSafeTitle =
    resolved.source === "url_slug" || resolved.source === "hostname"
      ? (hostname ?? "Saved resource")
      : resolved.title;
  const title =
    sanitizeEmailField(emailSafeTitle, NOTIFICATION_LIMITS.MAX_EMAIL_RESOURCE_TITLE_CODE_POINTS) ??
    hostname ??
    "Saved resource";

  const description =
    sanitizeEmailField(
      input.userDescription,
      NOTIFICATION_LIMITS.MAX_EMAIL_RESOURCE_DESCRIPTION_CODE_POINTS,
    ) ??
    sanitizeEmailField(
      input.extractedDescription,
      NOTIFICATION_LIMITS.MAX_EMAIL_RESOURCE_DESCRIPTION_CODE_POINTS,
    );

  const effectiveTimezone = isValidIanaTimezone(input.scheduledTimezone)
    ? input.scheduledTimezone
    : "UTC";
  const local = formatUtcToLocalInputs(input.dueAtIso, effectiveTimezone);
  const formattedLocal = `${local.localDate} at ${local.localTime} (${local.offsetLabel})`;
  const safeTimezone = sanitizeNotificationPlainText(effectiveTimezone, 64);

  const subject = `[${APP_DISPLAY_NAME}] You have a reminder due`;

  const textLines = [
    APP_DISPLAY_NAME,
    `========================================`,
    ``,
    `It's time to revisit a saved link.`,
    ``,
    `You scheduled a reminder for the following resource:`,
    ``,
    `  Title: ${title}`,
    ...(hostname ? [`  Website: ${hostname}`] : []),
    ...(description ? [`  Description: ${description}`] : []),
    `  Scheduled for: ${formattedLocal} — ${safeTimezone}`,
    `  (Actual delivery may occur shortly after the scheduled time.)`,
    ``,
    `View saved link: ${resourceUrl}`,
    ``,
    `Sign in to SaveDue to open the original webpage, review your notes, or snooze, reschedule, or complete this reminder.`,
    ``,
    `---`,
    `Manage email preferences: ${settingsUrl}`,
    `Unsubscribe (confirmation required): ${unsubscribeUrl}`,
    ``,
    `You're receiving this email because you scheduled a reminder in ${APP_DISPLAY_NAME}.`,
    `Reminder emails include the saved link's title, website name, and a short description when available. Private notes are never included.`,
  ];
  const text = textLines.join("\n");

  const escTitle = escapeEmailHtml(title);
  const escHostname = hostname ? escapeEmailHtml(hostname) : null;
  const escDescription = description ? escapeEmailHtml(description) : null;
  const escFormattedLocal = escapeEmailHtml(formattedLocal);
  const escTimezone = escapeEmailHtml(safeTimezone);

  const resourceCardInner = `${
    escHostname
      ? `                                <p style="margin:0 0 6px 0;font-size:12px;line-height:16px;font-weight:700;letter-spacing:0.02em;color:${EMAIL_THEME.royalBlueText};word-break:break-word;overflow-wrap:anywhere;">${escHostname}</p>\n`
      : ""
  }                                <p style="margin:0;font-size:18px;line-height:24px;font-weight:700;color:${EMAIL_THEME.charcoal};word-break:break-word;overflow-wrap:anywhere;">${escTitle}</p>${
    escDescription
      ? `\n                                <p style="margin:10px 0 0 0;font-size:14px;line-height:21px;color:${EMAIL_THEME.body};word-break:break-word;overflow-wrap:anywhere;">${escDescription}</p>`
      : ""
  }
                                <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin-top:14px;border-top:1px solid ${EMAIL_THEME.divider};">
                                  <tr>
                                    <td style="padding-top:12px;font-size:13px;line-height:19px;color:${EMAIL_THEME.muted};">
                                      <strong style="color:${EMAIL_THEME.charcoal};">Scheduled for:</strong> ${escFormattedLocal} &middot; ${escTimezone}<br />
                                      <span style="font-size:12px;line-height:17px;color:${EMAIL_THEME.muted};">Delivery may occur shortly after the scheduled time.</span>
                                    </td>
                                  </tr>
                                </table>`;

  const html = renderEmailDocument({
    subject,
    sectionsHtml: [
      renderEmailEyebrow("Reminder due"),
      renderEmailHeading("It's time to revisit a saved link."),
      renderEmailParagraph("You scheduled a reminder for the following resource.", {
        paddingBottomPx: 20,
      }),
      renderEmailInfoCard(resourceCardInner, { paddingBottomPx: 24 }),
      renderEmailPrimaryButton("View saved link", resourceUrl, { paddingBottomPx: 16 }),
      renderEmailParagraph(
        `Sign in to ${APP_DISPLAY_NAME} to open the original webpage, review your notes, or snooze, reschedule, or complete this reminder.`,
        { paddingBottomPx: 24, size: "supporting" },
      ),
      renderEmailSecondaryActions([{ label: "Manage email preferences", href: settingsUrl }]),
      renderEmailSensitiveActionUrlBox({
        label: "Unsubscribe link (confirmation required)",
        url: unsubscribeUrl,
        instruction:
          "To stop receiving reminder emails, copy and paste this complete link into your browser to open the confirmation page. Shown as plain text to help avoid automated email-link rewriting.",
        tone: "secondary",
        paddingBottomPx: 0,
      }),
    ],
    footerLines: [
      `You're receiving this email because you scheduled a reminder in ${APP_DISPLAY_NAME}.`,
      "Reminder emails include the saved link's title, website name, and a short description when available. Private notes are never included. Unsubscribing opens a confirmation page so automated email scanners cannot change your settings.",
    ],
  });

  return { subject, text, html };
}

/**
 * Strict format check for base64url-encoded 32-byte unsubscribe tokens.
 */
export function isValidUnsubscribeTokenFormat(token: string): boolean {
  return /^[A-Za-z0-9_-]{32,128}$/.test(token);
}
