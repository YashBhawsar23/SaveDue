import { describe, expect, it } from "vitest";
import {
  DELIVERY_STATUSES,
  NOTIFICATION_LIMITS,
  buildReminderEmailTemplate,
  buildReminderOccurrenceKey,
  deriveSafeEmailHostname,
  escapeEmailHtml,
  isValidUnsubscribeTokenFormat,
  listNotificationsQuerySchema,
  markAllReadRequestSchema,
  sanitizeEmailField,
  sanitizeNotificationPlainText,
  truncateUnicodeCodePoints,
  updateNotificationPreferencesRequestSchema,
  validateTrustedAppOrigin,
} from "./index.js";

const RESOURCE_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const ORIGIN = "https://savedue.example.invalid";
const UNSUB_URL = `${ORIGIN}/unsubscribe?token=abc_123`;

describe("Enhanced reminder email & shared notification helpers", () => {
  it("builds deterministic occurrence identity matching Stage 11 contract and exposes quota_deferred", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const ts = 1798765432123;
    expect(buildReminderOccurrenceKey(id, ts, "in_app")).toBe(`reminder:${id}:${ts}:in_app`);
    expect(buildReminderOccurrenceKey(id, ts, "email")).toBe(`reminder:${id}:${ts}:email`);
    expect(DELIVERY_STATUSES).toContain("quota_deferred");
  });

  it("builds single canonical enhanced HTML and plain-text template with privacy-preserving subject", () => {
    const tpl = buildReminderEmailTemplate({
      resourceId: RESOURCE_ID,
      userTitle: "MDN Web Accessibility Guide",
      userDescription: "Practical guide to semantic HTML, focus management, and ARIA.",
      normalisedUrl:
        "https://user:secretpass@developer.mozilla.org/en-US/docs/Web/Accessibility?token=TOP_SECRET#frag",
      extractedTitle: "Fallback Extracted Title",
      extractedDescription: "Fallback extracted description",
      dueAtIso: "2027-06-15T03:30:00.000Z",
      scheduledTimezone: "Asia/Kolkata",
      appPublicOrigin: `${ORIGIN}/`,
      unsubscribeUrl: UNSUB_URL,
    });

    // Privacy-preserving subject never leaks resource metadata.
    expect(tpl.subject).toBe("[SaveDue] You have a reminder due");
    expect(tpl.subject).not.toMatch(/[\r\n]/);
    expect(tpl.subject).not.toContain("MDN");
    expect(tpl.subject).not.toContain("TOP_SECRET");

    // Plain-text version contains all essential enhanced fields & safe links.
    expect(tpl.text).toContain("SaveDue");
    expect(tpl.text).toContain("It's time to revisit a saved link.");
    expect(tpl.text).toContain("MDN Web Accessibility Guide");
    expect(tpl.text).toContain("developer.mozilla.org");
    expect(tpl.text).toContain("Practical guide to semantic HTML, focus management, and ARIA.");
    expect(tpl.text).toContain("2027-06-15 at 09:00");
    expect(tpl.text).toContain("Asia/Kolkata");
    expect(tpl.text).toContain(`${ORIGIN}/app/resources/${RESOURCE_ID}`);
    expect(tpl.text).toContain(`${ORIGIN}/settings`);
    expect(tpl.text).toContain(UNSUB_URL);
    expect(tpl.text).toContain("Private notes are never included");
    // Sensitive URL parts MUST NEVER appear.
    expect(tpl.text).not.toContain("secretpass");
    expect(tpl.text).not.toContain("TOP_SECRET");
    expect(tpl.text).not.toContain("#frag");
    expect(tpl.text).not.toContain("Fallback Extracted Title");

    // HTML version uses SaveDue palette, table layout, inline styles, no scripts/remote images/trackers.
    expect(tpl.html).toContain("It&#39;s time to revisit a saved link.");
    expect(tpl.html).toContain("MDN Web Accessibility Guide");
    expect(tpl.html).toContain("developer.mozilla.org");
    expect(tpl.html).toContain("Practical guide to semantic HTML, focus management, and ARIA.");
    expect(tpl.html).toContain("2027-06-15 at 09:00");
    expect(tpl.html).toContain(`href="${ORIGIN}/app/resources/${RESOURCE_ID}"`);
    expect(tpl.html).toContain("View saved link");
    expect(tpl.html).toContain(`href="${ORIGIN}/settings"`);
    expect(tpl.html).toContain("Manage email preferences");
    // Unsubscribe token URL must be plain visible text only (never inside href or navigable attributes).
    expect(tpl.html).not.toMatch(/(?:href|src|action|formaction)\s*=\s*["'][^"']*\/unsubscribe/i);
    expect(tpl.html).not.toMatch(/(?:href|src|action|formaction)\s*=\s*["'][^"']*abc_123/i);
    expect(tpl.html).toContain(UNSUB_URL);
    expect(tpl.html).toContain("Unsubscribe link (confirmation required)");
    expect(tpl.html).toContain("#2441d5");
    expect(tpl.html).toContain("#fdf5e9");
    expect(tpl.html).toContain("#ffd641");
    expect(tpl.html).toContain("#211915");
    expect(tpl.html).not.toContain("secretpass");
    expect(tpl.html).not.toContain("TOP_SECRET");
    expect(tpl.html).not.toContain("#frag");
    expect(tpl.html).not.toMatch(/<script\b/i);
    expect(tpl.html).not.toMatch(/<img\b/i);
    expect(tpl.html).not.toMatch(/<link\b[^>]+stylesheet/i);
  });

  it("enforces deterministic fallback priority for title, description, hostname, and timezone", () => {
    // 1. Saved description absent -> uses extracted description; saved title absent -> uses extracted title.
    const extractedFallback = buildReminderEmailTemplate({
      resourceId: RESOURCE_ID,
      userTitle: "   ",
      userDescription: null,
      normalisedUrl: "https://example.org/deep/path?a=1",
      extractedTitle: "Extracted Page Title",
      extractedDescription: "Extracted public description.",
      dueAtIso: "2027-03-20T12:00:00.000Z",
      scheduledTimezone: "Not/A_Timezone",
      appPublicOrigin: ORIGIN,
      unsubscribeUrl: UNSUB_URL,
    });
    expect(extractedFallback.text).toContain("Title: Extracted Page Title");
    expect(extractedFallback.text).toContain("Description: Extracted public description.");
    expect(extractedFallback.text).toContain("example.org");
    expect(extractedFallback.text).toContain("UTC");
    expect(extractedFallback.text).not.toContain("Not/A_Timezone");

    // 2. Both titles absent -> hostname; both descriptions absent -> description section omitted.
    const hostFallback = buildReminderEmailTemplate({
      resourceId: RESOURCE_ID,
      userTitle: null,
      extractedTitle: null,
      userDescription: null,
      extractedDescription: "   ",
      normalisedUrl: "https://docs.example.net/guide",
      dueAtIso: "2027-03-20T12:00:00.000Z",
      scheduledTimezone: "UTC",
      appPublicOrigin: ORIGIN,
      unsubscribeUrl: UNSUB_URL,
    });
    expect(hostFallback.text).toContain("Title: docs.example.net");
    expect(hostFallback.text).toContain("Website: docs.example.net");
    expect(hostFallback.text).not.toContain("Description:");

    // 3. Malformed/unsupported URLs & missing metadata -> safe neutral fallback "Saved resource".
    const neutral = buildReminderEmailTemplate({
      resourceId: RESOURCE_ID,
      userTitle: null,
      extractedTitle: null,
      normalisedUrl: "javascript:alert(1)",
      sourceHost: "bad host/with/slashes",
      dueAtIso: "2027-03-20T12:00:00.000Z",
      scheduledTimezone: "UTC",
      appPublicOrigin: ORIGIN,
      unsubscribeUrl: UNSUB_URL,
    });
    expect(neutral.text).toContain("Title: Saved resource");
    expect(neutral.text).not.toContain("Website:");
    expect(neutral.text).not.toContain("javascript:");
    expect(neutral.html).not.toContain("javascript:");
    expect(neutral.text).not.toContain("null");
    expect(neutral.text).not.toContain("undefined");
  });

  it("escapes malicious HTML/attributes and rejects unsafe origins, resource IDs, and unsubscribe URLs", () => {
    const xssTitle = `<img src=x onerror=alert(1)> "Title" & 'More'`;
    const xssDesc = `<a href="javascript:alert(2)">Fake button</a><script>evil()</script>`;
    const tpl = buildReminderEmailTemplate({
      resourceId: RESOURCE_ID,
      userTitle: xssTitle,
      userDescription: xssDesc,
      normalisedUrl: "https://example.com/page",
      dueAtIso: "2027-06-15T10:00:00.000Z",
      scheduledTimezone: "UTC",
      appPublicOrigin: ORIGIN,
      unsubscribeUrl: UNSUB_URL,
    });

    expect(tpl.html).not.toContain("<img");
    expect(tpl.html).not.toContain("<script");
    expect(tpl.html).not.toContain('href="javascript:');
    expect(tpl.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(tpl.html).toContain("&quot;Title&quot; &amp; &#39;More&#39;");
    expect(tpl.html).toContain(
      "&lt;a href=&quot;javascript:alert(2)&quot;&gt;Fake button&lt;/a&gt;",
    );
    expect(escapeEmailHtml(`<>&"'`)).toBe("&lt;&gt;&amp;&quot;&#39;");

    // Reject untrusted origin, bad resourceId, and mismatched unsubscribe URL origin/path.
    expect(() =>
      buildReminderEmailTemplate({
        resourceId: RESOURCE_ID,
        dueAtIso: "2027-06-15T10:00:00.000Z",
        scheduledTimezone: "UTC",
        appPublicOrigin: "https://evil.example?next=https://savedue.example.invalid",
        unsubscribeUrl: UNSUB_URL,
      }),
    ).toThrow(/Invalid trusted app origin/);

    expect(() =>
      buildReminderEmailTemplate({
        resourceId: "../../settings",
        dueAtIso: "2027-06-15T10:00:00.000Z",
        scheduledTimezone: "UTC",
        appPublicOrigin: ORIGIN,
        unsubscribeUrl: UNSUB_URL,
      }),
    ).toThrow(/Invalid resource identifier/);

    expect(() =>
      buildReminderEmailTemplate({
        resourceId: RESOURCE_ID,
        dueAtIso: "2027-06-15T10:00:00.000Z",
        scheduledTimezone: "UTC",
        appPublicOrigin: ORIGIN,
        unsubscribeUrl: "https://attacker.invalid/unsubscribe?token=abc_123",
      }),
    ).toThrow(/trusted app origin/);

    expect(() =>
      buildReminderEmailTemplate({
        resourceId: RESOURCE_ID,
        dueAtIso: "2027-06-15T10:00:00.000Z",
        scheduledTimezone: "UTC",
        appPublicOrigin: ORIGIN,
        unsubscribeUrl: `${ORIGIN}/api/reminders/complete?token=abc_123`,
      }),
    ).toThrow(/unsubscribe route/);
  });

  it("handles Unicode code-point truncation, control-char stripping, and DST offsets safely", () => {
    expect(sanitizeNotificationPlainText("Title\r\nBcc: evil@attacker.invalid")).toBe(
      "Title Bcc: evil@attacker.invalid",
    );
    expect(sanitizeNotificationPlainText("   \n\t  ")).toBe("Saved link");
    expect(sanitizeEmailField("   \r\n\t  ", 100)).toBeNull();

    // Emoji surrogate pairs must never be split.
    const emojiTitle = "📚".repeat(200);
    const truncTitle = truncateUnicodeCodePoints(
      emojiTitle,
      NOTIFICATION_LIMITS.MAX_EMAIL_RESOURCE_TITLE_CODE_POINTS,
    );
    expect(Array.from(truncTitle).length).toBeLessThanOrEqual(
      NOTIFICATION_LIMITS.MAX_EMAIL_RESOURCE_TITLE_CODE_POINTS,
    );
    expect(truncTitle.endsWith("…")).toBe(true);
    expect(() => encodeURIComponent(truncTitle)).not.toThrow();

    // Long description truncation.
    const longDesc = "Accessible design systems help teams build resilient interfaces. ".repeat(12);
    const truncDesc = sanitizeEmailField(
      longDesc,
      NOTIFICATION_LIMITS.MAX_EMAIL_RESOURCE_DESCRIPTION_CODE_POINTS,
    )!;
    expect(Array.from(truncDesc).length).toBeLessThanOrEqual(
      NOTIFICATION_LIMITS.MAX_EMAIL_RESOURCE_DESCRIPTION_CODE_POINTS,
    );
    expect(truncDesc.endsWith("…")).toBe(true);

    // DST offset handling (summer EDT vs winter EST).
    const summer = buildReminderEmailTemplate({
      resourceId: RESOURCE_ID,
      userTitle: "Summer Check",
      dueAtIso: "2027-07-01T14:00:00.000Z",
      scheduledTimezone: "America/New_York",
      appPublicOrigin: ORIGIN,
      unsubscribeUrl: UNSUB_URL,
    });
    expect(summer.text).toContain("2027-07-01 at 10:00 (UTC-04:00)");

    const winter = buildReminderEmailTemplate({
      resourceId: RESOURCE_ID,
      userTitle: "Winter Check",
      dueAtIso: "2027-01-15T15:00:00.000Z",
      scheduledTimezone: "America/New_York",
      appPublicOrigin: ORIGIN,
      unsubscribeUrl: UNSUB_URL,
    });
    expect(winter.text).toContain("2027-01-15 at 10:00 (UTC-05:00)");

    // Safe hostname derivation edge cases.
    expect(deriveSafeEmailHostname("https://USER:PASS@Example.COM./a?b=c#d")).toBe("example.com");
    expect(deriveSafeEmailHostname("javascript:alert(1)", "fallback.example.org")).toBe(
      "fallback.example.org",
    );
    expect(deriveSafeEmailHostname("not a url", "user@evil.example")).toBeNull();
  });

  it("strictly validates trusted app origins and notification schemas (no email format preference)", () => {
    expect(validateTrustedAppOrigin("https://savedue.example.invalid")).toEqual({
      ok: true,
      origin: "https://savedue.example.invalid",
    });
    expect(validateTrustedAppOrigin("https://savedue.example.invalid/")).toEqual({
      ok: true,
      origin: "https://savedue.example.invalid",
    });
    expect(validateTrustedAppOrigin("http://127.0.0.1:5173")).toEqual({
      ok: true,
      origin: "http://127.0.0.1:5173",
    });
    expect(validateTrustedAppOrigin("https://user:pass@savedue.example.invalid").ok).toBe(false);
    expect(validateTrustedAppOrigin("https://savedue.example.invalid/subpath").ok).toBe(false);
    expect(validateTrustedAppOrigin("https://savedue.example.invalid?next=evil").ok).toBe(false);
    expect(validateTrustedAppOrigin("https://savedue.example.invalid#frag").ok).toBe(false);
    expect(validateTrustedAppOrigin("javascript:alert(1)").ok).toBe(false);
    expect(validateTrustedAppOrigin("ftp://savedue.example.invalid").ok).toBe(false);

    expect(isValidUnsubscribeTokenFormat("A".repeat(43))).toBe(true);
    expect(isValidUnsubscribeTokenFormat("short")).toBe(false);
    expect(isValidUnsubscribeTokenFormat("bad token with spaces " + "A".repeat(30))).toBe(false);

    expect(listNotificationsQuerySchema.parse({})).toEqual({ view: "all", limit: 25 });
    expect(listNotificationsQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(markAllReadRequestSchema.safeParse({ extra: true }).success).toBe(false);
    expect(updateNotificationPreferencesRequestSchema.safeParse({}).success).toBe(false);
    expect(
      updateNotificationPreferencesRequestSchema.safeParse({ emailRemindersEnabled: true }).success,
    ).toBe(true);
    // Explicitly reject any unknown email-format preference field.
    expect(
      updateNotificationPreferencesRequestSchema.safeParse({
        emailRemindersEnabled: true,
        emailFormat: "standard",
      }).success,
    ).toBe(false);
  });
});
