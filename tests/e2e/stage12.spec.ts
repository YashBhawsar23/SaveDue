import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  assertSameTestDatabaseTarget,
  claimJobs,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  deliverInAppNotification,
  discoverDueReminders,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import {
  NOTIFICATION_IN_APP_JOB_TYPE,
  notificationJobPayloadSchema,
} from "@saved-resources/shared";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import type { Pool } from "pg";
import { createVerifiedTestDbGuard } from "../support/verified-test-db.js";

loadScopedEnvFile(".env.test");
const devEnvCheck: NodeJS.ProcessEnv = {
  ...readScopedEnvFile(".env"),
  ...readScopedEnvFile(".env.migrate"),
  ...readScopedEnvFile(".env.worker"),
  ...process.env,
};
const testDbConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const testMigrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
const testWorkerConfig = loadTestWorkerDatabaseConfig(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigrationUrl);

const expectedRuntime = parseEffectiveConnectionTarget(testDbConfig.connectionString);
const expectedMigration = parseEffectiveConnectionTarget(testMigrationUrl);
const expectedWorker = parseEffectiveConnectionTarget(testWorkerConfig.connectionString);

const TEST_USER_PREFIX = "e2e-s12-";
const TEST_PASS = "Playwright_S12_Strong_#2026";
const APP_URL = "http://127.0.0.1:5173";
const API_URL = "http://127.0.0.1:3001";

let dbPool: Pool;
let workerPool: Pool;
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

async function expectNoSeriousAxeViolations(page: Page, contextLabel: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    severe,
    `Axe violations on ${contextLabel}: ${JSON.stringify(severe.map((v) => v.id))}`,
  ).toEqual([]);
}

async function registerVerifyAndSignIn(page: Page, name: string, email: string) {
  const signUp = await page.request.post(`${API_URL}/api/auth/sign-up/email`, {
    headers: { origin: APP_URL },
    data: { name, email, password: TEST_PASS },
  });
  expect(signUp.status()).toBe(200);
  await dbPool.query("UPDATE app.users SET email_verified = true WHERE email = $1", [email]);

  await page.goto(`${APP_URL}/sign-in`);
  await page.getByLabel(/Email address/).fill(email);
  await page.getByLabel(/^Password/).fill(TEST_PASS);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
}

