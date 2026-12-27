import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  assertSameTestDatabaseTarget,
  beginEnrichmentAttempt,
  beginExtractionAttempt,
  claimJobs,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  persistEnrichmentSuccess,
  persistExtractionResult,
  runMigrationsUp,
  scheduleAutoEnrichment,
  verifyConnectedDatabaseIdentity,
  withUserTransaction,
} from "@saved-resources/database";
import { ENRICHMENT_JOB_TYPE, EXTRACTION_JOB_TYPE } from "@saved-resources/shared";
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

const TEST_USER_PREFIX = "e2e-s11-";
const TEST_PASS = "Playwright_S11_Strong_#2026";
const APP_URL = "http://127.0.0.1:5173";
const API_URL = "http://127.0.0.1:3001";

let dbPool: Pool;
let workerPool: Pool;
let migPool: Pool;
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

test.describe("Stage 11 — Reminders & resource lifecycle E2E + axe", () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "savedue-e2e-s11-"));
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "saved-resources-e2e-s11" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "saved-resources-e2e-s11-mig" },
        ),
      expectedRuntime,
      expectedMigration,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    dbPool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });

    migPool = createDatabasePool(
      { ...testDbConfig, connectionString: testMigrationUrl },
      { applicationName: "saved-resources-e2e-s11-mig-query" },
    );
    await verifyConnectedDatabaseIdentity(migPool, {
      expectedDatabase: expectedMigration.database,
      expectedRole: expectedMigration.username,
      requireRestricted: true,
    });

    workerPool = createDatabasePool(testWorkerConfig, {
      applicationName: "saved-resources-e2e-s11-worker",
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
        : "playwright_stage11_secret_value_0123456789abcdef";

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
        AI_ENRICHMENT_ENABLED: "true",
        AI_PROVIDER: "test-deterministic",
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
        if (workerPool) await closeDatabasePool(workerPool);
        if (outboxDir) fs.rmSync(outboxDir, { recursive: true, force: true });
      },
      destructiveCleanup: async () => {
        dbGuard.assertVerified();
        await dbPool.query(`DELETE FROM app.users WHERE email LIKE '${TEST_USER_PREFIX}%'`);
      },
    });
  });

  test("covers save-with-reminder, upcoming/overdue, snooze, complete, archive non-resurrection, AI deadline scheduling, isolation & mobile axe", async ({
    page,
    browser,
  }) => {
    const emailA = `${TEST_USER_PREFIX}alice-${Date.now()}@example.invalid`;
    const emailB = `${TEST_USER_PREFIX}bob-${Date.now()}@example.invalid`;

    await registerVerifyAndSignIn(page, "Alice S11", emailA);

    // 1. Save a link WITH an optional reminder.
    await page.getByRole("link", { name: "Save link" }).first().click();
    await expect(page).toHaveURL(/\/app\/resources\/new/);
    await page.getByLabel("Link URL").fill("https://example.com/s11-e2e-article");
    await page.getByRole("button", { name: "Add title, note, category or tags" }).click();
    await page.getByLabel("Title").fill("S11 Reminder Article");
    await page.getByRole("button", { name: "Set an optional revisit reminder" }).click();
    await page.getByRole("button", { name: "Next week 09:00" }).click();
    await expectNoSeriousAxeViolations(page, "save-resource-with-reminder");
    await page.getByRole("button", { name: "Save link" }).click();
    await expect(page.getByText("Link saved to your library")).toBeVisible();

    // 2. View in Upcoming reminders & snooze.
    await page.getByRole("link", { name: "Reminders" }).click();
    await expect(page).toHaveURL(/\/app\/reminders/);
    await expect(page.getByText("S11 Reminder Article")).toBeVisible();
    await expectNoSeriousAxeViolations(page, "reminders-upcoming");
    await page.getByRole("button", { name: "Snooze 1h" }).first().click();
    await expect(page.getByText("Reminder snoozed for 1 hour.")).toBeVisible();

    // 3. Controlled overdue fixture under explicit RLS user context.
    const ownerRes = await dbPool.query<{ id: string }>(
      `SELECT id FROM app.users WHERE email = $1`,
      [emailA],
    );
    const aliceUserId = ownerRes.rows[0]!.id;
    const moved = await withUserTransaction(dbPool, aliceUserId, (tx) =>
      tx.query(
        `UPDATE app.reminders
         SET due_at = now() - interval '10 minutes'
         WHERE user_id = $1
           AND resource_id IN (
             SELECT id FROM app.resources WHERE user_id = $1 AND user_title = 'S11 Reminder Article'
           )`,
        [aliceUserId],
      ),
    );
    expect(moved.rowCount).toBe(1);
    await page.getByRole("tab", { name: "Overdue" }).click();
    await expect(page.getByText("S11 Reminder Article")).toBeVisible();
    await expectNoSeriousAxeViolations(page, "reminders-overdue");

    // 4. Complete reminder -> removed from overdue.
    await page.getByRole("button", { name: "Complete" }).first().click();
    await expect(page.getByText("No overdue reminders")).toBeVisible();

    // 5. Open resource, schedule reminder, archive -> restore -> verify no resurrection.
    await page.getByRole("link", { name: "Library", exact: true }).click();
    await page.getByRole("link", { name: "S11 Reminder Article", exact: true }).click();
    await expect(page).toHaveURL(/\/app\/resources\//);
    const resourceId = page.url().split("/").pop()!;

    await page.getByRole("button", { name: "Schedule reminder" }).click();
    await page.getByRole("button", { name: "Tomorrow 09:00" }).click();
    await page.getByRole("button", { name: "Save reminder" }).click();
    await expect(page.getByText("Reminder scheduled.")).toBeVisible();

    await page.getByRole("button", { name: "Archive" }).click();
    await expect(page.getByText("Link archived.")).toBeVisible();
    await expect(page.getByText("Archived links cannot have active reminders")).toBeVisible();

    await page.getByRole("button", { name: "Restore" }).click();
    await expect(page.getByText("Link restored.")).toBeVisible();
    await expect(page.getByText("None scheduled")).toBeVisible();

    // 6. Seed extracted + enriched AI deadline candidate & confirm -> Schedule reminder.
    await withUserTransaction(dbPool, aliceUserId, (tx) =>
      tx.query(`UPDATE app.user_preferences SET ai_enrichment_enabled = true WHERE user_id = $1`, [
        aliceUserId,
      ]),
    );
    const extJobs = await claimJobs(workerPool, {
      workerId: "e2e-s11-worker",
      batchSize: 50,
      leaseDurationMs: 30_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    const extJob = extJobs.find((j) => j.resourceId === resourceId);
    expect(extJob, "Extraction job should exist for saved link").toBeTruthy();
    const extFence = {
      jobId: extJob!.id,
      leaseToken: extJob!.leaseToken,
      workerId: "e2e-s11-worker",
    };
    await beginExtractionAttempt(workerPool, extFence, resourceId, 1);
    await persistExtractionResult(workerPool, extFence, resourceId, 1, {
      status: "extracted",
      errorCode: null,
      sourceHost: "example.com",
      httpStatus: 200,
      contentLengthBytes: 256,
      title: "S11 Grant",
      description: "Deadline 2027-07-20",
      siteName: "Example",
      language: "en",
      readableText: "Submission deadline is 2027-07-20.",
      wordCount: 5,
    });
    await completeJobSucceeded(workerPool, extFence);
    expect(
      await scheduleAutoEnrichment(workerPool, {
        resourceId,
        extractionGeneration: 1,
        serverAiAvailable: true,
      }),
    ).toBe("queued");

    const enrJobs = await claimJobs(workerPool, {
      workerId: "e2e-s11-worker",
      batchSize: 50,
      leaseDurationMs: 30_000,
      supportedJobTypes: [ENRICHMENT_JOB_TYPE],
    });
    const enrJob = enrJobs.find((j) => j.resourceId === resourceId);
    expect(enrJob, "Auto-enrichment job should be queued").toBeTruthy();
    const enrFence = {
      jobId: enrJob!.id,
      leaseToken: enrJob!.leaseToken,
      workerId: "e2e-s11-worker",
    };
    await beginEnrichmentAttempt(workerPool, enrFence, resourceId, 1, 1);
    await persistEnrichmentSuccess(workerPool, enrFence, resourceId, 1, 1, {
      provider: "test-deterministic",
      model: "deterministic-v1",
      isSynthetic: true,
      output: {
        suggestedTitle: "S11 Grant",
        summary: "Grant application closes July 20, 2027.",
        purpose: "event",
        purposeDetail: "Grant",
        categorySuggestions: [],
        tagSuggestions: [],
        nextActions: [],
        deadlineCandidates: [
          {
            label: "Submission deadline",
            dateIso: "2027-07-20",
            rawText: "2027-07-20",
            precision: "exact_date",
            timeText: null,
            timezoneMentioned: null,
            evidence: "Submission deadline is 2027-07-20.",
            isExpired: false,
          },
        ],
        uncertaintyNotes: [],
      },
    });
    await completeJobSucceeded(workerPool, enrFence);

    await page.reload();
    await page.getByRole("button", { name: "Confirm date" }).click();
    await expect(page.getByText("Confirmed (no reminder yet)")).toBeVisible();
    await page.getByRole("button", { name: "Schedule reminder" }).last().click();
    await expect(
      page.getByRole("dialog", { name: "Schedule reminder from confirmed deadline" }),
    ).toBeVisible();
    await expect(page.getByLabel("Date")).toHaveValue("2027-07-20");
    await page.getByLabel("Time (24-hour)").fill("10:00");
    await page.getByRole("button", { name: "Save reminder" }).click();
    await expect(page.getByText("Reminder scheduled from confirmed deadline.")).toBeVisible();
    await expect(page.getByText("From confirmed deadline", { exact: true })).toBeVisible();

    // 7. Mobile viewport check on Reminders page.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${APP_URL}/app/reminders`);
    await expect(page.getByText("S11 Reminder Article")).toBeVisible();
    await expectNoSeriousAxeViolations(page, "reminders-mobile");

    // 8. Cross-account isolation check with Bob.
    const bobCtx = await browser.newContext();
    const bobPage = await bobCtx.newPage();
    await registerVerifyAndSignIn(bobPage, "Bob S11", emailB);
    await bobPage.goto(`${APP_URL}/app/reminders`);
    await expect(bobPage.getByText("No upcoming reminders")).toBeVisible();
    await bobCtx.close();
  });
});
