import { APP_DISPLAY_NAME } from "./constants.js";

/**
 * Canonical SaveDue transactional email visual design tokens.
 *
 * Pure, dependency-free presentation tokens shared across all outbound
 * transactional emails (authentication, security notices, and reminders).
 * Contains zero Node-only imports, zero secrets, and zero external asset URLs.
 */
export const EMAIL_THEME = {
  royalBlue: "#2441d5",
  royalBlueText: "#1a2f9e",
  cream: "#fdf5e9",
  yellow: "#ffd641",
  eyebrowBg: "#fff2be",
  eyebrowSecurityBg: "#ffe8dc",
  charcoal: "#211915",
  body: "#4a3f39",
  muted: "#5e5049",
  border: "#85776e",
  divider: "#d9cfc0",
  white: "#ffffff",
  fontStack: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif",
  maxWidthPx: 600,
} as const;

export interface RenderedEmailTemplate {
  subject: string;
  text: string;
  html: string;
}

function stripEmailControlChars(raw: string): string {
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
export function truncateEmailCodePoints(raw: string, maxCodePoints: number): string {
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
 * Sanitizes untrusted inline text (display names, titles, descriptions) without
 * altering valid Unicode characters or inventing placeholder copy when blank.
 */
export function sanitizeEmailInlineText(
  raw: string | null | undefined,
  maxCodePoints: number,
): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = stripEmailControlChars(raw).replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return truncateEmailCodePoints(cleaned, maxCodePoints);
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

/**
 * Strictly validates an email action URL without rewriting its origin, path,
 * query parameters, or token semantics.
 */
export function validateTrustedEmailActionUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string") {
    throw new Error("Invalid email action URL.");
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) {
    throw new Error("Invalid email action URL.");
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      throw new Error("Invalid email action URL.");
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid email action URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Email action URL must use http:// or https://.");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Email action URL must not include embedded credentials.");
  }
  return trimmed;
}

/**
 * Formats an expiry window in seconds accurately for human-readable email copy.
 */
