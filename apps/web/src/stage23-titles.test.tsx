import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { buildReminderEmailTemplate } from "@saved-resources/shared/notifications";
import { getResourceDisplayTitle, resolveResourceTitleMeta } from "./lib/resources-api.js";

afterEach(() => {
  cleanup();
});

describe("Stage 23 — Web resource title resolution & email fallback", () => {
  it("uses extraction.title from summary payloads without requiring detail fetch", () => {
    const resource = {
      title: null,
      originalUrl:
        "https://jobs-ta.pwc.com/global/en/job/781086WD/MS-IT-Infra-Cloud-Associate-Network-operate",
      normalisedUrl:
        "https://jobs-ta.pwc.com/global/en/job/781086WD/MS-IT-Infra-Cloud-Associate-Network-operate",
      extraction: {
        title: "MS IT Infra Cloud Associate – Network Operations | PwC",
        siteName: "PwC",
      },
    };
    expect(getResourceDisplayTitle(resource)).toBe(
      "MS IT Infra Cloud Associate – Network Operations | PwC",
    );
    expect(resolveResourceTitleMeta(resource)).toEqual({
      title: "MS IT Infra Cloud Associate – Network Operations | PwC",
      source: "metadata",
      isUserAuthored: false,
    });
  });

  it("falls back to URL slug when extraction title is absent or generic, and keeps manual title supreme", () => {
    const url = "https://docs.example.com/guides/introduction-to-postgresql-indexing";
    expect(
      getResourceDisplayTitle({
        title: null,
        originalUrl: url,
        normalisedUrl: url,
        extraction: { title: null, siteName: null },
      }),
    ).toBe("Introduction to PostgreSQL Indexing");

    expect(
      getResourceDisplayTitle({
        title: "My Saved Indexing Reference",
        originalUrl: url,
        normalisedUrl: url,
        extraction: { title: "Some Extracted Title", siteName: null },
      }),
    ).toBe("My Saved Indexing Reference");

    // Plain-text rendering safety check for React DOM.
    const malicious = "<img src=x onerror=alert(1)> Safe Article Title";
    render(
      <h2 data-testid="title">
        {getResourceDisplayTitle({
          title: null,
          originalUrl: url,
          normalisedUrl: url,
          extraction: { title: malicious, siteName: null },
        })}
      </h2>,
    );
    const el = screen.getByTestId("title");
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toContain("Safe Article Title");
  });

  it("reminder emails intentionally exclude unverified URL-slug fallback titles and fall back to safe hostname", () => {
    const email = buildReminderEmailTemplate({
      appPublicOrigin: "https://savedue.online",
      resourceId: "123e4567-e89b-12d3-a456-426614174000",
      userTitle: null,
      extractedTitle: null,
      normalisedUrl:
        "https://www.aajtak.in/india/news/story/kashmir-gurez-valley-avalanche-rescue-six-year-child-suhel-survives-ntc-acwi-rptc-2735999-2027-01-01",
      sourceHost: "aajtak.in",
      userDescription: null,
      extractedDescription: null,
      dueAtIso: "2027-01-02T10:00:00.000Z",
      scheduledTimezone: "UTC",
      unsubscribeUrl: "https://savedue.online/unsubscribe?token=synthetic-token-12345",
    });

    expect(email.text).toContain("Title: www.aajtak.in");
    expect(email.text).not.toMatch(/Kashmir|Gurez|six days|6 days|\bboy\b/i);
    expect(email.html).toContain("www.aajtak.in");
    expect(email.html).not.toMatch(/Kashmir|Gurez/i);
  });

  it("FIX-S23R-01 / FIX-S23R2-01: reminder emails exclude all sensitive URL path canaries from HTML and plain text", () => {
    const sensitiveUrls = [
      "https://app.example.com/reset-password/canary-reset-secret-99",
      "https://app.example.com/invite/canary-invite-code-88",
      "https://app.example.com/profile/jane.canary%40example.invalid",
      "https://app.example.com/blog/share/RoseGardenAccessCode",
      "https://app.example.com/docs/invite/TeamAlphaCode",
      "https://app.example.com/private%2Fshare%2FRoseGardenAccessCode",
      "https://app.example.com/reset-password%2frose-garden-code",
      "https://app.example.com/auth%5creset%5cRoseGardenAccessCode",
      "https://app.example.com/s/TeamAlphaCode",
      "https://app.example.com/login/TeamAlphaCode",
      "https://app.example.com/share;code=RoseGardenAccessCode",
      "https://app.example.com/docs/engineering-guide/verify-email/TeamAlphaCode",
    ];

    for (const url of sensitiveUrls) {
      const email = buildReminderEmailTemplate({
        appPublicOrigin: "https://savedue.online",
        resourceId: "123e4567-e89b-12d3-a456-426614174000",
        userTitle: null,
        extractedTitle: null,
        normalisedUrl: url,
        sourceHost: "app.example.com",
        userDescription: null,
        extractedDescription: null,
        dueAtIso: "2027-01-02T10:00:00.000Z",
        scheduledTimezone: "UTC",
        unsubscribeUrl: "https://savedue.online/unsubscribe?token=synthetic-token-12345",
      });
      expect(email.text, url).not.toMatch(/canary|rosegarden|teamalpha|rose-garden/i);
      expect(email.html, url).not.toMatch(/canary|rosegarden|teamalpha|rose-garden/i);
      expect(email.text, url).toContain("app.example.com");
      expect(email.html, url).toContain("app.example.com");
    }
  });

  it("FIX-S23R3: Medium author-handle article displays descriptive title in-app while outbound reminder emails stay hostname-only", () => {
    const mediumUrl =
      "https://medium.com/@bharatkalra244/complete-computer-networking-guide-for-software-engineers-everything-to-crack-your-next-interview-a3879cce4cd9";
    const expectedTitle =
      "Complete Computer Networking Guide for Software Engineers Everything to Crack Your Next Interview";

    // Library / Dashboard / Detail shared display resolver:
    expect(
      getResourceDisplayTitle({
        title: null,
        originalUrl: mediumUrl,
        normalisedUrl: mediumUrl,
        extraction: { title: null, siteName: null },
      }),
    ).toBe(expectedTitle);
    expect(
      resolveResourceTitleMeta({
        title: null,
        originalUrl: mediumUrl,
        normalisedUrl: mediumUrl,
        extraction: { title: null, siteName: null },
      }),
    ).toEqual({ title: expectedTitle, source: "url_slug", isUserAuthored: false });

    // Outbound reminder email MUST exclude unverified URL-derived titles:
    const email = buildReminderEmailTemplate({
      appPublicOrigin: "https://savedue.online",
      resourceId: "123e4567-e89b-12d3-a456-426614174000",
      userTitle: null,
      extractedTitle: null,
      normalisedUrl: mediumUrl,
      sourceHost: "medium.com",
      userDescription: null,
      extractedDescription: null,
      dueAtIso: "2027-01-02T10:00:00.000Z",
      scheduledTimezone: "UTC",
      unsubscribeUrl: "https://savedue.online/unsubscribe?token=synthetic-token-12345",
    });
    expect(email.text).toContain("Title: medium.com");
    expect(email.text).not.toMatch(/bharatkalra|Computer Networking|a3879cce4cd9/i);
    expect(email.html).toContain("medium.com");
    expect(email.html).not.toMatch(/bharatkalra|Computer Networking|a3879cce4cd9/i);
  });
});
