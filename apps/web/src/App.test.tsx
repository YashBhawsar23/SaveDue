import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { parseApiBaseUrl } from "./config.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("App foundation and SaveDue branding", () => {
  it("renders SaveDue branding, accessible heading, and semantic landmarks without stage chatter", () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
    render(<App />);

    expect(
      screen.getByRole("heading", {
        level: 1,
        name: /You saved it for a reason\. Do you remember why\?/i,
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();

    const skipLink = screen.getByRole("link", { name: "Skip to main content" });
    expect(skipLink).toHaveAttribute("href", "#main-content");
    expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");

    expect(screen.getAllByText(/^SaveDue\.?$/).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/Working title/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Stage 03/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Final product name remains undecided/i)).not.toBeInTheDocument();
  });

  it("renders registration form with accessible password toggle, 10-char policy hint, and autofill attributes", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
    window.history.replaceState(null, "", "/register");
    render(<App />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Create your account" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Display name/)).toHaveAttribute("autocomplete", "name");
    expect(screen.getByLabelText(/Email address/)).toHaveAttribute("autocomplete", "email");
    const pwInput = screen.getByLabelText(/^Password/);
    expect(pwInput).toHaveAttribute("autocomplete", "new-password");
    expect(pwInput).toHaveAttribute("minlength", "10");
    expect(pwInput).not.toHaveAttribute("maxlength");
    expect(
      screen.getByText("Use at least 10 characters. Longer passwords are recommended."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show password" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    // Client-side validation rejects 9-character password with accessible alert
    fireEvent.change(screen.getByLabelText(/Display name/), { target: { value: "Alice" } });
    fireEvent.change(screen.getByLabelText(/Email address/), {
      target: { value: "alice@example.invalid" },
    });
    fireEvent.change(pwInput, { target: { value: "short1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("Password must be at least 10 characters long.")).toBeVisible();
  });

  it("applies 10-character minimum hint on reset-password and keeps sign-in unrestricted", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
    window.history.replaceState(null, "", "/reset-password?token=test-reset-token");
    render(<App />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Choose a new password" }),
    ).toBeInTheDocument();
    const resetPw = screen.getByLabelText(/^New password/);
    expect(resetPw).toHaveAttribute("minlength", "10");
    expect(resetPw).not.toHaveAttribute("maxlength");
    expect(
      screen.getByText("Use at least 10 characters. Longer passwords are recommended."),
    ).toBeInTheDocument();

    cleanup();
    window.history.replaceState(null, "", "/sign-in");
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in" })).toBeInTheDocument();
    const signInPw = screen.getByLabelText(/^Password/);
    expect(signInPw).not.toHaveAttribute("minlength");
  });

  it("shows only the SaveDue logo in the header on auth pages and keeps instant-contrast nav on other Layout pages", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));

    for (const authPath of [
      "/sign-in",
      "/register",
      "/forgot-password",
      "/reset-password",
      "/verify-email-pending",
      "/verify-email",
      "/account-deleted",
    ]) {
      window.history.replaceState(null, "", authPath);
      render(<App />);
      await screen.findByRole("heading", { level: 1 });
      expect(screen.queryByRole("navigation", { name: "Primary" })).not.toBeInTheDocument();
      cleanup();
    }

    window.history.replaceState(null, "", "/extension");
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Primary" });
    const createAccount = nav.querySelector('a[href="/register"]')!;
    const signIn = nav.querySelector('a[href="/sign-in"]')!;

    expect(createAccount).toHaveClass("transition-none", "text-ink");
    expect(createAccount).not.toHaveClass("transition-colors");
    expect(signIn).toHaveClass("transition-none", "text-ink-secondary");
    expect(signIn).not.toHaveClass("transition-colors");
  });

  it("routes deferred /privacy, /terms, and /contact URLs to not-found and omits footer links", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
    render(<App />);
    expect(document.querySelector('a[href="/privacy"]')).toBeNull();
    expect(document.querySelector('a[href="/terms"]')).toBeNull();
    expect(document.querySelector('a[href="/contact"]')).toBeNull();
    cleanup();

    for (const removedPath of ["/privacy", "/terms", "/contact"]) {
      window.history.replaceState(null, "", removedPath);
      render(<App />);
      expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
      expect(document.querySelector('a[href="/privacy"]')).toBeNull();
      expect(document.querySelector('a[href="/terms"]')).toBeNull();
      expect(document.querySelector('a[href="/contact"]')).toBeNull();
      cleanup();
    }
  });

  it("displays public-launch email verification guidance without eligibility wording", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
    window.history.replaceState(null, "", "/verify-email-pending");
    render(<App />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Check your inbox" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Check your inbox for a verification link to activate your account before signing in.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Can't find the email? Check your spam or junk folder, or request a new verification link below.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/eligible/i)).not.toBeInTheDocument();
  });

  it("renders copyright year dynamically at runtime across 2026 and 2027", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const { iso, year } of [
        { iso: "2026-12-31T12:00:00.000Z", year: "2026" },
        { iso: "2027-01-01T12:00:00.000Z", year: "2027" },
      ]) {
        vi.setSystemTime(new Date(iso));

        window.history.replaceState(null, "", "/");
        render(<App />);
        expect(screen.getByText(`© ${year} SaveDue.`)).toBeInTheDocument();
        cleanup();

        window.history.replaceState(null, "", "/sign-in");
        render(<App />);
        await screen.findByRole("heading", { level: 1, name: "Sign in" });
        expect(screen.getByText(new RegExp(`© ${year} SaveDue\\.`))).toBeInTheDocument();
        cleanup();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("parseApiBaseUrl", () => {
  it("accepts empty string and strips trailing slashes from valid HTTP(S) URLs", () => {
    expect(parseApiBaseUrl(undefined)).toBe("");
    expect(parseApiBaseUrl("   ")).toBe("");
    expect(parseApiBaseUrl("http://127.0.0.1:3001/")).toBe("http://127.0.0.1:3001");
    expect(parseApiBaseUrl("https://api.example.com///")).toBe("https://api.example.com");
  });

  it("rejects malformed URLs and non-HTTP(S) schemes", () => {
    expect(() => parseApiBaseUrl("not-a-url")).toThrow(/VITE_API_BASE_URL/);
    expect(() => parseApiBaseUrl("javascript:alert(1)")).toThrow(/http: and https:/);
    expect(() => parseApiBaseUrl("file:///etc/passwd")).toThrow(/http: and https:/);
  });
});
