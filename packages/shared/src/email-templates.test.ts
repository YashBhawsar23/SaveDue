import { describe, expect, it } from "vitest";
import {
  EMAIL_THEME,
  buildEmailVerificationTemplate,
  buildPasswordChangedTemplate,
  buildPasswordResetTemplate,
  formatEmailExpiryDuration,
  validateTrustedEmailActionUrl,
} from "./email-templates.js";
import { buildReminderEmailTemplate } from "./notifications.js";

function assertSharedBranding(html: string) {
  expect(html).toContain("<!doctype html>");
  expect(html).toContain(`max-width:${EMAIL_THEME.maxWidthPx}px`);
  expect(html).toContain(EMAIL_THEME.cream);
  expect(html).toContain(EMAIL_THEME.royalBlue);
  expect(html).toContain(EMAIL_THEME.yellow);
  expect(html).toContain(EMAIL_THEME.charcoal);
  expect(html).toContain(EMAIL_THEME.border);
  expect(html).toContain("border-collapse:separate;border-spacing:0");
  expect(html).toContain("SaveDue");
  // Zero remote images, external fonts, tracking pixels, or scripts.
  expect(html.toLowerCase()).not.toContain("<img");
  expect(html.toLowerCase()).not.toContain("<script");
  expect(html.toLowerCase()).not.toContain("@font-face");
  expect(html.toLowerCase()).not.toContain("fonts.googleapis.com");
}

function assertNoNavigableSensitiveUrl(html: string, rawUrl: string, tokenFragment: string) {
  const escapedToken = tokenFragment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedPrefix = rawUrl.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Never inside href, src, action, or formaction attributes (quoted or unquoted).
  expect(html).not.toMatch(
    new RegExp(`(?:href|src|action|formaction)\\s*=\\s*["'][^"']*${escapedToken}`, "i"),
  );
  expect(html).not.toMatch(
    new RegExp(`(?:href|src|action|formaction)\\s*=\\s*["'][^"']*${escapedPrefix}`, "i"),
  );
  expect(html).not.toMatch(
    new RegExp(`(?:href|src|action|formaction)\\s*=\\s*[^\\s>]*${escapedToken}`, "i"),
  );
}

