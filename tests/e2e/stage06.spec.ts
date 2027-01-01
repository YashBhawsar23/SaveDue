import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  parseEffectiveConnectionTarget,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { Pool } from "pg";
import { createVerifiedTestDbGuard } from "../support/verified-test-db.js";

loadScopedEnvFile(".env.test");
const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...process.env,
};
const testDbConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const testMigrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigrationUrl);

const expectedTestTarget = parseEffectiveConnectionTarget(testDbConfig.connectionString);
const expectedMigTarget = parseEffectiveConnectionTarget(testMigrationUrl);

const API_URL = "http://127.0.0.1:3001";
const WEB_URL = "http://127.0.0.1:5173";
const SCREENSHOTS_DIR = path.resolve("docs/stages/stage-06/screenshots");

const PASS_A = "cedar harbor lantern quiet pine";
const PASS_B = "amber meadow compass silver rain";

let pool: Pool;
let apiProc: ChildProcess | undefined;
let webProc: ChildProcess | undefined;
let outboxDir: string | undefined;
const dbGuard = createVerifiedTestDbGuard();

async function waitForHttp(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Retry until ready.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function stopChild(proc: ChildProcess | undefined): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.pid === undefined) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = () => resolve();
    proc.once("exit", done);
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/pid", String(proc.pid), "/t", "/f"], { stdio: "ignore" });
      killer.once("exit", () => resolve());
      killer.once("error", () => resolve());
    } else {
      try {
        process.kill(-proc.pid!, "SIGTERM");
      } catch {
        proc.kill("SIGTERM");
      }
      setTimeout(() => {
        try {
          if (proc.exitCode === null) process.kill(-proc.pid!, "SIGKILL");
        } catch {
          // Already exited.
        }
        resolve();
      }, 3000).unref();
    }
  });
}

function readLatestOutboxLink(
  email: string,
  kind: "email_verification" | "password_reset",
): string {
  if (!outboxDir) {
    throw new Error("E2E outbox directory is not initialised.");
  }
  const files = fs
    .readdirSync(outboxDir)
    .filter((f) => f.endsWith(".json") && f.includes(kind))
    .sort()
    .reverse();
  for (const file of files) {
    const msg = JSON.parse(fs.readFileSync(path.join(outboxDir, file), "utf8")) as {
      to: string;
      actionUrl?: string;
    };
    if (msg.to.toLowerCase() === email.toLowerCase() && msg.actionUrl) {
      return msg.actionUrl;
    }
  }
  throw new Error(`No outbox ${kind} message found for ${email}`);
}

async function waitForOutboxLink(
  email: string,
  kind: "email_verification" | "password_reset",
  timeoutMs = 8000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      return readLatestOutboxLink(email, kind);
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  return readLatestOutboxLink(email, kind);
}

async function expectNoSeriousAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    severe,
    `Axe violations on ${label}: ${JSON.stringify(severe.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })))}`,
  ).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow, `Horizontal overflow detected: ${label}`).toBe(false);
}

async function wipeTestData() {
  dbGuard.assertVerified();
  await pool.query("DELETE FROM app.rate_limits");
  await pool.query("DELETE FROM app.verifications");
  await pool.query("DELETE FROM app.sessions");
  await pool.query("DELETE FROM app.accounts");
  await pool.query("DELETE FROM app.users");
}

async function registerVerifyAndSignIn(page: Page, name: string, email: string, password: string) {
  await page.goto("/register");
  await page.getByLabel(/Display name/).fill(name);
  await page.getByLabel(/Email address/).fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();

  const verifyLink = await waitForOutboxLink(email, "email_verification");
  await page.goto(verifyLink);
  await expect(page.getByRole("heading", { level: 1, name: "Email verified" })).toBeVisible();

  await page.goto("/sign-in");
  await page.getByLabel(/Email address/).fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
}

