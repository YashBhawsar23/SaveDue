import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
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
  withUserTransaction,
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
const TEST_PASS = "Stage13_E2E_Pass_#130";

const dbGuard = createVerifiedTestDbGuard();
let dbPool: Pool;
let migPool: Pool;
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

async function verifyQuickSaveAutoOpenAndMinimise(page: Page) {
  const expanded = page.getByTestId("floating-quick-save-expanded");
  await expect(expanded).toBeVisible();
  await expanded.getByRole("button", { name: "Minimise quick save" }).click();
  await expect(page.getByTestId("floating-quick-save-collapsed")).toBeVisible();
  await expect(expanded).toHaveCount(0);
}

async function expectNoSeriousAxeViolations(page: Page, context: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    serious.map((v) => ({
      id: v.id,
      nodes: v.nodes.map((n) => ({ target: n.target, html: n.html })),
    })),
    `Axe violations on ${context}`,
  ).toEqual([]);
}

async function registerVerifyAndSignIn(
  page: Page,
  request: APIRequestContext,
  name: string,
  email: string,
) {
  const signUp = await request.post(`${API_URL}/api/auth/sign-up/email`, {
    headers: { origin: APP_URL },
    data: { name, email, password: TEST_PASS },
  });
  expect(signUp.status()).toBe(200);
  await dbPool.query("UPDATE app.users SET email_verified = true WHERE email = $1", [email]);

  await page.goto(`${APP_URL}/sign-in`);
  await page.getByLabel(/Email address/).fill(email);
  await page.getByLabel(/^Password/).fill(TEST_PASS);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/app\/dashboard$/);
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
}