export function formatEmailExpiryDuration(seconds: number): string {
  const safeSeconds = Math.max(60, Math.round(seconds));
  if (safeSeconds >= 3600 && safeSeconds % 3600 === 0) {
    const hours = safeSeconds / 3600;
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  if (safeSeconds >= 7200) {
    const hours = Math.round(safeSeconds / 3600);
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  const minutes = Math.max(1, Math.round(safeSeconds / 60));
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export function renderEmailEyebrow(
  label: string,
  tone: "default" | "security" = "default",
): string {
  const bg = tone === "security" ? EMAIL_THEME.eyebrowSecurityBg : EMAIL_THEME.eyebrowBg;
  return `                      <!-- Eyebrow Pill -->
                      <tr>
                        <td style="padding-bottom:14px;">
                          <span style="display:inline-block;background-color:${bg};border:1.5px solid ${EMAIL_THEME.charcoal};border-radius:999px;padding:3px 12px;font-size:11px;line-height:16px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;color:${EMAIL_THEME.charcoal};">${escapeEmailHtml(label)}</span>
                        </td>
                      </tr>`;
}

export function renderEmailHeading(text: string): string {
  return `                      <!-- Heading -->
                      <tr>
                        <td style="padding-bottom:8px;">
                          <h1 class="sd-heading" style="margin:0;font-size:24px;line-height:30px;font-weight:800;letter-spacing:-0.02em;color:${EMAIL_THEME.charcoal};">${escapeEmailHtml(text)}</h1>
                        </td>
                      </tr>`;
}

export function renderEmailParagraph(
  text: string,
  options: { paddingBottomPx?: number; size?: "body" | "supporting" } = {},
): string {
  const paddingBottom = options.paddingBottomPx ?? 20;
  const isSupporting = options.size === "supporting";
  const fontSize = isSupporting ? 13 : 15;
  const lineHeight = isSupporting ? 20 : 22;
  const color = isSupporting ? EMAIL_THEME.muted : EMAIL_THEME.body;
  return `                      <tr>
                        <td style="padding-bottom:${paddingBottom}px;font-size:${fontSize}px;line-height:${lineHeight}px;color:${color};word-break:break-word;overflow-wrap:anywhere;">
                          ${escapeEmailHtml(text)}
                        </td>
                      </tr>`;
}

export function renderEmailInfoCard(
  innerHtml: string,
  options: { paddingBottomPx?: number } = {},
): string {
  const paddingBottom = options.paddingBottomPx ?? 24;
  return `                      <!-- Information Card -->
                      <tr>
                        <td style="padding-bottom:${paddingBottom}px;">
                          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:separate;border-spacing:0;background-color:${EMAIL_THEME.cream};border:1.5px solid ${EMAIL_THEME.border};border-radius:12px;">
                            <tr>
                              <td class="sd-resource-cell" style="padding:18px 20px;">
${innerHtml}
                              </td>
                            </tr>
                          </table>
                        </td>
                      </tr>`;
}

export function renderEmailNoticeCard(
  title: string,
  body: string,
  options: { paddingBottomPx?: number } = {},
): string {
  const inner = `                                <p style="margin:0 0 4px 0;font-size:13px;line-height:19px;font-weight:700;color:${EMAIL_THEME.charcoal};">${escapeEmailHtml(title)}</p>
                                <p style="margin:0;font-size:13px;line-height:19px;color:${EMAIL_THEME.body};word-break:break-word;overflow-wrap:anywhere;">${escapeEmailHtml(body)}</p>`;
  return renderEmailInfoCard(inner, { paddingBottomPx: options.paddingBottomPx ?? 20 });
}

export function renderEmailPrimaryButton(
  label: string,
  href: string,
  options: { paddingBottomPx?: number } = {},
): string {
  const safeHref = escapeEmailHtml(validateTrustedEmailActionUrl(href));
  const paddingBottom = options.paddingBottomPx ?? 16;
  return `                      <!-- Primary Action -->
                      <tr>
                        <td style="padding-bottom:${paddingBottom}px;">
                          <a href="${safeHref}" style="display:inline-block;background-color:${EMAIL_THEME.royalBlue};color:${EMAIL_THEME.white};border:2px solid ${EMAIL_THEME.charcoal};border-radius:12px;padding:12px 24px;font-size:15px;line-height:20px;font-weight:700;text-decoration:none;text-align:center;">${escapeEmailHtml(label)}</a>
                        </td>
                      </tr>`;
}

export function renderEmailSecondaryActions(
  buttons: ReadonlyArray<{ label: string; href: string }>,
): string {
  const links = buttons.map((btn, index) => {
    const safeHref = escapeEmailHtml(validateTrustedEmailActionUrl(btn.href));
    const marginRight = index < buttons.length - 1 ? "8px" : "0";
    return `                          <a class="sd-sec-btn" href="${safeHref}" style="display:inline-block;background-color:${EMAIL_THEME.white};color:${EMAIL_THEME.charcoal};border:1.5px solid ${EMAIL_THEME.border};border-radius:10px;padding:9px 14px;margin:0 ${marginRight} 8px 0;font-size:13px;line-height:18px;font-weight:600;text-decoration:none;">${escapeEmailHtml(btn.label)}</a>`;
  });
  return `                      <!-- Secondary Actions -->
                      <tr>
                        <td style="border-top:1px solid ${EMAIL_THEME.divider};padding-top:20px;">
${links.join("\n")}
                        </td>
                      </tr>`;
}

/**
 * Renders a sensitive token-bearing URL strictly as visible, selectable HTML text
 * inside a branded SaveDue card — NEVER inside an anchor (`<a>`) or any navigable
 * HTML attribute (`href`, `action`, `formaction`, `src`).
 *
 * Rationale: Brevo click/open tracking cannot be fully disabled on this account
 * and rewrites explicit HTML hyperlinks containing sensitive tokens.
 */
export function renderEmailSensitiveActionUrlBox(options: {
  label: string;
  url: string;
  instruction: string;
  tone?: "primary" | "secondary";
  paddingBottomPx?: number;
}): string {
  const validated = validateTrustedEmailActionUrl(options.url);
  const safeUrl = escapeEmailHtml(validated);
  const safeLabel = escapeEmailHtml(options.label);
  const safeInstruction = escapeEmailHtml(options.instruction);
  const paddingBottom = options.paddingBottomPx ?? 20;
  const isPrimary = (options.tone ?? "primary") === "primary";
  const borderStyle = isPrimary
    ? `border:2px solid ${EMAIL_THEME.charcoal};border-bottom:4px solid ${EMAIL_THEME.charcoal};`
    : `border:1.5px solid ${EMAIL_THEME.border};`;

  return `                      <!-- Sensitive Action URL (Plain Text Only) -->
                      <tr>
                        <td style="padding-bottom:${paddingBottom}px;">
                          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:separate;border-spacing:0;background-color:${EMAIL_THEME.cream};${borderStyle}border-radius:12px;">
                            <tr>
                              <td class="sd-resource-cell" style="padding:18px 20px;">
                                <p style="margin:0 0 6px 0;font-size:11px;line-height:16px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;color:${EMAIL_THEME.royalBlueText};">${safeLabel}</p>
                                <p style="margin:0 0 12px 0;font-size:13px;line-height:19px;color:${EMAIL_THEME.body};">${safeInstruction}</p>
                                <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:separate;border-spacing:0;background-color:${EMAIL_THEME.white};border:1.5px solid ${EMAIL_THEME.border};border-radius:8px;">
                                  <tr>
                                    <td style="padding:12px 14px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,'Liberation Mono','Courier New',monospace;font-size:12px;line-height:18px;color:${EMAIL_THEME.charcoal};word-break:break-all;overflow-wrap:anywhere;-webkit-user-select:all;user-select:all;">${safeUrl}</td>
                                  </tr>
                                </table>
                              </td>
                            </tr>
                          </table>
                        </td>
                      </tr>`;
}

export function renderEmailDivider(paddingBottomPx = 18): string {
  return `                      <tr>
                        <td style="padding-bottom:${paddingBottomPx}px;">
                          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;">
                            <tr>
                              <td style="border-top:1px solid ${EMAIL_THEME.divider};font-size:0;line-height:0;">&nbsp;</td>
                            </tr>
                          </table>
                        </td>
                      </tr>`;
}

export function renderEmailFooter(footerLines: readonly string[]): string {
  const paragraphs = footerLines.map((line, index) => {
    const marginBottom = index < footerLines.length - 1 ? "6px" : "0";
    return `              <p style="margin:0 0 ${marginBottom} 0;">${escapeEmailHtml(line)}</p>`;
  });
  return `          <!-- Footer -->
          <tr>
            <td style="padding:18px 8px 0 8px;font-size:12px;line-height:18px;color:${EMAIL_THEME.muted};">
${paragraphs.join("\n")}
            </td>
          </tr>`;
}

export function renderEmailDocument(options: {
  subject: string;
  sectionsHtml: readonly string[];
  footerLines: readonly string[];
}): string {
  const escApp = escapeEmailHtml(APP_DISPLAY_NAME);
  const escTitle = escapeEmailHtml(options.subject);
  const sections = options.sectionsHtml.join("\n\n");
  const footer = renderEmailFooter(options.footerLines);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <title>${escTitle}</title>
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
<body style="margin:0;padding:0;background-color:${EMAIL_THEME.cream};color:${EMAIL_THEME.charcoal};font-family:${EMAIL_THEME.fontStack};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;background-color:${EMAIL_THEME.cream};">
    <tr>
      <td class="sd-outer-cell" align="center" style="padding:32px 16px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;max-width:${EMAIL_THEME.maxWidthPx}px;border-collapse:collapse;">
          <!-- Brand Header -->
          <tr>
            <td style="padding:0 4px 18px 4px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
                <tr>
                  <td style="vertical-align:middle;padding-right:10px;">
                    <span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;background-color:${EMAIL_THEME.yellow};border:2px solid ${EMAIL_THEME.charcoal};border-radius:8px;color:${EMAIL_THEME.charcoal};font-size:15px;font-weight:800;">&#9733;</span>
                  </td>
                  <td style="vertical-align:middle;">
                    <span style="font-size:20px;line-height:24px;font-weight:800;letter-spacing:-0.02em;color:${EMAIL_THEME.charcoal};">${escApp}<span style="color:${EMAIL_THEME.royalBlue};">.</span></span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Card -->
          <tr>
            <td>
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:separate;border-spacing:0;background-color:${EMAIL_THEME.white};border:2px solid ${EMAIL_THEME.charcoal};border-bottom:4px solid ${EMAIL_THEME.charcoal};border-radius:16px;">
                <tr>
                  <td class="sd-card-cell" style="padding:32px 28px;">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;">
${sections}
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

${footer}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderEmailPlainText(options: {
  heading: string;
  bodyLines: readonly string[];
  actionLabel?: string;
  actionUrl?: string;
  secondaryLinks?: ReadonlyArray<{ label: string; url: string }>;
  footerLines: readonly string[];
}): string {
  const lines: string[] = [
    APP_DISPLAY_NAME,
    "========================================",
    "",
    options.heading,
    "",
    ...options.bodyLines,
  ];
  if (options.actionLabel && options.actionUrl) {
    lines.push("", `${options.actionLabel}: ${validateTrustedEmailActionUrl(options.actionUrl)}`);
  }
  if (options.secondaryLinks && options.secondaryLinks.length > 0) {
    lines.push("", "---");
    for (const link of options.secondaryLinks) {
      lines.push(`${link.label}: ${validateTrustedEmailActionUrl(link.url)}`);
    }
  }
  if (options.footerLines.length > 0) {
    if (!options.secondaryLinks || options.secondaryLinks.length === 0) {
      lines.push("", "---");
    } else {
      lines.push("");
    }
    lines.push(...options.footerLines);
  }
  return lines.join("\n");
}

export interface EmailVerificationTemplateInput {
  verificationUrl: string;
  expiresInSeconds: number;
  recipientName?: string | null | undefined;
}

/**
 * Builds the transactional email verification message (sign-up & resend).
 * Preserves the exact verification URL and token semantics untouched.
 * Essential authentication email: never includes reminder unsubscribe controls.
 */
export function buildEmailVerificationTemplate(
  input: EmailVerificationTemplateInput,
): RenderedEmailTemplate {
  const verificationUrl = validateTrustedEmailActionUrl(input.verificationUrl);
  const expiryText = formatEmailExpiryDuration(input.expiresInSeconds);
  const name = sanitizeEmailInlineText(input.recipientName, 80);
  const subject = `Verify your ${APP_DISPLAY_NAME} email address`;
  const heading = "Verify your email address";
  const intro = name
    ? `Hi ${name}, welcome to ${APP_DISPLAY_NAME}. Please confirm this email address to activate your account.`
    : `Welcome to ${APP_DISPLAY_NAME}. Please confirm this email address to activate your account.`;
  const expirySummary = `This verification link is valid for ${expiryText}.`;
  const safetyTitle = "Didn't create this account?";
  const safetyBody =
    "You can safely ignore this email. No account will be activated until this email address is verified.";
  const footerLines = [
    `This is an essential account verification email from ${APP_DISPLAY_NAME}.`,
    `For your security, ${APP_DISPLAY_NAME} will never ask for your password by email.`,
  ];

  const text = renderEmailPlainText({
    heading,
    bodyLines: [intro, "", expirySummary, "", `${safetyTitle} ${safetyBody}`],
    actionLabel: "Verify email address",
    actionUrl: verificationUrl,
    footerLines,
  });

  const html = renderEmailDocument({
    subject,
    sectionsHtml: [
      renderEmailEyebrow("Email verification"),
      renderEmailHeading(heading),
      renderEmailParagraph(intro, { paddingBottomPx: 20 }),
      renderEmailInfoCard(
        `                                <p style="margin:0;font-size:14px;line-height:20px;color:${EMAIL_THEME.charcoal};"><strong>Link expires in:</strong> ${escapeEmailHtml(expiryText)}</p>
                                <p style="margin:6px 0 0 0;font-size:13px;line-height:19px;color:${EMAIL_THEME.muted};">Once verified, you can sign in to save links, add context, and schedule reminders.</p>`,
        { paddingBottomPx: 20 },
      ),
      renderEmailSensitiveActionUrlBox({
        label: "Verification link",
        url: verificationUrl,
        instruction:
          "Copy and paste this complete link into your browser address bar to verify your email address. To help protect your link from automated email-link rewriting, it is shown as plain text.",
        tone: "primary",
        paddingBottomPx: 22,
      }),
      renderEmailDivider(18),
      renderEmailNoticeCard(safetyTitle, safetyBody, { paddingBottomPx: 0 }),
    ],
    footerLines,
  });

  return { subject, text, html };
}

export interface PasswordResetTemplateInput {
  resetUrl: string;
  expiresInSeconds: number;
  recipientName?: string | null | undefined;
}

/**
 * Builds the transactional password reset email.
 * Preserves the exact reset URL and single-use token semantics untouched.
 * Essential authentication email: never includes reminder unsubscribe controls.
 */
export function buildPasswordResetTemplate(
  input: PasswordResetTemplateInput,
): RenderedEmailTemplate {
  const resetUrl = validateTrustedEmailActionUrl(input.resetUrl);
  const expiryText = formatEmailExpiryDuration(input.expiresInSeconds);
  const name = sanitizeEmailInlineText(input.recipientName, 80);
  const subject = `Reset your ${APP_DISPLAY_NAME} password`;
  const heading = "Reset your password";
  const intro = name
    ? `Hi ${name}, we received a request to reset the password for your ${APP_DISPLAY_NAME} account.`
    : `We received a request to reset the password for your ${APP_DISPLAY_NAME} account.`;
  const expirySummary = `This single-use reset link is valid for ${expiryText}.`;
  const safetyTitle = "Didn't request a password reset?";
  const safetyBody =
    "You can safely ignore this email. Your password won't change unless you open the link above and choose a new one.";
  const footerLines = [
    `This is an essential account security email from ${APP_DISPLAY_NAME}.`,
    `For your security, do not forward this email or share the reset link with anyone.`,
  ];

  const text = renderEmailPlainText({
    heading,
    bodyLines: [
      intro,
      "",
      expirySummary,
      "Completing a password reset signs out existing sessions on your account.",
      "",
      `${safetyTitle} ${safetyBody}`,
    ],
    actionLabel: "Reset password",
    actionUrl: resetUrl,
    footerLines,
  });

  const html = renderEmailDocument({
    subject,
    sectionsHtml: [
      renderEmailEyebrow("Password reset", "security"),
      renderEmailHeading(heading),
      renderEmailParagraph(intro, { paddingBottomPx: 20 }),
      renderEmailInfoCard(
        `                                <p style="margin:0;font-size:14px;line-height:20px;color:${EMAIL_THEME.charcoal};"><strong>Link expires in:</strong> ${escapeEmailHtml(expiryText)}</p>
                                <p style="margin:6px 0 0 0;font-size:13px;line-height:19px;color:${EMAIL_THEME.muted};">This link can only be used once. Completing a reset signs out existing sessions on your account.</p>`,
        { paddingBottomPx: 20 },
      ),
      renderEmailSensitiveActionUrlBox({
        label: "Password reset link",
        url: resetUrl,
        instruction:
          "Copy and paste this complete link into your browser address bar to choose a new password. To help protect your link from automated email-link rewriting, it is shown as plain text.",
        tone: "primary",
        paddingBottomPx: 22,
      }),
      renderEmailDivider(18),
      renderEmailNoticeCard(safetyTitle, safetyBody, { paddingBottomPx: 0 }),
    ],
    footerLines,
  });

  return { subject, text, html };
}

export interface PasswordChangedTemplateInput {
  forgotPasswordUrl?: string | null | undefined;
}

/**
 * Builds the transactional password-changed security notification email.
 * Never contains passwords or tokens. Optional CTA points strictly to the
 * static trusted `/forgot-password` route when provided.
 */
export function buildPasswordChangedTemplate(
  input: PasswordChangedTemplateInput = {},
): RenderedEmailTemplate {
  const forgotPasswordUrl = input.forgotPasswordUrl
    ? validateTrustedEmailActionUrl(input.forgotPasswordUrl)
    : undefined;
  const subject = `Your ${APP_DISPLAY_NAME} password was changed`;
  const heading = "Your password was changed";
  const intro = `Your ${APP_DISPLAY_NAME} account password was just changed, and all other active sessions were signed out.`;
  const safetyTitle = "Didn't make this change?";
  const safetyBody =
    "Reset your password immediately and review your active sessions after signing in.";
  const footerLines = [
    `This is an essential account security notice from ${APP_DISPLAY_NAME}.`,
    `If you made this change, no further action is required.`,
  ];

  const text = renderEmailPlainText({
    heading,
    bodyLines: [intro, "", `${safetyTitle} ${safetyBody}`],
    ...(forgotPasswordUrl ? { actionLabel: "Reset password", actionUrl: forgotPasswordUrl } : {}),
    footerLines,
  });

  const sectionsHtml = [
    renderEmailEyebrow("Security notice", "security"),
    renderEmailHeading(heading),
    renderEmailParagraph(intro, { paddingBottomPx: 20 }),
    renderEmailNoticeCard(safetyTitle, safetyBody, {
      paddingBottomPx: forgotPasswordUrl ? 22 : 0,
    }),
  ];
  if (forgotPasswordUrl) {
    sectionsHtml.push(
      renderEmailPrimaryButton("Reset password", forgotPasswordUrl, { paddingBottomPx: 4 }),
    );
  }

  const html = renderEmailDocument({
    subject,
    sectionsHtml,
    footerLines,
  });

  return { subject, text, html };
}