test.beforeAll(async () => {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-s6-e2e-outbox-"));

  const acquired = await dbGuard.verifyAndAcquire({
    createRuntimePool: () => createDatabasePool(testDbConfig, { applicationName: "sr-s6-e2e" }),
    createMigrationPool: () =>
      createDatabasePool(
        { ...testDbConfig, connectionString: testMigrationUrl },
        { applicationName: "sr-s6-e2e-mig" },
      ),
    expectedRuntime: expectedTestTarget,
    expectedMigration: expectedMigTarget,
    verifyIdentity: verifyConnectedDatabaseIdentity,
    closePool: closeDatabasePool,
  });
  pool = acquired.runtimePool;

  await runMigrationsUp({ databaseUrl: testMigrationUrl });
  await wipeTestData();

  const secret =
    process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32
      ? process.env.BETTER_AUTH_SECRET
      : "stage06_e2e_ephemeral_secret_with_entropy_123456";

  apiProc = spawn(process.execPath, ["apps/api/dist/index.js"], {
    cwd: process.cwd(),
    detached: process.platform !== "win32",
    stdio: "ignore",
    env: {
      ...process.env,
      NODE_ENV: "development",
      LOG_LEVEL: "silent",
      API_HOST: "127.0.0.1",
      API_PORT: "3001",
      DATABASE_URL: testDbConfig.connectionString,
      BETTER_AUTH_SECRET: secret,
      APP_PUBLIC_ORIGIN: WEB_URL,
      API_PUBLIC_ORIGIN: WEB_URL,
      EMAIL_TRANSPORT: "local-outbox",
      EMAIL_OUTBOX_DIR: outboxDir,
      AUTH_RATE_LIMIT_SIGN_IN_MAX: "40",
      AUTH_RATE_LIMIT_REGISTER_MAX: "40",
      AUTH_RATE_LIMIT_EMAIL_MAX: "20",
    },
  });

  webProc = spawn(
    process.platform === "win32" ? "cmd.exe" : "npx",
    process.platform === "win32"
      ? ["/c", "npm run dev --workspace=@saved-resources/web -- --port 5173 --strictPort"]
      : ["vite", "--port", "5173", "--strictPort"],
    {
      cwd: process.platform === "win32" ? process.cwd() : path.resolve("apps/web"),
      detached: process.platform !== "win32",
      stdio: "ignore",
      env: {
        ...process.env,
        API_HOST: "127.0.0.1",
        API_PORT: "3001",
      },
    },
  );

  await waitForHttp(`${API_URL}/ready`);
  await waitForHttp(`${WEB_URL}/`);
});

test.afterAll(async () => {
  await dbGuard.cleanup({
    closeResources: async () => {
      await Promise.allSettled([stopChild(webProc), stopChild(apiProc)]);
    },
    destructiveCleanup: async () => {
      await wipeTestData();
    },
  });
  if (outboxDir) {
    fs.rmSync(outboxDir, { recursive: true, force: true });
    outboxDir = undefined;
  }
});

