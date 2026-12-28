import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Layout } from "./components/Layout.js";
import { ContactPage, PrivacyPage, TermsPage } from "./pages/LegalPages.js";
import { RouterProvider } from "./router.js";
import { AuthContext, type AuthContextValue } from "./auth-hooks.js";
import { DirtyGuardProvider } from "./lib/dirty-guard.js";

const guestAuth: AuthContextValue = {
  status: "unauthenticated",
  account: null,
  error: null,
  sessionGeneration: 0,
  isCurrentSession: () => true,
  signOutWarning: null,
  clearSignOutWarning: () => {},
  retryCooldownSeconds: 0,
  refresh: async () => null,
  clearAccount: () => {},
  setAccount: () => {},
  signOut: async () => ({ outcome: "confirmed" }),
  handleContextMismatch: () => {},
};

function wrap(ui: React.ReactNode) {
  return render(
    <DirtyGuardProvider>
      <RouterProvider>
        <AuthContext.Provider value={guestAuth}>
          <Layout>{ui}</Layout>
        </AuthContext.Provider>
      </RouterProvider>
    </DirtyGuardProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe("Stage 19 — Legal & Contact public policy pages", () => {
  it("renders Privacy Policy with accurate disclosures, no E2EE claim, and owner placeholders", () => {
    wrap(<PrivacyPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeInTheDocument();
    expect(screen.getByText(/not end-to-end encrypted/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Brevo/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/private notes are never included/i)).toBeInTheDocument();
    expect(screen.getByText(/Groq/i)).toBeInTheDocument();
    expect(screen.getAllByText(/\[OWNER_CONTACT_EMAIL\]/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole("link", { name: "Privacy" }).length).toBeGreaterThanOrEqual(1);
  });

  it("renders Terms of Use and Contact pages cleanly with operator placeholders", () => {
    const first = wrap(<TermsPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Terms of Use" })).toBeInTheDocument();
    expect(screen.getByText(/no guaranteed uptime or SLA/i)).toBeInTheDocument();
    first.unmount();

    wrap(<ContactPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Contact" })).toBeInTheDocument();
    expect(screen.getByText(/\[OWNER_CONTACT_EMAIL\]/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Delete account/i })).toHaveAttribute(
      "href",
      "/settings/delete-account",
    );
  });
});