test.describe("Stage 12 — Notification centre, preferences & isolation E2E + axe", () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "savedue-e2e-s12-"));
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "saved-resources-e2e-s12" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "saved-resources-e2e-s12-mig" },
        ),
      expectedRuntime,
      expectedMigration,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    dbPool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });

    workerPool = createDatabasePool(testWorkerConfig, {
      applicationName: "saved-resources-e2e-s12-worker",
    });
    await verifyConnectedDatabaseIdentity(workerPool, {
      expectedDatabase: expectedWorker.database,
      expectedRole: expectedWorker.username,
      requireRestricted: true,
    });
    await dbPool.query(`DELETE FROM app.users WHERE email LIKE '${TEST_USER_PREFIX}%'`);

    const secret =
      process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32
        ? process.env.BETTER_AUTH_SECRET
        : "playwright_stage12_secret_value_0123456789abcdef";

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
        if (workerPool) await closeDatabasePool(workerPool);
        if (outboxDir) fs.rmSync(outboxDir, { recursive: true, force: true });
      },
      destructiveCleanup: async () => {
        dbGuard.assertVerified();
        await dbPool.query(`DELETE FROM app.users WHERE email LIKE '${TEST_USER_PREFIX}%'`);
      },
    });
  });

  test("delivers due reminder notification, shows unread badge, marks read without completing reminder, manages preferences, checks mobile axe & isolates accounts", async ({
    page,
    browser,
  }) => {
    const emailA = `${TEST_USER_PREFIX}alice-${Date.now()}@example.invalid`;
    const emailB = `${TEST_USER_PREFIX}bob-${Date.now()}@example.invalid`;

    await registerVerifyAndSignIn(page, "Alice S12", emailA);

    // 1. Save a link with a reminder.
    await page.getByRole("link", { name: "Save link" }).first().click();
    await page.getByLabel("Link URL").fill("https://example.com/s12-e2e-article");
    await page.getByRole("button", { name: "Add title, note, category or tags" }).click();
    await page.getByLabel("Title").fill("S12 Notification Article");
    await page.getByRole("button", { name: "Set an optional revisit reminder" }).click();
    await page.getByRole("button", { name: "Tomorrow 09:00" }).click();
    await page.getByRole("button", { name: "Save link" }).click();
    await expect(page.getByText("Link saved to your library")).toBeVisible();

    // 2. Age reminder to due & run worker discovery + fenced in-app delivery.
    const ownerRes = await dbPool.query<{ id: string }>(
      `SELECT id FROM app.users WHERE email = $1`,
      [emailA],
    );
    const aliceId = ownerRes.rows[0]!.id;
    await withUserTransaction(dbPool, aliceId, (tx) =>
      tx.query(
        `UPDATE app.reminders
         SET due_at = date_trunc('milliseconds', clock_timestamp()) - interval '2 minutes'
         WHERE user_id = $1`,
        [aliceId],
      ),
    );
    const disc = await discoverDueReminders(workerPool, { batchSize: 10, emailEnabled: false });
    expect(disc.discoveredInApp).toBe(1);
    const jobs = await claimJobs(workerPool, {
      workerId: "e2e-s12-worker",
      batchSize: 10,
      leaseDurationMs: 30_000,
      supportedJobTypes: [NOTIFICATION_IN_APP_JOB_TYPE],
    });
    const job = jobs.find((j) => j.userId === aliceId);
    expect(job).toBeTruthy();
    const fence = { jobId: job!.id, leaseToken: job!.leaseToken, workerId: "e2e-s12-worker" };
    const delRes = await deliverInAppNotification(
      workerPool,
      fence,
      notificationJobPayloadSchema.parse(job!.payload),
    );
    expect(delRes.outcome).toBe("accepted");
    await completeJobSucceeded(workerPool, fence);

    // 3. Reload -> unread badge appears -> open Notifications -> axe scan -> mark read.
    await page.goto(`${APP_URL}/app/notifications`);
    await expect(page.getByRole("heading", { level: 1, name: "Notifications" })).toBeVisible();
    await expect(page.getByText("S12 Notification Article")).toBeVisible();
    await expect(page.getByRole("link", { name: "Notifications 1 unread" })).toBeVisible();
    await expectNoSeriousAxeViolations(page, "notifications-desktop");

    await page.getByRole("button", { name: "Mark read" }).first().click();
    await expect(page.getByText("No unread notifications")).toBeVisible();
    await expect(page.getByRole("link", { name: "Notifications", exact: true })).toBeVisible();

    // 4. Open linked resource from All tab & confirm reminder is STILL scheduled!
    await page.getByRole("tab", { name: "All" }).click();
    await page.getByRole("link", { name: "S12 Notification Article", exact: true }).click();
    await expect(page.getByText("Overdue")).toBeVisible();

    // 5. Manage notification preferences in Account settings + axe scan.
    await page.getByRole("link", { name: "Account Settings", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Reminder notifications" })).toBeVisible();
    const emailToggle = page.getByLabel(/Optional reminder emails/i);
    await expect(emailToggle).not.toBeChecked();
    await emailToggle.click();
    await expect(page.getByText("Notification preferences saved.")).toBeVisible();
    await expect(emailToggle).toBeChecked();
    await expectNoSeriousAxeViolations(page, "settings-notifications");
    // Confirm preference persists across full page reload.
    await page.reload();
    await expect(page.getByLabel(/Optional reminder emails/i)).toBeChecked();

    // 6. Mobile viewport axe check on Notifications page.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${APP_URL}/app/notifications`);
    await expect(page.getByRole("heading", { level: 1, name: "Notifications" })).toBeVisible();
    await expectNoSeriousAxeViolations(page, "notifications-mobile");

    // 7. Cross-account isolation with Bob.
    const bobCtx = await browser.newContext();
    const bobPage = await bobCtx.newPage();
    await registerVerifyAndSignIn(bobPage, "Bob S12", emailB);
    await bobPage.goto(`${APP_URL}/app/notifications`);
    await expect(bobPage.getByText("No unread notifications")).toBeVisible();
    await bobCtx.close();
  });
});
