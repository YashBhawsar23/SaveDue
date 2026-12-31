import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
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
const SCREENSHOTS_DIR = path.resolve("docs/stages/stage-03/screenshots");

const PASS_A = "maple river lantern quiet cloud";
const PASS_A_NEW = "amber cedar horizon silver stone";
const PASS_B = "copper orchard velvet compass rain";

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

async function expectNoSeriousAxeViolations(page: import("@playwright/test").Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(severe, `Axe violations on ${label}: ${JSON.stringify(severe.map((v) => v.id))}`).toEqual(
    [],
  );
}

async function expectNoHorizontalOverflow(page: import("@playwright/test").Page, width: number) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow, `Horizontal overflow detected at width ${width}px`).toBe(false);
}

test.beforeAll(async () => {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-e2e-outbox-"));

  const acquired = await dbGuard.verifyAndAcquire({
    createRuntimePool: () => createDatabasePool(testDbConfig, { applicationName: "sr-e2e-test" }),
    createMigrationPool: () =>
      createDatabasePool(
        { ...testDbConfig, connectionString: testMigrationUrl },
        { applicationName: "sr-e2e-mig" },
      ),
    expectedRuntime: expectedTestTarget,
    expectedMigration: expectedMigTarget,
    verifyIdentity: verifyConnectedDatabaseIdentity,
    closePool: closeDatabasePool,
  });
  pool = acquired.runtimePool;

  await runMigrationsUp({ databaseUrl: testMigrationUrl });

  dbGuard.assertVerified();
  await pool.query("DELETE FROM app.rate_limits");
  await pool.query("DELETE FROM app.verifications");
  await pool.query("DELETE FROM app.sessions");
  await pool.query("DELETE FROM app.accounts");
  await pool.query("DELETE FROM app.users");

  const secret =
    process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32
      ? process.env.BETTER_AUTH_SECRET
      : "e2e_ephemeral_secret_with_sufficient_entropy_123456";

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
      await pool.query("DELETE FROM app.rate_limits");
      await pool.query("DELETE FROM app.verifications");
      await pool.query("DELETE FROM app.sessions");
      await pool.query("DELETE FROM app.accounts");
      await pool.query("DELETE FROM app.users");
    },
  });
  if (outboxDir) {
    fs.rmSync(outboxDir, { recursive: true, force: true });
    outboxDir = undefined;
  }
});

