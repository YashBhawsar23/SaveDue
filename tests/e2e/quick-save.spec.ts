import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import type { Pool } from "pg";
import { createVerifiedTestDbGuard } from "../../tests/support/verified-test-db.js";

loadScopedEnvFile(".env.test");
const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...readScopedEnvFile(".env.worker"),
  ...process.env,
};
const testDbConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const testMigrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigrationUrl);

const APP_URL = "http://127.0.0.1:5173";
const API_URL = "http://127.0.0.1:3001";
const TEST_PASS = "QuickSave_E2E_Pass_#99";
const SCREENSHOTS_DIR = path.resolve("docs/stages/stage-quick-save/screenshots");

const dbGuard = createVerifiedTestDbGuard();
let dbPool: Pool;
let apiProc: ChildProcess | undefined;
let webProc: ChildProcess | undefined;
let outboxDir: string | undefined;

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
  if (!proc || proc.exitCode !== null || proc.pid === undefined) return Promise.resolve();
  return new Promise((resolve) => {
    proc.once("exit", () => resolve());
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

async function expectNoSeriousAxeViolations(page: Page, context: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(serious, `axe violations (${context}): ${JSON.stringify(serious)}`).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow, `horizontal overflow at ${label}`).toBe(false);
}

async function registerVerifyAndSignIn(
  page: Page,
  request: APIRequestContext,
  name: string,
  email: string,
) {
  const reg = await request.post(`${API_URL}/api/auth/sign-up/email`, {
    headers: { origin: APP_URL },
    data: { name, email, password: TEST_PASS },
  });
  expect(reg.status()).toBe(200);
  const deadline = Date.now() + 8_000;
  let verifyUrl = "";
  while (Date.now() < deadline && !verifyUrl) {
    const files = fs.readdirSync(outboxDir!).filter((f) => f.endsWith(".json"));
    for (const file of files) {
      const content = JSON.parse(fs.readFileSync(path.join(outboxDir!, file), "utf8")) as {
        to?: string;
        kind?: string;
        actionUrl?: string;
      };
      if (content.to === email && content.kind === "email_verification" && content.actionUrl) {
        verifyUrl = content.actionUrl;
        break;
      }
    }
    if (!verifyUrl) await new Promise((r) => setTimeout(r, 150));
  }
  expect(verifyUrl).toBeTruthy();
  const parsed = new URL(verifyUrl);
  const vRes = await request.get(`${API_URL}${parsed.pathname}${parsed.search}`, {
    maxRedirects: 0,
  });
  expect([200, 302]).toContain(vRes.status());

  await page.goto(`${APP_URL}/sign-in`);
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await page.getByLabel(/Email address/).fill(email);
  await page.getByLabel(/^Password/).fill(TEST_PASS);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/app\/dashboard$/);
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
}