describe("Shared transactional email design system", () => {
  it("formats expiry durations accurately across minutes and hours", () => {
    expect(formatEmailExpiryDuration(60)).toBe("1 minute");
    expect(formatEmailExpiryDuration(1800)).toBe("30 minutes");
    expect(formatEmailExpiryDuration(3600)).toBe("1 hour");
    expect(formatEmailExpiryDuration(86400)).toBe("24 hours");
    expect(formatEmailExpiryDuration(10800)).toBe("3 hours");
    expect(formatEmailExpiryDuration(5400)).toBe("90 minutes");
  });

  it("validates action URLs strictly without rewriting tokens or query semantics", () => {
    const raw =
      "https://savedue.example.invalid/api/auth/verify-email?token=a.b-c_d%3D%3D&callbackURL=%2Fverify-email%3Fverified%3Dtrue";
    expect(validateTrustedEmailActionUrl(raw)).toBe(raw);
    expect(() => validateTrustedEmailActionUrl("javascript:alert(1)")).toThrow();
    expect(() => validateTrustedEmailActionUrl("ftp://savedue.example.invalid/reset")).toThrow();
    expect(() =>
      validateTrustedEmailActionUrl("https://u:p@savedue.example.invalid/reset"),
    ).toThrow();
    expect(() =>
      validateTrustedEmailActionUrl("https://savedue.example.invalid/\r\nInject: 1"),
    ).toThrow();
    expect(() => validateTrustedEmailActionUrl("")).toThrow();
  });

  it("builds branded email verification template with exact URL, escaping, expiry, and no unsubscribe controls", () => {
    const verifyUrl =
      "https://savedue.example.invalid/api/auth/verify-email?token=FAKE_JWT_TOKEN_123&callbackURL=%2Fverify-email%3Fverified%3Dtrue";
    const tpl = buildEmailVerificationTemplate({
      verificationUrl: verifyUrl,
      expiresInSeconds: 86400,
      recipientName: `<script>alert("xss")</script> & Amina 📚`,
    });

    expect(tpl.subject).toBe("Verify your SaveDue email address");
    assertSharedBranding(tpl.html);
    expect(tpl.html).toContain("Email verification");
    expect(tpl.html).toContain("Verify your email address");
    expect(tpl.html).toContain("24 hours");
    expect(tpl.html).toContain(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; Amina 📚",
    );
    expect(tpl.html).not.toContain("<script>alert");
    expect(tpl.html).toContain("Didn&#39;t create this account?");
    // Complete escaped URL is rendered as visible selectable text, NEVER as a navigable HTML attribute.
    expect(tpl.html).not.toMatch(/<a\b/i);
    assertNoNavigableSensitiveUrl(tpl.html, verifyUrl, "FAKE_JWT_TOKEN_123");
    expect(tpl.html).toContain(
      "https://savedue.example.invalid/api/auth/verify-email?token=FAKE_JWT_TOKEN_123&amp;callbackURL=%2Fverify-email%3Fverified%3Dtrue",
    );
    expect(tpl.html).toContain("user-select:all");
    expect(tpl.html).toContain("Verification link");
    expect(tpl.text).toContain(verifyUrl);
    expect(tpl.text).toContain("24 hours");
    expect(tpl.text).toContain("Didn't create this account?");
    // Essential auth email: zero reminder unsubscribe or preference links.
    expect(tpl.html.toLowerCase()).not.toContain("unsubscribe");
    expect(tpl.text.toLowerCase()).not.toContain("unsubscribe");
    expect(tpl.html).not.toContain("Manage email preferences");
    expect(tpl.text).not.toContain("Manage email preferences");
  });

  it("handles missing and unusually long Unicode display names safely in verification & reset emails", () => {
    const longUnicode = "🚀".repeat(120);
    const verifyTpl = buildEmailVerificationTemplate({
      verificationUrl: "https://savedue.example.invalid/api/auth/verify-email?token=FAKE_1",
      expiresInSeconds: 3600,
      recipientName: "   \r\n   ",
    });
    expect(verifyTpl.text).toContain("Welcome to SaveDue.");
    expect(verifyTpl.html).toContain("1 hour");

    const resetTpl = buildPasswordResetTemplate({
      resetUrl:
        "https://savedue.example.invalid/api/auth/reset-password/FAKE_RESET_2?callbackURL=%2Freset-password",
      expiresInSeconds: 1800,
      recipientName: longUnicode,
    });
    expect(resetTpl.subject).toBe("Reset your SaveDue password");
    assertSharedBranding(resetTpl.html);
    expect(resetTpl.html).toContain("Password reset");
    expect(resetTpl.html).toContain("Reset your password");
    expect(resetTpl.html).toContain("30 minutes");
    expect(resetTpl.html).toContain("…");
    expect(resetTpl.html).toContain("Didn&#39;t request a password reset?");
    expect(resetTpl.html).toContain("This link can only be used once.");
    // Zero HTML anchors or navigable attributes carrying reset tokens; full escaped URL stays visible.
    expect(resetTpl.html).not.toMatch(/<a\b/i);
    assertNoNavigableSensitiveUrl(
      resetTpl.html,
      "https://savedue.example.invalid/api/auth/reset-password/FAKE_RESET_2",
      "FAKE_RESET_2",
    );
    expect(resetTpl.html).toContain(
      "https://savedue.example.invalid/api/auth/reset-password/FAKE_RESET_2?callbackURL=%2Freset-password",
    );
    expect(resetTpl.html).toContain("Password reset link");
    expect(resetTpl.text).toContain("single-use");
    expect(resetTpl.text).toContain(
      "https://savedue.example.invalid/api/auth/reset-password/FAKE_RESET_2?callbackURL=%2Freset-password",
    );
    expect(resetTpl.text).toContain("30 minutes");
    expect(resetTpl.html.toLowerCase()).not.toContain("unsubscribe");
    expect(resetTpl.text.toLowerCase()).not.toContain("unsubscribe");
    // No broken lone UTF-16 surrogates.
    expect(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(resetTpl.html),
    ).toBe(false);
  });

  it("builds branded password-changed security notification with and without static recovery CTA", () => {
    const withLink = buildPasswordChangedTemplate({
      forgotPasswordUrl: "https://savedue.example.invalid/forgot-password",
    });
    expect(withLink.subject).toBe("Your SaveDue password was changed");
    assertSharedBranding(withLink.html);
    expect(withLink.html).toContain("Security notice");
    expect(withLink.html).toContain("Your password was changed");
    expect(withLink.html).toContain(`href="https://savedue.example.invalid/forgot-password"`);
    expect(withLink.text).toContain("https://savedue.example.invalid/forgot-password");
    expect(withLink.html.toLowerCase()).not.toContain("unsubscribe");
    expect(withLink.text.toLowerCase()).not.toContain("unsubscribe");

    const withoutLink = buildPasswordChangedTemplate();
    assertSharedBranding(withoutLink.html);
    expect(withoutLink.html).not.toContain("forgot-password");
    expect(withoutLink.text).not.toContain("forgot-password");
  });

  it("keeps reminder email aligned with the shared design system and preserves all privacy controls", () => {
    const tpl = buildReminderEmailTemplate({
      resourceId: "11111111-1111-4111-8111-111111111111",
      userTitle: "WCAG Contrast Notes",
      userDescription: "Check button and input borders.",
      normalisedUrl: "https://example.org/wcag?secret=HIDDEN_CANARY",
      sourceHost: "example.org",
      dueAtIso: "2027-01-15T14:30:00.000Z",
      scheduledTimezone: "UTC",
      appPublicOrigin: "https://savedue.example.invalid",
      unsubscribeUrl:
        "https://savedue.example.invalid/unsubscribe?token=FAKE_UNSUB_TOKEN_1234567890",
    });
    assertSharedBranding(tpl.html);
    expect(tpl.subject).toBe("[SaveDue] You have a reminder due");
    expect(tpl.html).toContain("Reminder due");
    expect(tpl.html).toContain("WCAG Contrast Notes");
    expect(tpl.html).toContain("View saved link");
    expect(tpl.html).toContain("Manage email preferences");
    expect(tpl.html).toContain("Unsubscribe link (confirmation required)");
    // Non-sensitive navigation links remain HTML buttons.
    expect(tpl.html).toContain(
      `href="https://savedue.example.invalid/app/resources/11111111-1111-4111-8111-111111111111"`,
    );
    expect(tpl.html).toContain(`href="https://savedue.example.invalid/settings"`);
    // Token-bearing unsubscribe URL is strictly visible text, NEVER in any navigable HTML attribute.
    assertNoNavigableSensitiveUrl(
      tpl.html,
      "https://savedue.example.invalid/unsubscribe",
      "FAKE_UNSUB_TOKEN_1234567890",
    );
    expect(tpl.html).toContain(
      "https://savedue.example.invalid/unsubscribe?token=FAKE_UNSUB_TOKEN_1234567890",
    );
    expect(tpl.html).not.toContain("HIDDEN_CANARY");
    expect(tpl.text).not.toContain("HIDDEN_CANARY");
  });

  it("escapes HTML entities and preserves percent-encoded characters inside sensitive URL boxes", () => {
    const encodedUrl =
      'https://savedue.example.invalid/api/auth/verify-email?token=abc%2B123%3D%3D&next=%2Fapp%2Fhome&x=<img src=x onerror=1>&q="test"\'v';
    const tpl = buildEmailVerificationTemplate({
      verificationUrl: encodedUrl,
      expiresInSeconds: 3600,
    });
    expect(tpl.html).not.toMatch(/<a\b/i);
    expect(tpl.html).not.toMatch(/<img\b/i);
    expect(tpl.html).toContain("abc%2B123%3D%3D&amp;next=%2Fapp%2Fhome");
    expect(tpl.html).toContain("&lt;img src=x onerror=1&gt;");
    expect(tpl.html).toContain("&quot;test&quot;&#39;v");
    expect(tpl.text).toContain(encodedUrl);
  });
});
