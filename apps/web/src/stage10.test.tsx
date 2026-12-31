import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { AiPreferencesCard } from "./components/account/AiPreferencesCard.js";
import { EnrichmentPanel } from "./components/resources/EnrichmentPanel.js";
import { ToastProvider } from "./components/ui/Toast.js";
import type { EnrichmentDetail } from "./lib/enrichment-api.js";
import { RouterProvider } from "./router.js";

const mockUser = {
  user: {
    id: "user-s10-1",
    name: "Alice AI",
    email: "alice-s10@example.com",
    emailVerified: true,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  preferences: { timezone: "UTC", updatedAt: "2026-12-01T00:00:00.000Z" },
  session: {
    id: "sess-s10-1",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  },
};

const RESOURCE_ID = "22222222-2222-4222-8222-222222222222";
const ENR_ID_1 = "33333333-3333-4333-8333-333333333333";
const ENR_ID_2 = "44444444-4444-4444-8444-444444444444";

function makeEnrichment(overrides: Partial<EnrichmentDetail> = {}): EnrichmentDetail {
  return {
    enrichmentId: ENR_ID_1,
    status: "completed",
    errorCode: null,
    errorMessage: null,
    canRequestEnrichment: true,
    serverAiAvailable: true,
    userAiEnabled: true,
    extractionGeneration: 1,
    provider: "test-deterministic",
    model: "deterministic-fixture-v1",
    promptVersion: "v1",
    schemaVersion: "1.0",
    isSynthetic: true,
    suggestedTitle: "AI <script>alert(1)</script> Title",
    summary: "Plain text summary with <b>inert markup</b>.",
    purpose: "event",
    purposeDetail: "Scholarship opportunity",
    categorySuggestions: [
      {
        name: "Opportunities",
        matchedCategoryId: "55555555-5555-4555-8555-555555555555",
        matchedCategoryName: "Opportunities",
        reviewStatus: "pending",
      },
    ],
    tagSuggestions: [
      {
        name: "fellowship",
        matchedTagId: null,
        matchedTagName: null,
        reviewStatus: "pending",
      },
    ],
    nextActions: ["Verify closing date on the official page."],
    deadlineCandidates: [
      {
        label: "Application deadline",
        dateIso: "2027-01-31",
        rawText: "Closes January 31, 2027",
        precision: "exact_date",
        timeText: null,
        timezoneMentioned: null,
        evidence: "Closes January 31, 2027.",
        isExpired: false,
        reviewStatus: "pending",
        correctedDateIso: null,
        correctedNote: null,
        reviewedAt: null,
      },
    ],
    uncertaintyNotes: ["No exact closing time mentioned."],
    titleReviewStatus: "pending",
    descriptionReviewStatus: "pending",
    requestedAt: "2026-12-25T10:00:00.000Z",
    startedAt: "2026-12-25T10:00:01.000Z",
    completedAt: "2026-12-25T10:00:02.000Z",
    updatedAt: "2026-12-25T10:00:02.000Z",
    ...overrides,
  };
}

function makeAuth(gen = 1): AuthContextValue {
  return {
    status: "authenticated",
    account: mockUser,
    error: null,
    sessionGeneration: gen,
    isCurrentSession: (g) => g === gen,
    refreshSession: async () => true,
    setAuthenticatedAccount: () => {},
    clearAccount: () => {},
    signOut: async () => ({ status: "signed_out" }),
  };
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Stage 10 — EnrichmentPanel & AiPreferencesCard", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders AI suggestions safely as plain text with synthetic badge, local matches, and explicit consent toggle", async () => {
    const reviewBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/ai/preferences") && init?.method === "PATCH") {
        return jsonResp({
          aiEnrichmentEnabled: false,
          serverAiAvailable: true,
          updatedAt: "2026-12-25T10:00:00.000Z",
          cancelledJobs: 1,
        });
      }
      if (url.endsWith("/api/ai/preferences")) {
        return jsonResp({
          aiEnrichmentEnabled: true,
          serverAiAvailable: true,
          updatedAt: "2026-12-25T10:00:00.000Z",
        });
      }
      if (url.endsWith(`/api/resources/${RESOURCE_ID}/enrichment/suggestions`)) {
        reviewBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return jsonResp(
          makeEnrichment({
            deadlineCandidates: [
              {
                ...makeEnrichment().deadlineCandidates[0]!,
                reviewStatus: "accepted",
              },
            ],
          }),
        );
      }
      if (url.endsWith(`/api/resources/${RESOURCE_ID}/enrichment`)) {
        return jsonResp(makeEnrichment());
      }
      return jsonResp({ error: { code: "NOT_FOUND", message: "Not found" }, requestId: "r1" }, 404);
    });

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <AuthContext.Provider value={makeAuth(1)}>
          <ToastProvider>
            <RouterProvider>
              <AiPreferencesCard />
              <EnrichmentPanel
                resourceId={RESOURCE_ID}
                resourceVersion={1}
                extractionGeneration={1}
              />
            </RouterProvider>
          </ToastProvider>
        </AuthContext.Provider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Synthetic test output")).toBeTruthy();
    expect(screen.getByText("AI <script>alert(1)</script> Title")).toBeTruthy();
    expect(screen.getByText("Plain text summary with <b>inert markup</b>.")).toBeTruthy();
    expect(screen.getByText("Matches: Opportunities")).toBeTruthy();
    expect(document.querySelectorAll("script").length).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Confirm date" }));
    await waitFor(() => {
      expect(reviewBodies[0]).toMatchObject({
        action: "review_deadline",
        decision: "accepted",
        expectedEnrichmentId: ENR_ID_1,
      });
    });

    fireEvent.click(await screen.findByRole("button", { name: "Disable AI enrichment" }));
    expect(await screen.findByText(/1 queued request\(s\) cancelled/i)).toBeTruthy();
  });

  it("invalidates open suggestion confirmation dialog if enrichmentId, version, or session changes", async () => {
    const reviewCalls: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith(`/api/resources/${RESOURCE_ID}/enrichment/suggestions`)) {
        reviewCalls.push(url);
        return jsonResp(makeEnrichment());
      }
      if (url.endsWith(`/api/resources/${RESOURCE_ID}/enrichment`)) {
        return jsonResp(makeEnrichment());
      }
      return jsonResp({ error: { code: "NOT_FOUND", message: "Not found" }, requestId: "r2" }, 404);
    });

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 }, mutations: { retry: false } },
    });
    const renderPanel = (version: number, gen: number) => (
      <QueryClientProvider client={qc}>
        <AuthContext.Provider value={makeAuth(gen)}>
          <ToastProvider>
            <RouterProvider>
              <EnrichmentPanel
                resourceId={RESOURCE_ID}
                resourceVersion={version}
                extractionGeneration={1}
              />
            </RouterProvider>
          </ToastProvider>
        </AuthContext.Provider>
      </QueryClientProvider>
    );

    const view = render(renderPanel(1, 1));
    fireEvent.click(await screen.findByRole("button", { name: "Apply title" }));
    expect(await screen.findByText("Apply suggested title?")).toBeTruthy();

    // Version change closes dialog and blocks submission!
    view.rerender(renderPanel(2, 1));
    await waitFor(() => {
      expect(screen.queryByText("Apply suggested title?")).toBeNull();
    });
    expect(await screen.findByText(/changed while the confirmation dialog was open/i)).toBeTruthy();
    expect(reviewCalls).toHaveLength(0);

    // Enrichment replacement closes dialog and blocks submission!
    fireEvent.click(screen.getByRole("button", { name: "Apply title" }));
    expect(await screen.findByText("Apply suggested title?")).toBeTruthy();
    act(() => {
      qc.setQueryData(
        ["resource-enrichment", mockUser.user.id, RESOURCE_ID],
        makeEnrichment({ enrichmentId: ENR_ID_2 }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByText("Apply suggested title?")).toBeNull();
    });
    expect(reviewCalls).toHaveLength(0);
  });

  it("Stage 10-R FIX-S10R-06: binds deadline correction to original snapshot, requires date or explicit clearDate, and discloses automatic processing", async () => {
    const reviewBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/ai/preferences")) {
        return jsonResp({
          aiEnrichmentEnabled: false,
          serverAiAvailable: true,
          updatedAt: "2026-12-25T10:00:00.000Z",
        });
      }
      if (url.endsWith(`/api/resources/${RESOURCE_ID}/enrichment/suggestions`)) {
        reviewBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return jsonResp(
          makeEnrichment({
            deadlineCandidates: [
              {
                ...makeEnrichment().deadlineCandidates[0]!,
                reviewStatus: "corrected",
                correctedDateIso: null,
              },
            ],
          }),
        );
      }
      if (url.endsWith(`/api/resources/${RESOURCE_ID}/enrichment`)) {
        return jsonResp(makeEnrichment());
      }
      return jsonResp({ error: { code: "NOT_FOUND", message: "Not found" }, requestId: "r3" }, 404);
    });

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <AuthContext.Provider value={makeAuth(1)}>
          <ToastProvider>
            <RouterProvider>
              <AiPreferencesCard />
              <EnrichmentPanel
                resourceId={RESOURCE_ID}
                resourceVersion={1}
                extractionGeneration={1}
              />
            </RouterProvider>
          </ToastProvider>
        </AuthContext.Provider>
      </QueryClientProvider>,
    );

    // Consent copy clearly explains automatic processing & no historical backfill.
    expect(await screen.findByText(/automatically processes newly extracted links/i)).toBeTruthy();
    expect(screen.getByText(/does not automatically backfill/i)).toBeTruthy();

    // Open deadline correction on ENR_ID_1, then replace with ENR_ID_2 -> form invalidates!
    fireEvent.click(await screen.findByRole("button", { name: "Correct" }));
    expect(await screen.findByLabelText("Corrected date (YYYY-MM-DD)")).toBeTruthy();

    act(() => {
      qc.setQueryData(
        ["resource-enrichment", mockUser.user.id, RESOURCE_ID],
        makeEnrichment({ enrichmentId: ENR_ID_2 }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Save correction" })).toBeNull();
    });
    expect(await screen.findByText(/changed while you were correcting a deadline/i)).toBeTruthy();
    expect(reviewBodies).toHaveLength(0);

    // Reopen on ENR_ID_2, clear date without checkbox -> blocked client-side!
    fireEvent.click(screen.getByRole("button", { name: "Correct" }));
    fireEvent.change(screen.getByLabelText("Corrected date (YYYY-MM-DD)"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save correction" }));
    expect(await screen.findByText(/Enter a valid YYYY-MM-DD date or check/i)).toBeTruthy();
    expect(reviewBodies).toHaveLength(0);

    // Explicitly check "No confirmed date" -> submits clearDate: true bound to ENR_ID_2!
    fireEvent.click(screen.getByLabelText(/No confirmed date/i));
    fireEvent.click(screen.getByRole("button", { name: "Save correction" }));
    await waitFor(() => {
      expect(reviewBodies).toHaveLength(1);
      expect(reviewBodies[0]).toMatchObject({
        action: "review_deadline",
        decision: "corrected",
        correctedDateIso: null,
        clearDate: true,
        expectedEnrichmentId: ENR_ID_2,
      });
    });
  });
});