test("Stage 03 full browser authentication lifecycle, isolation, responsiveness, and axe accessibility", async ({
  browser,
}) => {
  // This single end-to-end test runs the complete authentication lifecycle with real
  // OWASP scrypt hashing (N=32768, r=8, p=3) plus multiple responsive axe-core scans,
  // measured at 57.4s locally. Use a test-specific 90s timeout while preserving the
  // global 45s Playwright timeout, security settings, and all assertions.
  test.setTimeout(90_000);

  const emailA = "e2e-alice@example.invalid";
  const emailB = "e2e-bob@example.invalid";

  const ctxA1 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctxA1.newPage();

  const consoleErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  // 1. Public home + responsive checks (320, 390, 768, 1440) + axe scan.
  await page.goto("/");
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: /You saved it for a reason\. Do you remember why\?/i,
    }),
  ).toBeVisible();
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await expectNoHorizontalOverflow(page, width);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectNoSeriousAxeViolations(page, "home");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "01-home-desktop.png"),
    fullPage: true,
  });

  // 2. Register User A (capture mobile screenshot before typing password).
  // Verify primary navigation links have no color transition that creates low-contrast
  // intermediate frames during immediate client-side route changes.
  const expectNavLinksInstantContrast = async () => {
    const durations = await page.evaluate(() =>
      Array.from(document.querySelectorAll('nav[aria-label="Primary"] a')).map((el) => ({
        text: el.textContent?.trim() ?? "",
        transitionDuration: getComputedStyle(el).transitionDuration,
      })),
    );
    expect(durations.length).toBeGreaterThan(0);
    for (const entry of durations) {
      expect(entry.transitionDuration, `nav link "${entry.text}"`).toBe("0s");
    }
  };

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page
    .getByRole("dialog", { name: "Navigation menu" })
    .getByRole("link", { name: "Get started" })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: "Create your account" })).toBeVisible();
  await expect(page.locator('header nav[aria-label="Primary"]')).toHaveCount(0);
  await expectNoHorizontalOverflow(page, 390);
  await expectNoSeriousAxeViolations(page, "register");
  // Verify auth pages show a logo-only header and switch cleanly via in-card links.
  await page.locator('main a[href="/sign-in"]').click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expect(page.locator('header nav[aria-label="Primary"]')).toHaveCount(0);
  await expectNoSeriousAxeViolations(page, "sign-in-nav-switch");
  await page.locator('main a[href="/register"]').click();
  await expect(page.getByRole("heading", { level: 1, name: "Create your account" })).toBeVisible();
  await expect(page.locator('header nav[aria-label="Primary"]')).toHaveCount(0);
  await expectNoSeriousAxeViolations(page, "register-nav-switch");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "02-register-mobile.png"),
    fullPage: true,
  });

  // Confirm shared Layout nav links on non-auth public pages still have instant contrast.
  await page.goto("/extension");
  await expect(page.getByRole("heading", { level: 1, name: /Browser Extension/i })).toBeVisible();
  await expectNavLinksInstantContrast();
  await page.goto("/register");
  await expect(page.getByRole("heading", { level: 1, name: "Create your account" })).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByLabel("Display name").fill("Alice Reader");
  await page.getByLabel("Email address").fill(emailA);
  await page.getByLabel("Password", { exact: true }).fill(PASS_A);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();

  // 3. Verify email via link from disposable outbox.
  const verifyLinkA = await waitForOutboxLink(emailA, "email_verification");
  await page.goto(verifyLinkA);
  await expect(page.getByRole("heading", { level: 1, name: "Email verified" })).toBeVisible();

  // 4. Sign in User A (screenshot before entering password).
  await page.getByRole("link", { name: "Sign in" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expectNoSeriousAxeViolations(page, "sign-in");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "03-signin-desktop.png"),
    fullPage: true,
  });

  await page.getByLabel("Email address").fill(emailA);
  await page.getByLabel("Password", { exact: true }).fill(PASS_A);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  await page.getByRole("link", { name: "Account Settings", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Account Settings" })).toBeVisible();
  await expect(page).toHaveTitle(/Account Settings/);
  await expect(page.getByLabel("Display name")).toHaveValue("Alice Reader");
  await expect(page.getByRole("link", { name: "Profile", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Password", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Sessions", exact: true })).toHaveCount(0);
  await expectNavLinksInstantContrast();
  await expectNoSeriousAxeViolations(page, "account-home");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "04-account-home-desktop.png"),
    fullPage: true,
  });

  // Zero auth secrets in localStorage or sessionStorage!
  const storageCheck = await page.evaluate(() => ({
    local: Object.keys(window.localStorage).length,
    session: Object.keys(window.sessionStorage).length,
  }));
  expect(storageCheck).toEqual({ local: 0, session: 0 });

  // Refresh preserves session.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Account Settings" })).toBeVisible();
  await expect(page.getByLabel("Display name")).toHaveValue("Alice Reader");

  // Wait for any post-reload account requests (e.g. /api/ai/preferences) to settle
  // before aging the session row so they cannot consume the renewal ahead of reload().
  await page.waitForLoadState("networkidle");

  // 4b. Browser-context session renewal: age session past updateAge (24h) and verify
  // the browser receives & uses a renewed session cookie (and expires cleanly past 30d max).
  const beforeRenew = (
    await pool.query<{ id: string; expires_at: Date }>(
      `SELECT id, expires_at FROM app.sessions
       WHERE user_id = (SELECT id FROM app.users WHERE email = $1)
       ORDER BY created_at DESC LIMIT 1`,
      [emailA],
    )
  ).rows[0]!;
  await pool.query(
    `UPDATE app.sessions
     SET expires_at = now() + interval '3 days', updated_at = now() - interval '2 days'
     WHERE id = $1`,
    [beforeRenew.id],
  );
  const renewResponsePromise = page.waitForResponse(
    (resp) => resp.url().endsWith("/api/me") && resp.status() === 200,
  );
  await page.reload();
  const renewResponse = await renewResponsePromise;
  expect(renewResponse.status()).toBe(200);
  expect(await renewResponse.headerValue("set-cookie")).toContain("session_token");
  await expect(page.getByRole("heading", { level: 1, name: "Account Settings" })).toBeVisible();
  const afterRenew = (
    await pool.query<{ expires_at: Date }>("SELECT expires_at FROM app.sessions WHERE id = $1", [
      beforeRenew.id,
    ])
  ).rows[0]!;
  expect(afterRenew.expires_at.getTime()).toBeGreaterThan(Date.now() + 5 * 24 * 3600 * 1000);
  // Subsequent reload using renewed browser cookie remains authenticated.
  const cookiesAfterRenew = await ctxA1.cookies();
  expect(cookiesAfterRenew.some((c) => c.name.includes("session_token"))).toBe(true);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Account Settings" })).toBeVisible();

  // Expired/absolute-max session in an isolated browser context cannot receive a usable renewed cookie.
  const ctxExpired = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const pageExp = await ctxExpired.newPage();
  await pageExp.goto("/sign-in");
  await pageExp.getByLabel("Email address").fill(emailA);
  await pageExp.getByLabel("Password", { exact: true }).fill(PASS_A);
  await pageExp.getByRole("button", { name: "Sign in" }).click();
  await expect(pageExp.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  const expSession = (
    await pool.query<{ id: string }>(
      `SELECT id FROM app.sessions
       WHERE user_id = (SELECT id FROM app.users WHERE email = $1)
         AND id <> $2
       ORDER BY created_at DESC LIMIT 1`,
      [emailA, beforeRenew.id],
    )
  ).rows[0]!;
  await pool.query(
    `UPDATE app.sessions
     SET created_at = now() - interval '35 days', expires_at = now() + interval '2 days'
     WHERE id = $1`,
    [expSession.id],
  );
  await pageExp.reload();
  await expect(pageExp.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  expect(
    (await pool.query("SELECT 1 FROM app.sessions WHERE id = $1", [expSession.id])).rowCount,
  ).toBe(0);
  await ctxExpired.close();

  // 5. Legacy /settings/profile redirect + Profile & timezone update persists after reload.
  await page.goto("/settings/profile");
  await expect(page).toHaveURL(/\/settings#profile$/);
  await expect(page.getByRole("heading", { level: 1, name: "Account Settings" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Profile" })).toBeVisible();
  await page.getByLabel("Display name").fill("Alice Updated");
  await page.getByLabel("Timezone").selectOption("America/New_York");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/have been saved/i)).toBeVisible();
  await expectNoSeriousAxeViolations(page, "profile-settings");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "05-profile-settings-desktop.png"),
    fullPage: true,
  });

  await page.reload();
  await expect(page.getByLabel("Display name")).toHaveValue("Alice Updated");
  await expect(page.getByLabel("Timezone")).toHaveValue("America/New_York");

  // Responsive overflow check across all required breakpoints + mobile drawer single Account Settings entry.
  for (const width of [320, 360, 390, 480, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalOverflow(page, width);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /menu|navigation/i }).click();
  await expect(page.getByRole("link", { name: "Account Settings", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Profile", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Password", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Sessions", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 720 });

  // Legacy /settings/password redirects to /settings#password and opens the password form.
  await page.goto("/settings/password");
  await expect(page).toHaveURL(/\/settings#password$/);
  await expect(page.getByLabel("Current password", { exact: true })).toBeVisible();

  // 6. Multi-session management via legacy /settings/sessions redirect across 2 browser contexts.
  const ctxA2 = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const pageA2 = await ctxA2.newPage();
  await pageA2.goto("/sign-in");
  await pageA2.getByLabel("Email address").fill(emailA);
  await pageA2.getByLabel("Password", { exact: true }).fill(PASS_A);
  await pageA2.getByRole("button", { name: "Sign in" }).click();
  await expect(pageA2.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();

  await page.goto("/settings/sessions");
  await expect(page).toHaveURL(/\/settings#sessions$/);
  await expect(page.getByRole("heading", { level: 3, name: "Active sessions" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Revoke" })).toHaveCount(1);
  await expectNoSeriousAxeViolations(page, "sessions");
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "06-sessions-desktop.png"),
    fullPage: true,
  });

  await page.getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByText("Session revoked.")).toBeVisible();

  // Revoked second context loses access on refresh!
  await pageA2.reload();
  await expect(pageA2.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await ctxA2.close();

  // 7. Sign out & protected route redirects back to sign-in.
  await page.getByRole("link", { name: "Account Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await page.goto("/app");
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();

  // 8. Forgot password + reset password (URL token scrubbed via history.replaceState!).
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await page.getByLabel("Email address").fill(emailA);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByText(/check your email for the reset link/i)).toBeVisible();

  const resetLinkA = await waitForOutboxLink(emailA, "password_reset");
  await page.goto(resetLinkA);
  await expect(
    page.getByRole("heading", { level: 1, name: "Choose a new password" }),
  ).toBeVisible();
  await expect(page).toHaveURL(`${WEB_URL}/reset-password`);
  await page.getByLabel("New password", { exact: true }).fill(PASS_A_NEW);
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expect(page.getByText(/password has been updated/i)).toBeVisible();

  // Old password rejected, new password succeeds.
  await page.getByLabel("Email address").fill(emailA);
  await page.getByLabel("Password", { exact: true }).fill(PASS_A);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Invalid email address or password.")).toBeVisible();

  await page.getByLabel("Password", { exact: true }).fill(PASS_A_NEW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  await page.getByRole("link", { name: "Account Settings", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Account Settings" })).toBeVisible();
  await expect(page.getByLabel("Display name")).toHaveValue("Alice Updated");

  // 9. Register & verify User B in separate context to confirm isolation during A's deletion.
  const ctxB = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const pageB = await ctxB.newPage();
  await pageB.goto("/register");
  await pageB.getByLabel("Display name").fill("Bob Isolated");
  await pageB.getByLabel("Email address").fill(emailB);
  await pageB.getByLabel("Password", { exact: true }).fill(PASS_B);
  await pageB.getByRole("button", { name: "Create account" }).click();
  await expect(pageB.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();
  await pageB.goto(await waitForOutboxLink(emailB, "email_verification"));
  await pageB.goto("/sign-in");
  await pageB.getByLabel("Email address").fill(emailB);
  await pageB.getByLabel("Password", { exact: true }).fill(PASS_B);
  await pageB.getByRole("button", { name: "Sign in" }).click();
  await expect(pageB.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  await pageB.getByRole("link", { name: "Account Settings", exact: true }).click();
  await expect(pageB.getByRole("heading", { level: 1, name: "Account Settings" })).toBeVisible();
  await expect(pageB.getByLabel("Display name")).toHaveValue("Bob Isolated");

  // 10. Delete User A permanently (capture tablet screenshot before filling password).
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByRole("link", { name: "Delete account" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Delete account permanently" }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page, 768);
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, "07-delete-account-tablet.png"),
    fullPage: true,
  });

  await page.getByLabel("Current password", { exact: true }).fill(PASS_A_NEW);
  await page.getByLabel(/Type DELETE to confirm/i).fill("DELETE");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Permanently delete account" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Account deleted" })).toBeVisible();

  // User B remains completely unaffected!
  await pageB.reload();
  await expect(pageB.getByRole("heading", { level: 1, name: "Account Settings" })).toBeVisible();
  await expect(pageB.getByLabel("Display name")).toHaveValue("Bob Isolated");

  // Expect no unexpected serious console errors beyond intentional 401/403 probe checks.
  const unexpectedConsole = consoleErrors.filter(
    (line) => !/401|403|Failed to load resource/i.test(line),
  );
  expect(unexpectedConsole).toEqual([]);

  await ctxB.close();
  await ctxA1.close();
});