test.describe("Floating Quick Save panel — lifecycle, flows, responsive, axe & screenshots", () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "savedue-e2e-qs-"));
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "saved-resources-e2e-qs" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "saved-resources-e2e-qs-mig" },
        ),
      expectedRuntime: parseEffectiveConnectionTarget(testDbConfig.connectionString),
      expectedMigration: parseEffectiveConnectionTarget(testMigrationUrl),
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    dbPool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    await dbPool.query("DELETE FROM app.users WHERE email LIKE 'qs-e2e-%@example.invalid'");

    const secret =
      process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32
        ? process.env.BETTER_AUTH_SECRET
        : "playwright_quicksave_secret_value_0123456789abcdef";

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
        APP_PUBLIC_ORIGIN: APP_URL,
        API_PUBLIC_ORIGIN: APP_URL,
        EMAIL_TRANSPORT: "local-outbox",
        EMAIL_OUTBOX_DIR: outboxDir,
        AUTH_RATE_LIMIT_SIGN_IN_MAX: "40",
        AUTH_RATE_LIMIT_REGISTER_MAX: "40",
        AUTH_RATE_LIMIT_EMAIL_MAX: "20",
        RESOURCE_RATE_LIMIT_WRITE_MAX: "500",
        RESOURCE_RATE_LIMIT_READ_MAX: "500",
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
        env: { ...process.env, API_HOST: "127.0.0.1", API_PORT: "3001" },
      },
    );

    await waitForHttp(`${API_URL}/ready`);
    await waitForHttp(`${APP_URL}/`);
  });

  test.afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {
        await Promise.allSettled([stopChild(webProc), stopChild(apiProc)]);
        if (outboxDir) fs.rmSync(outboxDir, { recursive: true, force: true });
      },
      destructiveCleanup: async () => {
        dbGuard.assertVerified();
        await dbPool.query("DELETE FROM app.users WHERE email LIKE 'qs-e2e-%@example.invalid'");
      },
    });
  });

  test("covers document-load auto-open, SPA nav, full save flows, duplicate handling, privacy, responsive widths, axe & screenshots", async ({
    page,
    request,
  }) => {
    // 1. Signed-out visitor on `/` never sees Quick Save.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${APP_URL}/`);
    await expect(
      page.getByRole("heading", { level: 1, name: /You saved it for a reason/i }),
    ).toBeVisible();
    await expect(page.getByTestId("floating-quick-save-expanded")).toHaveCount(0);
    await expect(page.getByTestId("floating-quick-save-collapsed")).toHaveCount(0);

    // 2. Register, verify, and fresh sign-in -> collapsed launcher ONLY (never interrupts sign-in).
    const email = `qs-e2e-${Date.now()}@example.invalid`;
    await registerVerifyAndSignIn(page, request, "Quick Save User", email);
    await expect(page.getByTestId("floating-quick-save-collapsed")).toBeVisible();
    await expect(page.getByTestId("floating-quick-save-expanded")).toHaveCount(0);

    // 3. Authenticated revisit/full load of root `/` opens automatically without focus stealing.
    await page.goto(`${APP_URL}/`);
    const expandedHome = page.getByTestId("floating-quick-save-expanded");
    await expect(expandedHome).toBeVisible();
    const urlInput = expandedHome.getByLabel(/Link URL/i);
    await expect(urlInput).not.toBeFocused();
    await expectNoHorizontalOverflow(page, "home-desktop-1440");
    await expectNoSeriousAxeViolations(page, "home-desktop-expanded");
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "01-desktop-homepage-expanded.png") });

    // Confirm zero browser storage persistence.
    const storageCounts = await page.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
    }));
    expect(storageCounts).toEqual({ local: 0, session: 0 });

    // 4. Genuine refresh on `/app` opens automatically; internal nav collapses without reopening.
    await page.goto(`${APP_URL}/app`);
    await expect(page.getByTestId("floating-quick-save-expanded")).toBeVisible();
    await page.getByRole("link", { name: "Categories" }).click();
    await expect(page).toHaveURL(/\/app\/categories$/);
    await expect(page.getByTestId("floating-quick-save-collapsed")).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.getByTestId("floating-quick-save-collapsed")).toBeVisible();

    // Reopen manually, expand note & reminder, verify axe + screenshot.
    await page.getByRole("button", { name: "Open quick save" }).click();
    const panel = page.getByTestId("floating-quick-save-expanded");
    await panel
      .getByLabel(/Link URL/i)
      .fill("https://example.com/qs-long-article-with-context-path/deep/nested/section");
    await panel.getByRole("button", { name: "Add a private note" }).click();
    await panel
      .getByLabel("Private note")
      .fill("Remember to benchmark the query plan and compare indexes.");
    await panel.getByRole("button", { name: "Set a reminder" }).click();
    await panel.getByRole("button", { name: "Tomorrow 09:00" }).click();
    await expectNoSeriousAxeViolations(page, "library-desktop-note-reminder");
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "02-desktop-library-note-reminder.png"),
    });

    // Save URL + note + reminder -> toast appears cleanly above collapsed launcher!
    await panel.getByRole("button", { name: "Save link" }).click();
    await expect(page.getByText("Link saved.")).toBeVisible();
    await expect(page.getByTestId("floating-quick-save-collapsed")).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "03-desktop-collapsed-toast.png") });

    // Confirm duplicate handling preserves note draft and offers Open existing saved link.
    await page.getByRole("button", { name: "Open quick save" }).click();
    const dupPanel = page.getByTestId("floating-quick-save-expanded");
    await dupPanel
      .getByLabel(/Link URL/i)
      .fill("https://example.com/qs-long-article-with-context-path/deep/nested/section");
    await dupPanel.getByRole("button", { name: "Add a private note" }).click();
    await dupPanel.getByLabel("Private note").fill("Keep this note on duplicate");
    await dupPanel.getByRole("button", { name: "Save link" }).click();
    await expect(dupPanel.getByText("You already saved this link.")).toBeVisible();
    await expect(dupPanel.getByRole("link", { name: "Open existing saved link" })).toBeVisible();
    await expect(dupPanel.getByLabel("Private note")).toHaveValue("Keep this note on duplicate");
    await expectNoSeriousAxeViolations(page, "library-desktop-duplicate");
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "04-desktop-duplicate-feedback.png"),
    });

    // Invalid URL inline error + Enter submission check.
    await dupPanel.getByLabel(/Link URL/i).fill("not-a-valid-url");
    await dupPanel.getByLabel(/Link URL/i).press("Enter");
    await expect(dupPanel.getByRole("alert").first()).toBeVisible();
    await dupPanel.getByRole("button", { name: "Discard draft" }).click();

    // Responsive sweep across 320, 390, 768, 1024, 1440 + short viewport height.
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [768, 900],
      [390, 844],
      [320, 568],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      await expectNoHorizontalOverflow(page, `expanded-${w}x${h}`);
      if (w === 390) {
        await expectNoSeriousAxeViolations(page, "mobile-390-expanded");
        await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "05-mobile-390-expanded.png") });
      }
      if (w === 320) {
        await expectNoSeriousAxeViolations(page, "mobile-320-expanded");
        await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "06-mobile-320-expanded.png") });
      }
    }

    // Suppressed dedicated creation form route hides Quick Save.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("link", { name: "Full form" }).click();
    await expect(page).toHaveURL(/\/app\/resources\/new$/);
    await expect(page.getByTestId("floating-quick-save-expanded")).toHaveCount(0);
    await expect(page.getByTestId("floating-quick-save-collapsed")).toHaveCount(0);

    // Sign out removes Quick Save completely.
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByTestId("floating-quick-save-expanded")).toHaveCount(0);
    await expect(page.getByTestId("floating-quick-save-collapsed")).toHaveCount(0);
  });
});
