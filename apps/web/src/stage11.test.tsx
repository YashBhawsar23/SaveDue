import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { ReminderFormFields } from "./components/reminders/ReminderFormFields.js";
import {
  rebindReminderDraftTimezone,
  validateReminderDraftForSubmit,
} from "./components/reminders/reminder-form-utils.js";
import { ResourceReminderCard } from "./components/resources/ResourceReminderCard.js";
import { ToastProvider } from "./components/ui/Toast.js";
import { remindersApi, type ReminderRecordDto } from "./lib/reminders-api.js";
import { parseLibrarySearchState, serializeLibrarySearchState } from "./lib/search-params.js";
import { RouterContext, type RouterContextValue } from "./router-hooks.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeReminder(overrides: Partial<ReminderRecordDto> = {}): ReminderRecordDto {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    resourceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    dueAt: "2030-01-15T03:30:00.000Z",
    scheduledTimezone: "Asia/Kolkata",
    status: "scheduled",
    isOverdue: false,
    version: 1,
    source: "manual",
    sourceEnrichmentId: null,
    sourceExtractionGeneration: null,
    sourceDeadlineIndex: null,
    sourceDeadlineDecision: null,
    sourceDeadlineDateIso: null,
    sourceDeadlineLabel: null,
    completedAt: null,
    cancelledAt: null,
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
    ...overrides,
  };
}

function makeAuthValue(accountTimezone: string, sessionGeneration: number): AuthContextValue {
  return {
    status: "authenticated",
    sessionGeneration,
    isCurrentSession: (g: number) => g === sessionGeneration,
    account: {
      user: {
        id: "user-1",
        name: "Alice",
        email: "alice@example.invalid",
        emailVerified: true,
        createdAt: "2026-12-25T00:00:00.000Z",
        updatedAt: "2026-12-25T00:00:00.000Z",
      },
      preferences: {
        timezone: accountTimezone,
        updatedAt: "2026-12-25T00:00:00.000Z",
      },
      session: {
        id: `sess-${sessionGeneration}`,
        createdAt: "2026-12-25T00:00:00.000Z",
        updatedAt: "2026-12-25T00:00:00.000Z",
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      },
    },
    error: null,
    signOutWarning: null,
    clearSignOutWarning: () => undefined,
    retryCooldownSeconds: 0,
    refresh: async () => null,
    clearAccount: () => undefined,
    setAccount: () => undefined,
    signOut: async () => ({ outcome: "confirmed" }),
    handleContextMismatch: () => undefined,
  };
}

const testRouterValue: RouterContextValue = {
  location: {
    pathname: "/app/resources/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    search: "",
    historyScope: null,
  },
  navigate: () => undefined,
  setActiveSearchScope: () => undefined,
};

function cardTree(
  queryClient: QueryClient,
  props: {
    resourceId: string;
    reminder: ReminderRecordDto;
    accountTimezone?: string;
    sessionGeneration?: number;
  },
) {
  const tz = props.accountTimezone ?? "Asia/Kolkata";
  const gen = props.sessionGeneration ?? 1;
  return (
    <QueryClientProvider client={queryClient}>
      <RouterContext.Provider value={testRouterValue}>
        <ToastProvider>
          <AuthContext.Provider value={makeAuthValue(tz, gen)}>
            <ResourceReminderCard
              resourceId={props.resourceId}
              resourceTitle="Test Article"
              isArchived={false}
              activeReminder={props.reminder}
              accountTimezone={tz}
            />
          </AuthContext.Provider>
        </ToastProvider>
      </RouterContext.Provider>
    </QueryClientProvider>
  );
}

