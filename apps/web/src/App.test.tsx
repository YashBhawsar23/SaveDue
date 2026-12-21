import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App.js";
import { parseApiBaseUrl } from "./config.js";

describe("App foundation shell", () => {
  it("renders accessible heading, working title notice, and semantic landmarks", () => {
    render(<App />);

    expect(screen.getByRole("heading", { level: 1, name: "Saved Resources" })).toBeInTheDocument();
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();

    const skipLink = screen.getByRole("link", { name: "Skip to main content" });
    expect(skipLink).toHaveAttribute("href", "#main-content");
    expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");

    expect(screen.getByText(/Stage 01 engineering foundation/i)).toBeInTheDocument();
    expect(screen.getByText(/Final product name remains undecided/i)).toBeInTheDocument();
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