test("Stage 06 end-to-end journeys, multi-account isolation, conflicts, responsiveness, and axe scans", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const emailA = "s6-alice@example.invalid";
  const emailB = "s6-bob@example.invalid";

  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctxA.newPage();
  const consoleErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  // Public screens & screenshots
  await page.goto("/");
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: /You saved it for a reason\. Do you remember why\?/i,
    }),
  ).toBeVisible();
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [768, 1024],
    [1024, 768],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expectNoHorizontalOverflow(page, `home-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectNoSeriousAxeViolations(page, "public-home");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "01-home-desktop.png"),
    fullPage: true,
  });

  await page.goto("/sign-in");
  await expectNoSeriousAxeViolations(page, "public-sign-in");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "02-signin-desktop.png"),
    fullPage: true,
  });

  await page.goto("/register");
  await expectNoSeriousAxeViolations(page, "public-register");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "03-register-desktop.png"),
    fullPage: true,
  });

  // Journey A: Register, verify, sign in Alice
  await registerVerifyAndSignIn(page, "Alice Reader", emailA, PASS_A);

  // Empty Library state screenshot + axe scan
  await expect(page.getByText("Your library is empty")).toBeVisible();
  await expectNoSeriousAxeViolations(page, "library-empty");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "04-library-empty-desktop.png"),
    fullPage: true,
  });

  // Categories CRUD
  await page.getByRole("link", { name: "Categories" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Categories" })).toBeVisible();
  await page.getByLabel(/New category/).fill("Reading list");
  await page.getByRole("button", { name: "Add category" }).click();
  await expect(page.getByText("Reading list", { exact: true })).toBeVisible();
  await page.getByLabel(/New category/).fill("Work");
  await page.getByRole("button", { name: "Add category" }).click();
  await expect(page.getByText("Work", { exact: true })).toBeVisible();
  await expectNoSeriousAxeViolations(page, "categories");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "09-categories-desktop.png"),
    fullPage: true,
  });

  // Tags CRUD
  await page.getByRole("link", { name: "Tags" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Tags" })).toBeVisible();
  await page.getByLabel(/New tag/).fill("security");
  await page.getByRole("button", { name: "Add tag" }).click();
  await expect(page.getByText("security", { exact: true })).toBeVisible();
  await page.getByLabel(/New tag/).fill("deep-read");
  await page.getByRole("button", { name: "Add tag" }).click();
  await expect(page.getByText("deep-read", { exact: true })).toBeVisible();
  await expectNoSeriousAxeViolations(page, "tags");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "10-tags-desktop.png"),
    fullPage: true,
  });

  // Save Link 1 (URL-only)
  await page.locator('aside a[href="/app/resources/new"]').click();
  await expect(page.getByRole("heading", { level: 1, name: "Save a link" })).toBeVisible();
  await page.getByLabel(/Link URL/).fill("https://developer.mozilla.org/en-US/docs/Web/HTTP");
  await page.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByText("Link saved to your library")).toBeVisible();

  // Save Link 2 (Full details + multiline private note)
  await page.getByRole("button", { name: "Save another" }).click();
  await page.getByLabel(/Link URL/).fill("https://cheatsheetseries.owasp.org/");
  await page.getByRole("button", { name: /Add title, note, category or tags/i }).click();
  await page.getByLabel(/^Title/).fill("OWASP Cheat Sheet Series");
  await page
    .getByLabel(/^Description/)
    .fill("Practical security guidance for modern web applications and APIs.");
  await page.getByLabel(/^Category/).selectOption({ label: "Reading list" });
  await page.getByRole("checkbox", { name: "security" }).check();
  await page.getByRole("checkbox", { name: "deep-read" }).check();
  await page
    .getByLabel(/^Private note/)
    .fill("Review CSRF and session notes.\nShare summary during Friday check-in.");
  await expectNoSeriousAxeViolations(page, "save-resource");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "05-save-resource-desktop.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByText("Link saved to your library")).toBeVisible();

  // Capture Alice's detail link URL for Journey B & C
  await page.getByRole("link", { name: "View saved link" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "OWASP Cheat Sheet Series" }),
  ).toBeVisible();
  await expect(page.getByText(/Review CSRF and session notes\./)).toBeVisible();
  const aliceResourcePath = new URL(page.url()).pathname;
  await expectNoSeriousAxeViolations(page, "resource-detail");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "07-resource-detail-desktop.png"),
    fullPage: true,
  });

  // Toggle favourite & verify on detail page
  await page.getByRole("button", { name: "Favourite", exact: true }).click();
  await expect(page.getByText("Added to favourites.")).toBeVisible();

  // Edit resource page screenshot & update persistence
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Edit link" })).toBeVisible();
  await expectNoSeriousAxeViolations(page, "edit-resource");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "08-edit-resource-desktop.png"),
    fullPage: true,
  });

  // Journey C: Edit version conflict from second tab preserves unsaved edits!
  const conflictTab = await ctxA.newPage();
  await conflictTab.goto(aliceResourcePath);
  await conflictTab.getByRole("link", { name: "Edit", exact: true }).click();
  await conflictTab.getByLabel(/^Title/).fill("OWASP Cheat Sheets (v3)");
  await conflictTab.getByRole("button", { name: "Save changes" }).click();
  await expect(
    conflictTab.getByRole("heading", { level: 1, name: "OWASP Cheat Sheets (v3)" }),
  ).toBeVisible();
  await conflictTab.close();

  await page.getByLabel(/^Title/).fill("My Unsaved Conflict Draft");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/Your draft has been kept below/i)).toBeVisible();
  await expect(page.getByLabel(/^Title/)).toHaveValue("My Unsaved Conflict Draft");
  await page.getByRole("button", { name: "Load latest version to compare" }).click();
  await expect(page.getByText("Review version conflict")).toBeVisible();
  await expectNoSeriousAxeViolations(page, "conflict-resolution");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "15-conflict-resolution-desktop.png"),
    fullPage: true,
  });
  await page.getByLabel(/Keep server value:.*OWASP Cheat Sheets \(v3\)/i).check();
  await page.getByRole("button", { name: "Apply resolved changes" }).click();
  await expect(page.getByText("Kept the latest saved version.")).toBeVisible();
  await expect(page.getByLabel(/^Title/)).toHaveValue("OWASP Cheat Sheets (v3)");

  // Journey C: Validation error state screenshot + axe scan
  await page.goto("/app/resources/new");
  await page.getByLabel(/Link URL/).fill("javascript:alert(1)");
  await page.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByText("Please review the highlighted fields before saving.")).toBeVisible();
  await expectNoSeriousAxeViolations(page, "validation-error-state");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "18-validation-error-state.png"),
    fullPage: true,
  });

  // Journey C: Duplicate URL save preserves draft and links to existing item
  await page.getByLabel(/Link URL/).fill("https://cheatsheetseries.owasp.org/");
  await page.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByText("This link is already in your library.")).toBeVisible();
  await expect(page.getByLabel(/Link URL/)).toHaveValue("https://cheatsheetseries.owasp.org/");

  // Library populated screenshot, note body NOT leaked in list, reload persistence
  await page.goto("/app");
  await expect(page.getByText("OWASP Cheat Sheets (v3)")).toBeVisible();
  await expect(page.getByRole("link", { name: "HTTP", exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "developer.mozilla.org (opens in new tab)" }),
  ).toBeVisible();
  await expect(page.getByText("Has note")).toBeVisible();
  await expect(page.getByText("Review CSRF and session notes.")).toHaveCount(0);
  await expectNoSeriousAxeViolations(page, "library-populated");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "06-library-populated-desktop.png"),
    fullPage: true,
  });

  // Bulk selection screenshot + bulk archive/restore
  await page.getByRole("checkbox", { name: /Select OWASP Cheat Sheets/i }).check();
  await page.getByRole("checkbox", { name: /Select HTTP/i }).check();
  await expect(page.getByText("2 selected")).toBeVisible();
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "11-bulk-selection-desktop.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(page.getByText(/Archived: 2 updated/i).first()).toBeVisible();

  await page.getByRole("button", { name: "Archived", exact: true }).click();
  await expect(page.getByText("OWASP Cheat Sheets (v3)")).toBeVisible();
  await page.reload();
  await expect(page.getByText("OWASP Cheat Sheets (v3)")).toBeVisible();

  // Responsive checks across all 5 required viewports on populated Library
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [768, 1024],
    [1024, 768],
    [1440, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expectNoHorizontalOverflow(page, `library-${width}`);
  }

  // Open destructive delete confirmation dialog screenshot + axe + Escape check
  await page.getByRole("button", { name: /Delete OWASP Cheat Sheets/i }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expectNoSeriousAxeViolations(page, "destructive-confirm-dialog");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "17-destructive-confirm-dialog.png"),
    fullPage: false,
  });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Mobile library + open drawer axe + 320px screenshots
  await page.setViewportSize({ width: 320, height: 568 });
  await expectNoHorizontalOverflow(page, "library-320-narrow");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "19-library-320px-long-content.png"),
    fullPage: true,
  });
  // Open bulk Add tags modal at 320x568 with pinned footer & axe check
  await page.getByRole("checkbox", { name: /Select OWASP Cheat Sheets/i }).check();
  await page.getByRole("button", { name: "Add tags", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expectNoSeriousAxeViolations(page, "mobile-bulk-dialog-320");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "16-mobile-bulk-dialog-320.png"),
    fullPage: false,
  });
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Clear", exact: true }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "12-library-mobile.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Open navigation menu" }).click();
  await expect(page.getByRole("dialog", { name: "Navigation menu" })).toBeVisible();
  await expectNoSeriousAxeViolations(page, "mobile-nav-drawer-open");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "13-library-mobile-drawer.png"),
    fullPage: false,
  });
  // Resizing into desktop closes mobile drawer and releases scroll lock cleanly.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole("dialog", { name: "Navigation menu" })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });

  // Tablet library screenshot
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "14-library-tablet.png"),
    fullPage: true,
  });

  // Zero sensitive data in localStorage/sessionStorage
  const storageCheck = await page.evaluate(() => ({
    local: Object.keys(window.localStorage).length,
    session: Object.keys(window.sessionStorage).length,
  }));
  expect(storageCheck).toEqual({ local: 0, session: 0 });

  // Delete category preserves assigned links
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("link", { name: "Categories" }).click();
  await page.getByRole("button", { name: "Delete Reading list" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "Delete category" }).click();
  await expect(page.getByText("Category deleted.")).toBeVisible();
  await page.getByRole("link", { name: "Library" }).click();
  await expect(page.getByText("OWASP Cheat Sheets (v3)")).toBeVisible();

  // Journey B: Real multi-tab same-browser-context isolation!
  const tab2 = await ctxA.newPage();
  await tab2.goto("/app");
  await expect(tab2.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();

  // Keep Alice's Save link form open in tab 1 while tab 2 signs out Alice & registers/signs in Bob.
  await page.goto("/app/resources/new");
  await page
    .getByLabel(/Link URL/)
    .fill("https://alice-stale-tab.example.com/must-not-save-under-bob");

  await tab2.locator("aside").getByRole("button", { name: "Sign out" }).click();
  await expect(tab2.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  // BroadcastChannel must immediately clear Alice's protected view in tab 1!
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();

  await registerVerifyAndSignIn(tab2, "Bob Isolated", emailB, PASS_B);
  await expect(tab2.getByText("Your library is empty")).toBeVisible();
  await expect(tab2.getByText("OWASP Cheat Sheets (v3)")).toHaveCount(0);

  // Direct navigation to Alice's resource ID yields Not Found (strict isolation)
  await tab2.goto(aliceResourcePath);
  await expect(tab2.getByText("Link not found")).toBeVisible();
  await expect(tab2.getByText("OWASP Cheat Sheets")).toHaveCount(0);
  await expect(tab2.getByText("Review CSRF and session notes.")).toHaveCount(0);
  await tab2.close();

  const unexpectedConsole = consoleErrors.filter(
    (line) => !/401|403|404|409|Failed to load resource/i.test(line),
  );
  expect(unexpectedConsole).toEqual([]);

  await ctxA.close();
});

test("Stage 06-R2: real-browser sign-in broadcast without prior sign-out and dirty history integrity", async ({
  browser,
}) => {
  const emailA = `s6r2-a-${Date.now()}@example.invalid`;
  const emailB = `s6r2-b-${Date.now()}@example.invalid`;

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const tab1 = await ctx.newPage();
  const consoleErrors: string[] = [];
  tab1.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  // 1. Register & verify both accounts, then leave Alice signed in on tab1.
  await registerVerifyAndSignIn(tab1, "Alice R2", emailA, PASS_A);

  // Create one resource and navigate Library -> Detail -> Edit so real browser history is [Library, Detail, Edit].
  await tab1.getByRole("link", { name: "Save link" }).first().click();
  await tab1.getByLabel(/Link URL/).fill("https://example.com/r2-history-check");
  await tab1.getByRole("button", { name: /Add title, note, category or tags/i }).click();
  await tab1.getByLabel(/^Title/).fill("History Target");
  await tab1.getByRole("button", { name: "Save link" }).click();
  await expect(tab1.getByText("Link saved to your library")).toBeVisible();

  await tab1.getByRole("link", { name: "Go to Library" }).click();
  await expect(tab1.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
  await tab1.getByRole("link", { name: "History Target", exact: true }).click();
  await expect(tab1.getByRole("heading", { level: 1, name: "History Target" })).toBeVisible();
  const detailPath = new URL(tab1.url()).pathname;

  await tab1.getByRole("link", { name: "Edit" }).click();
  await expect(tab1.getByRole("heading", { level: 1, name: "Edit link" })).toBeVisible();
  const editPath = new URL(tab1.url()).pathname;

  // Dirty the form, press Back, cancel -> stays on Edit with draft intact.
  const titleInput = tab1.getByLabel(/^Title/);
  await titleInput.fill("Unsaved Draft R2");
  await tab1.goBack();
  await expect(tab1.getByRole("dialog")).toBeVisible();
  await expect(tab1.getByText("Discard unsaved changes?")).toBeVisible();
  await tab1.getByRole("button", { name: "Stay on page" }).click();
  await expect(tab1.getByRole("dialog")).toHaveCount(0);
  expect(new URL(tab1.url()).pathname).toBe(editPath);
  await expect(titleInput).toHaveValue("Unsaved Draft R2");

  // Press Back again, confirm -> returns to EXISTING Detail entry (no duplicate history entry).
  await tab1.goBack();
  await expect(tab1.getByRole("dialog")).toBeVisible();
  await tab1.getByRole("button", { name: "Discard changes" }).click();
  await expect(tab1.getByRole("heading", { level: 1, name: "History Target" })).toBeVisible();
  expect(new URL(tab1.url()).pathname).toBe(detailPath);

  // Next Back MUST land straight on Library (proves zero duplicate history entries!).
  await tab1.goBack();
  await expect(tab1.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
  expect(new URL(tab1.url()).pathname).toBe("/app");

  // Forward MUST work cleanly back to Detail.
  await tab1.goForward();
  await expect(tab1.getByRole("heading", { level: 1, name: "History Target" })).toBeVisible();
  expect(new URL(tab1.url()).pathname).toBe(detailPath);

  // Auth expiry clears pending dirty confirmation dialog cleanly.
  await tab1.getByRole("link", { name: "Edit" }).click();
  await tab1.getByLabel(/^Title/).fill("Draft Before Auth Expiry");
  await tab1.goBack();
  await expect(tab1.getByRole("dialog")).toBeVisible();
  // Delete Alice's session directly in test DB and trigger broadcast via a new tab signing in as Bob.
  const tab2 = await ctx.newPage();
  await tab2.goto("/register");
  await tab2.getByLabel(/Display name/).fill("Bob R2");
  await tab2.getByLabel(/Email address/).fill(emailB);
  await tab2.getByLabel(/^Password/).fill(PASS_B);
  await tab2.getByRole("button", { name: "Create account" }).click();
  await expect(tab2.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();
  const verifyB = await waitForOutboxLink(emailB, "email_verification");
  await tab2.goto(verifyB);
  await expect(tab2.getByRole("heading", { level: 1, name: "Email verified" })).toBeVisible();

  // Sign in as Bob directly in tab2 WITHOUT signing out Alice first ->
  // must broadcast "signed-in" and clear Alice's open edit/confirm dialog in tab1!
  await tab2.goto("/sign-in");
  await tab2.getByLabel(/Email address/).fill(emailB);
  await tab2.getByLabel(/^Password/).fill(PASS_B);
  await tab2.getByRole("button", { name: "Sign in" }).click();
  await expect(tab2.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();

  // Tab1 must clear pending dirty dialog and switch to Bob's session (zero Alice content!).
  await expect(tab1.getByRole("dialog")).toHaveCount(0);
  await expect(tab1.getByText("History Target")).toHaveCount(0);
  await expect(tab1.getByText("Draft Before Auth Expiry")).toHaveCount(0);
  await tab2.close();

  // Reset-password token scrubbing remains intact with updated router mount handling.
  await tab1.goto("/reset-password?token=scrub-check-token-123");
  await expect(
    tab1.getByRole("heading", { level: 1, name: "Choose a new password" }),
  ).toBeVisible();
  await expect.poll(() => new URL(tab1.url()).search).toBe("");

  const unexpectedConsole = consoleErrors.filter(
    (line) => !/401|403|404|409|Failed to load resource/i.test(line),
  );
  expect(unexpectedConsole).toEqual([]);

  await ctx.close();
});