test.describe("Stage 13 — Dashboard & integrated UX E2E + axe", () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "savedue-e2e-s13-"));
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "saved-resources-e2e-s13" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "saved-resources-e2e-s13-mig" },
        ),
      expectedRuntime: parseEffectiveConnectionTarget(testDbConfig.connectionString),
      expectedMigration: parseEffectiveConnectionTarget(testMigrationUrl),
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    dbPool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    migPool = createDatabasePool(
      { ...testDbConfig, connectionString: testMigrationUrl },
      { applicationName: "saved-resources-e2e-s13-mig-query" },
    );
    const expectedMig = parseEffectiveConnectionTarget(testMigrationUrl);
    await verifyConnectedDatabaseIdentity(migPool, {
      expectedDatabase: expectedMig.database,
      expectedRole: expectedMig.username,
      requireRestricted: true,
    });
    await dbPool.query("DELETE FROM app.users WHERE email LIKE 's13-e2e-%@example.invalid'");

    const secret =
      process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32
        ? process.env.BETTER_AUTH_SECRET
        : "playwright_stage13_secret_value_0123456789abcdef";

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
        if (migPool) await closeDatabasePool(migPool);
        if (outboxDir) fs.rmSync(outboxDir, { recursive: true, force: true });
      },
      destructiveCleanup: async () => {
        dbGuard.assertVerified();
        await dbPool.query("DELETE FROM app.users WHERE email LIKE 's13-e2e-%@example.invalid'");
      },
    });
  });

  test("covers dashboard landing, onboarding, quick save, duplicate detection, inbox triage, favourites, notifications, navigation, mobile & axe", async ({
    page,
    request,
  }) => {
    const emailA = `s13-e2e-a-${Date.now()}@example.invalid`;
    await registerVerifyAndSignIn(page, request, "Alice Dash", emailA);

    // First-time onboarding & empty states + desktop axe scan
    await expect(page.getByText("Welcome to SaveDue")).toBeVisible();
    await expectNoSeriousAxeViolations(page, "dashboard-empty-desktop");

    // Quick Save -> appears in Recent saves & Inbox triage
    const urlInput = page.getByLabel(/Link URL/i);
    await urlInput.fill("https://example.com/s13-e2e-guide");
    await page.getByRole("button", { name: "Save link" }).click();
    await expect(page.getByText(/Link saved to your Inbox/i)).toBeVisible();
    await expect(page.getByText("Welcome to SaveDue")).toHaveCount(0);

    // Duplicate detection links cleanly to existing resource
    await urlInput.fill("https://example.com/s13-e2e-guide");
    await page.getByRole("button", { name: "Save link" }).click();
    await expect(page.getByText("Open existing saved link")).toBeVisible();

    // Inbox triage: Favourite + Mark reviewed
    const inboxSection = page.locator("section", { hasText: "Inbox triage" });
    await inboxSection.getByRole("button", { name: "Favourite" }).click();
    await expect(
      page
        .locator("section", { hasText: "Favourites" })
        .getByText("s13 e2e Guide", { exact: true }),
    ).toBeVisible();
    await inboxSection.getByRole("button", { name: "Mark reviewed" }).click();
    await expect(inboxSection.getByText("Inbox is empty")).toBeVisible();

    // Seed an overdue reminder + unread notification for Alice's saved resource
    const userRow = await migPool.query<{ id: string }>(
      "SELECT id FROM app.users WHERE email = $1",
      [emailA],
    );
    const aliceId = userRow.rows[0]!.id;
    const resRow = await migPool.query<{ id: string }>(
      "SELECT id FROM app.resources WHERE user_id = $1 LIMIT 1",
      [aliceId],
    );
    const resourceId = resRow.rows[0]!.id;
    const reminderId = randomUUID();
    await withUserTransaction(dbPool, aliceId, async (tx) => {
      await tx.query(
        `INSERT INTO app.reminders (id, user_id, resource_id, due_at, scheduled_timezone, status, version)
         VALUES ($1, $2, $3, date_trunc('milliseconds', clock_timestamp()) - interval '2 hours', 'UTC', 'scheduled', 1)`,
        [reminderId, aliceId, resourceId],
      );
    });
    await migPool.query(
      `INSERT INTO app.notifications (id, user_id, resource_id, reminder_id, occurrence_key, title, due_at, scheduled_timezone, reminder_version)
       VALUES ($1, $2, $3, $4, $5, 'E2E Due Alert', now() - interval '2 hours', 'UTC', 1)`,
      [randomUUID(), aliceId, resourceId, reminderId, `s13-e2e-occ-${randomUUID()}`],
    );

    await page.reload();
    await verifyQuickSaveAutoOpenAndMinimise(page);
    const overdueSection = page.locator("section", { hasText: "Overdue reminders" });
    const notifSection = page.locator("section", { hasText: "Notifications" });
    await expect(overdueSection.getByText("Overdue", { exact: true })).toBeVisible();
    await expect(notifSection.getByText("E2E Due Alert")).toBeVisible();
    await expect(notifSection.getByText("Unread", { exact: true })).toBeVisible();

    // Populated desktop axe scan (overdue reminder + unread notification + favourite visible)
    await expectNoSeriousAxeViolations(page, "dashboard-populated-desktop");

    // Visiting Dashboard must NOT auto-mark notifications read; verify across a reload
    await page.reload();
    await verifyQuickSaveAutoOpenAndMinimise(page);
    await expect(notifSection.getByText("Unread", { exact: true })).toBeVisible();
    await expect(notifSection.getByRole("link", { name: /View all \(1 unread\)/i })).toBeVisible();

    // Explicit Mark read updates notification state and unread count
    await notifSection.getByRole("button", { name: "Mark read" }).click();
    await expect(notifSection.getByRole("link", { name: /View all \(0 unread\)/i })).toBeVisible();
    await expect(notifSection.getByText("Read", { exact: true })).toBeVisible();

    // Complete overdue reminder directly from Dashboard
    await overdueSection.getByRole("button", { name: "Complete" }).click();
    await expect(overdueSection.getByText("No overdue reminders")).toBeVisible();

    // FIX-S13R-04: Processing stat tile stays on /app/dashboard and focuses heading
    await page.getByRole("button", { name: /Processing/i }).click();
    await expect(page).toHaveURL(/\/app\/dashboard$/);
    await expect(page.getByRole("heading", { name: "Processing overview" })).toBeFocused();

    // Mobile responsive layout & axe scan
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflow).toBe(false);
    await expectNoSeriousAxeViolations(page, "dashboard-mobile");

    // Navigate from Dashboard -> Favourites filtered Library -> Back to Dashboard
    await page.setViewportSize({ width: 1280, height: 800 });
    await page
      .locator("section", { hasText: "Favourites" })
      .getByRole("link", { name: /View all \(1\)/i })
      .click();
    await expect(page).toHaveURL(/\/app\?isFavourite=true/);
    await expect(page.getByTestId("floating-quick-save-collapsed")).toBeVisible();
    await expect(page.getByTestId("floating-quick-save-expanded")).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/app\/dashboard$/);
    await expect(page.getByTestId("floating-quick-save-collapsed")).toBeVisible();
    await expect(page.getByTestId("floating-quick-save-expanded")).toHaveCount(0);

    // Cross-account privacy: sign out Alice, sign in Bob -> empty Dashboard with zero Alice data
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in/);
    const emailB = `s13-e2e-b-${Date.now()}@example.invalid`;
    await registerVerifyAndSignIn(page, request, "Bob Dash", emailB);
    await expect(page.getByText("Welcome to SaveDue")).toBeVisible();
    await expect(page.getByText("s13-e2e-guide")).toHaveCount(0);
    await expect(page.getByText("s13 e2e Guide")).toHaveCount(0);
  });
});