describe("Stage 11 reminder UI and search params", () => {
  it("parses and serialises reminder-asc sorting cleanly", () => {
    const parsed = parseLibrarySearchState("?sort=reminder-asc");
    expect(parsed.sort).toBe("reminder-asc");
    expect(serializeLibrarySearchState(parsed)).toBe("?sort=reminder-asc");

    const def = parseLibrarySearchState("");
    expect(def.sort).toBe("newest");
    expect(serializeLibrarySearchState(def)).toBe("");
  });

  it("displays account timezone, UTC preview, and nonexistent DST error clearly", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ReminderFormFields
        idPrefix="t1"
        accountTimezone="Asia/Kolkata"
        draft={{
          localDate: "2027-06-15",
          localTime: "15:00",
          disambiguation: null,
          expectedOffsetMinutes: null,
          expectedTimezone: "Asia/Kolkata",
        }}
        onChange={onChange}
      />,
    );

    expect(screen.getByText("Asia/Kolkata")).toBeTruthy();
    expect(screen.getByText(/UTC\+05:30/)).toBeTruthy();
    expect(screen.getByText(/2027-06-15T09:30:00Z/)).toBeTruthy();

    rerender(
      <ReminderFormFields
        idPrefix="t1"
        accountTimezone="America/New_York"
        draft={{
          localDate: "2026-03-08",
          localTime: "02:30",
          disambiguation: null,
          expectedOffsetMinutes: null,
          expectedTimezone: "America/New_York",
        }}
        onChange={onChange}
      />,
    );

    expect(screen.getByText(/does not exist in America\/New_York/i)).toBeTruthy();
  });

  it("renders explicit earlier/later radio choice for ambiguous fall-back times", async () => {
    const onChange = vi.fn();
    render(
      <ReminderFormFields
        idPrefix="t2"
        accountTimezone="America/New_York"
        draft={{
          localDate: "2026-11-01",
          localTime: "01:30",
          disambiguation: null,
          expectedOffsetMinutes: null,
          expectedTimezone: "America/New_York",
        }}
        onChange={onChange}
      />,
    );

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(screen.getByText(/UTC-04:00/)).toBeTruthy();
    expect(screen.getByText(/UTC-05:00/)).toBeTruthy();

    fireEvent.click(radios[1]!);
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          disambiguation: "later",
          expectedOffsetMinutes: -300,
          expectedTimezone: "America/New_York",
        }),
      );
    });
  });

  it("clears disambiguation when date/time changes without overwriting draft timezone", () => {
    const onChange = vi.fn();
    render(
      <ReminderFormFields
        idPrefix="t3"
        accountTimezone="UTC"
        draft={{
          localDate: "2026-11-01",
          localTime: "01:30",
          disambiguation: "later",
          expectedOffsetMinutes: -300,
          expectedTimezone: "America/New_York",
        }}
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByLabelText("Time (24-hour)"), { target: { value: "02:30" } });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        localTime: "02:30",
        disambiguation: null,
        expectedOffsetMinutes: null,
        expectedTimezone: "America/New_York",
      }),
    );
  });

  it("FIX-S11R-01: rejects stale draft timezone instead of silently substituting live account timezone", () => {
    const draft = {
      localDate: "2030-01-15",
      localTime: "09:00",
      disambiguation: "later" as const,
      expectedOffsetMinutes: 330,
      expectedTimezone: "Asia/Kolkata",
    };

    const blocked = validateReminderDraftForSubmit(draft, "UTC");
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.reason).toBe("timezone_changed");
      expect(blocked.message).toMatch(/Asia\/Kolkata/);
      expect(blocked.message).toMatch(/UTC/);
    }

    const onChange = vi.fn();
    render(
      <ReminderFormFields idPrefix="t4" draft={draft} accountTimezone="UTC" onChange={onChange} />,
    );

    // Preview must remain anchored to the original draft timezone (IST 09:00 = 03:30Z).
    expect(screen.getByText(/Account timezone changed/i)).toBeTruthy();
    expect(screen.getByText(/2030-01-15T03:30:00Z/)).toBeTruthy();

    // Explicit rebind switches timezone AND clears prior DST occurrence/offset selections.
    fireEvent.click(screen.getByRole("button", { name: "Use UTC and review" }));
    expect(onChange).toHaveBeenCalledWith({
      localDate: "2030-01-15",
      localTime: "09:00",
      disambiguation: null,
      expectedOffsetMinutes: null,
      expectedTimezone: "UTC",
    });

    const rebound = rebindReminderDraftTimezone(draft, "UTC");
    const allowed = validateReminderDraftForSubmit(rebound, "UTC");
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.payload.expectedTimezone).toBe("UTC");
      expect(allowed.payload.disambiguation).toBeUndefined();
      expect(allowed.payload.expectedOffsetMinutes).toBeUndefined();
    }
  });

  it("FIX-S11R-03: invalidates stale cancel dialog on replacement, version bump, resource change, or session change and cancels unchanged reminder with captured snapshot", async () => {
    const cancelSpy = vi.spyOn(remindersApi, "cancel").mockResolvedValue({
      ok: true,
      status: 200,
      data: { reminder: null, accountTimezone: "Asia/Kolkata" },
    });

    const r1 = makeReminder();
    const rReplacement = makeReminder({
      id: "22222222-2222-4222-8222-222222222222",
      version: 1,
    });
    const rVersionBump = makeReminder({ version: 2 });
    const otherResourceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const rOtherResource = makeReminder({ resourceId: otherResourceId, version: 1 });

    // (a) Replacement reminder arrives while confirm dialog is open.
    const qcA = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewA = render(cardTree(qcA, { resourceId: r1.resourceId, reminder: r1 }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Cancel this reminder?" })).toBeTruthy();
    viewA.rerender(cardTree(qcA, { resourceId: r1.resourceId, reminder: rReplacement }));
    expect(screen.queryByRole("dialog", { name: "Cancel this reminder?" })).toBeNull();
    expect(screen.getByText(/changed while the confirmation dialog was open/i)).toBeTruthy();
    expect(cancelSpy).not.toHaveBeenCalled();
    cleanup();

    // (b) Same reminder version bumps 1 -> 2 while confirm dialog is open.
    const qcB = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewB = render(cardTree(qcB, { resourceId: r1.resourceId, reminder: r1 }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Cancel this reminder?" })).toBeTruthy();
    viewB.rerender(cardTree(qcB, { resourceId: r1.resourceId, reminder: rVersionBump }));
    expect(screen.queryByRole("dialog", { name: "Cancel this reminder?" })).toBeNull();
    expect(screen.getByText(/changed while the confirmation dialog was open/i)).toBeTruthy();
    expect(cancelSpy).not.toHaveBeenCalled();
    cleanup();

    // (c) Resource changes while confirm dialog is open.
    const qcC = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewC = render(cardTree(qcC, { resourceId: r1.resourceId, reminder: r1 }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Cancel this reminder?" })).toBeTruthy();
    viewC.rerender(cardTree(qcC, { resourceId: otherResourceId, reminder: rOtherResource }));
    expect(screen.queryByRole("dialog", { name: "Cancel this reminder?" })).toBeNull();
    expect(cancelSpy).not.toHaveBeenCalled();
    cleanup();

    // (d) Session generation changes while confirm dialog is open.
    const qcD = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewD = render(
      cardTree(qcD, { resourceId: r1.resourceId, reminder: r1, sessionGeneration: 1 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Cancel this reminder?" })).toBeTruthy();
    viewD.rerender(
      cardTree(qcD, { resourceId: r1.resourceId, reminder: r1, sessionGeneration: 2 }),
    );
    expect(screen.queryByRole("dialog", { name: "Cancel this reminder?" })).toBeNull();
    expect(cancelSpy).not.toHaveBeenCalled();
    cleanup();

    // (e) Normal cancellation of unchanged reminder sends exact captured ID + version.
    const qcE = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(cardTree(qcE, { resourceId: r1.resourceId, reminder: r1 }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel reminder" }));
    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledTimes(1);
      expect(cancelSpy).toHaveBeenCalledWith(r1.resourceId, {
        reminderId: r1.id,
        expectedVersion: 1,
      });
    });
  });
});
