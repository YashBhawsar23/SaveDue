import { cleanup, render, screen } from "@testing-library/react";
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

    expect(screen.getAllByText("SaveDue").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/Working title/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Stage 03/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Final product name remains undecided/i)).not.toBeInTheDocument();
  });

  it("renders registration form with accessible password toggle and autofill attributes", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
    window.history.replaceState(null, "", "/register");
    render(<App />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Create your account" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Display name/)).toHaveAttribute("autocomplete", "name");
    expect(screen.getByLabelText(/Email address/)).toHaveAttribute("autocomplete", "email");
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute("autocomplete", "new-password");
    expect(screen.getByRole("button", { name: "Show password" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("disables colour transitions on primary navigation links to prevent low-contrast intermediate states", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 401 }));
    window.history.replaceState(null, "", "/register");
    render(<App />);

    const nav = await screen.findByRole("navigation", { name: "Primary" });
    const createAccount = nav.querySelector('a[href="/register"]')!;
    const signIn = nav.querySelector('a[href="/sign-in"]')!;

    expect(createAccount).toHaveClass("transition-none", "bg-accent", "text-accent-ink");
    expect(createAccount).not.toHaveClass("transition-colors");
    expect(signIn).toHaveClass("transition-none", "text-ink-secondary");
    expect(signIn).not.toHaveClass("transition-colors");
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
