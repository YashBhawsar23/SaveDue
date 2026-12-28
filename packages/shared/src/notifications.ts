import { isValidIanaTimezone } from "./auth-validation.js";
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
  const limit = Math.max(1, Math.floor(maxCodePoints));
  const points = Array.from(raw);
  if (points.length <= limit) return raw;
  const sliced = points.slice(0, Math.max(1, limit - 1)).join("");
  const lastSpace = sliced.lastIndexOf(" ");
  const boundary =
    lastSpace >= Math.floor(sliced.length * 0.65) ? sliced.slice(0, lastSpace) : sliced;
  return `${boundary.trimEnd()}…`;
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
  if (typeof raw !== "string") return null;
  const cleaned = stripControlChars(raw).replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return truncateUnicodeCodePoints(cleaned, maxCodePoints);
}

/**
 * Escapes untrusted dynamic text and attribute values for safe email HTML output.
 */
export function escapeEmailHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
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
  const title =
    sanitizeEmailField(input.userTitle, NOTIFICATION_LIMITS.MAX_EMAIL_RESOURCE_TITLE_CODE_POINTS) ??
    sanitizeEmailField(
      input.extractedTitle,
      NOTIFICATION_LIMITS.MAX_EMAIL_RESOURCE_TITLE_CODE_POINTS,
    ) ??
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

  const escApp = escapeEmailHtml(APP_DISPLAY_NAME);
  const escTitle = escapeEmailHtml(title);
  const escHostname = hostname ? escapeEmailHtml(hostname) : null;
  const escDescription = description ? escapeEmailHtml(description) : null;
  const escFormattedLocal = escapeEmailHtml(formattedLocal);
  const escTimezone = escapeEmailHtml(safeTimezone);
  const escResourceUrl = escapeEmailHtml(resourceUrl);
  const escSettingsUrl = escapeEmailHtml(settingsUrl);
  const escUnsubscribeUrl = escapeEmailHtml(unsubscribeUrl);

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <title>${escapeEmailHtml(subject)}</title>
  <style>
    @media only screen and (max-width: 620px) {
      .sd-outer-cell { padding: 20px 12px !important; }
      .sd-card-cell { padding: 24px 18px !important; }
      .sd-resource-cell { padding: 16px 14px !important; }
      .sd-heading { font-size: 21px !important; line-height: 27px !important; }
      .sd-sec-btn { display: block !important; width: 100% !important; box-sizing: border-box !important; text-align: center !important; margin: 0 0 10px 0 !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#fdf5e9;color:#211915;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;background-color:#fdf5e9;">
    <tr>
      <td class="sd-outer-cell" align="center" style="padding:32px 16px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;max-width:600px;border-collapse:collapse;">
          <!-- Brand Header -->
          <tr>
            <td style="padding:0 4px 18px 4px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
                <tr>
                  <td style="vertical-align:middle;padding-right:10px;">
                    <span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;background-color:#ffd641;border:2px solid #211915;border-radius:8px;color:#211915;font-size:15px;font-weight:800;">&#9733;</span>
                  </td>
                  <td style="vertical-align:middle;">
                    <span style="font-size:20px;line-height:24px;font-weight:800;letter-spacing:-0.02em;color:#211915;">${escApp}<span style="color:#2441d5;">.</span></span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Card -->
          <tr>
            <td>
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:separate;border-spacing:0;background-color:#ffffff;border:2px solid #211915;border-bottom:4px solid #211915;border-radius:16px;">
                <tr>
                  <td class="sd-card-cell" style="padding:32px 28px;">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;">
                      <!-- Eyebrow Pill -->
                      <tr>
                        <td style="padding-bottom:14px;">
                          <span style="display:inline-block;background-color:#fff2be;border:1.5px solid #211915;border-radius:999px;padding:3px 12px;font-size:11px;line-height:16px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;color:#211915;">Reminder due</span>
                        </td>
                      </tr>

                      <!-- Heading & Supporting Text -->
                      <tr>
                        <td style="padding-bottom:8px;">
                          <h1 class="sd-heading" style="margin:0;font-size:24px;line-height:30px;font-weight:800;letter-spacing:-0.02em;color:#211915;">It's time to revisit a saved link.</h1>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding-bottom:20px;font-size:15px;line-height:22px;color:#4a3f39;">
                          You scheduled a reminder for the following resource.
                        </td>
                      </tr>

                      <!-- Resource Information Card -->
                      <tr>
                        <td style="padding-bottom:24px;">
                          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:separate;border-spacing:0;background-color:#fdf5e9;border:1.5px solid #85776e;border-radius:12px;">
                            <tr>
                              <td class="sd-resource-cell" style="padding:18px 20px;">${
                                escHostname
                                  ? `\n                                <p style="margin:0 0 6px 0;font-size:12px;line-height:16px;font-weight:700;letter-spacing:0.02em;color:#1a2f9e;word-break:break-word;overflow-wrap:anywhere;">${escHostname}</p>`
                                  : ""
                              }
                                <p style="margin:0;font-size:18px;line-height:24px;font-weight:700;color:#211915;word-break:break-word;overflow-wrap:anywhere;">${escTitle}</p>${
                                  escDescription
                                    ? `\n                                <p style="margin:10px 0 0 0;font-size:14px;line-height:21px;color:#4a3f39;word-break:break-word;overflow-wrap:anywhere;">${escDescription}</p>`
                                    : ""
                                }
                                <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin-top:14px;border-top:1px solid #d9cfc0;">
                                  <tr>
                                    <td style="padding-top:12px;font-size:13px;line-height:19px;color:#5e5049;">
                                      <strong style="color:#211915;">Scheduled for:</strong> ${escFormattedLocal} &middot; ${escTimezone}<br />
                                      <span style="font-size:12px;line-height:17px;color:#5e5049;">Delivery may occur shortly after the scheduled time.</span>
                                    </td>
                                  </tr>
                                </table>
                              </td>
                            </tr>
                          </table>
                        </td>
                      </tr>

                      <!-- Primary Action -->
                      <tr>
                        <td style="padding-bottom:16px;">
                          <a href="${escResourceUrl}" style="display:inline-block;background-color:#2441d5;color:#ffffff;border:2px solid #211915;border-radius:12px;padding:12px 24px;font-size:15px;line-height:20px;font-weight:700;text-decoration:none;text-align:center;">View saved link</a>
                        </td>
                      </tr>

                      <!-- Supporting Note -->
                      <tr>
                        <td style="padding-bottom:24px;font-size:13px;line-height:20px;color:#5e5049;">
                          Sign in to ${escApp} to open the original webpage, review your notes, or snooze, reschedule, or complete this reminder.
                        </td>
                      </tr>

                      <!-- Secondary Preference & Unsubscribe Buttons -->
                      <tr>
                        <td style="border-top:1px solid #d9cfc0;padding-top:20px;">
                          <a class="sd-sec-btn" href="${escSettingsUrl}" style="display:inline-block;background-color:#ffffff;color:#211915;border:1.5px solid #85776e;border-radius:10px;padding:9px 14px;margin:0 8px 8px 0;font-size:13px;line-height:18px;font-weight:600;text-decoration:none;">Manage email preferences</a>
                          <a class="sd-sec-btn" href="${escUnsubscribeUrl}" style="display:inline-block;background-color:#ffffff;color:#211915;border:1.5px solid #85776e;border-radius:10px;padding:9px 14px;margin:0 0 8px 0;font-size:13px;line-height:18px;font-weight:600;text-decoration:none;">Unsubscribe</a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:18px 8px 0 8px;font-size:12px;line-height:18px;color:#5e5049;">
              <p style="margin:0 0 6px 0;">You're receiving this email because you scheduled a reminder in ${escApp}.</p>
              <p style="margin:0;">Reminder emails include the saved link's title, website name, and a short description when available. Private notes are never included. Unsubscribing opens a confirmation page so automated email scanners cannot change your settings.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text, html };
}

/**
 * Strict format check for base64url-encoded 32-byte unsubscribe tokens.
 */
export function isValidUnsubscribeTokenFormat(token: string): boolean {
  return /^[A-Za-z0-9_-]{32,128}$/.test(token);
}
