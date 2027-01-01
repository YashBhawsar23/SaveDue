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

  it("reminder emails use URL-slug fallback when userTitle and extractedTitle are absent without inventing facts", () => {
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

    expect(email.text).toContain("Kashmir");
    expect(email.text).toContain("Gurez Valley");
    expect(email.text).not.toMatch(/six days|6 days|\bboy\b/i);
    expect(email.html).toContain("Gurez Valley");
  });

  it("FIX-S23R-01: reminder emails exclude sensitive URL path tokens, invite codes, and encoded emails", () => {
    const sensitiveUrls = [
      "https://app.example.com/reset-password/canary-reset-secret-99",
      "https://app.example.com/invite/canary-invite-code-88",
      "https://app.example.com/profile/jane.canary%40example.invalid",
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
      expect(email.text, url).not.toMatch(/canary/i);
      expect(email.html, url).not.toMatch(/canary/i);
      expect(email.text, url).toContain("app.example.com");
      expect(email.html, url).toContain("app.example.com");
    }
  });
});
