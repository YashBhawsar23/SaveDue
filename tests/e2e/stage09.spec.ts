import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  assertSameTestDatabaseTarget,
  beginExtractionAttempt,
  claimJobs,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  failJobAttempt,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  persistExtractionResult,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { EXTRACTION_JOB_TYPE } from "@saved-resources/shared/extraction";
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

const TEST_USER_PREFIX = "e2e-s9-";
const TEST_PASS = "Playwright_S9_Strong_#2026";
const APP_URL = "http://127.0.0.1:5173";
const API_URL = "http://127.0.0.1:3001";

let dbPool: Pool;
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
    severe.map((v) => v.id),
    `Axe violations on ${contextLabel}: ${JSON.stringify(severe.map((v) => ({ id: v.id, impact: v.impact })))}`,
  ).toEqual([]);
}

async function wipeTestData() {
  dbGuard.assertVerified();
  await dbPool.query(
    `DELETE FROM app.users WHERE email LIKE '${TEST_USER_PREFIX}%@example.invalid'`,
  );
}

test.beforeAll(async () => {
  outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-s9-e2e-outbox-"));

  const acquired = await dbGuard.verifyAndAcquire({
    createRuntimePool: () =>
      createDatabasePool(testDbConfig, { applicationName: "saved-resources-e2e-s9" }),
    createMigrationPool: () =>
      createDatabasePool(
        { ...testDbConfig, connectionString: testMigrationUrl },
        { applicationName: "saved-resources-e2e-s9-mig" },
      ),
    expectedRuntime,
    expectedMigration,
    verifyIdentity: verifyConnectedDatabaseIdentity,
    closePool: closeDatabasePool,
  });
  dbPool = acquired.runtimePool;
  await runMigrationsUp({ databaseUrl: testMigrationUrl });
  await wipeTestData();

  const secret =
    process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32
      ? process.env.BETTER_AUTH_SECRET
      : "stage09_e2e_ephemeral_secret_with_entropy_123456";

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
    destructiveCleanup: wipeTestData,
  });
});

test("Stage 09 end-to-end save-first queueing, query-consent privacy modal, manual fallback, mobile & axe", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const email = `${TEST_USER_PREFIX}alice@example.invalid`;
  const signUp = await request.post(`${API_URL}/api/auth/sign-up/email`, {
    headers: { origin: APP_URL },
    data: { name: "Stage 09 Alice", email, password: TEST_PASS },
  });
  expect(signUp.status()).toBe(200);
  await dbPool.query("UPDATE app.users SET email_verified = true WHERE email = $1", [email]);

  await page.goto(`${APP_URL}/sign-in`);
  await page.getByLabel(/Email address/).fill(email);
  await page.getByLabel(/^Password/).fill(TEST_PASS);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();

  // 1. Save a clean public URL — returns immediately with Queued badge (zero sync external fetch).
  await page.goto(`${APP_URL}/app/resources/new`);
  await page.getByLabel(/Link URL/).fill("https://example.com/e2e-article");
  await page.getByRole("button", { name: /Add title, note, category or tags/i }).click();
  await page.getByLabel(/^Title/).fill("E2E Save-First Article");
  await page.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByText("Link saved to your library")).toBeVisible();

  await page.getByRole("link", { name: "View saved link" }).click();
  await expect(page).toHaveURL(/\/app\/resources\/[0-9a-f-]+$/);
  await expect(page.getByText("E2E Save-First Article")).toBeVisible();
  await expect(page.getByText("Extracted from page")).toBeVisible();
  await expect(page.getByText("Queued", { exact: true })).toBeVisible();
  await expectNoSeriousAxeViolations(page, "stage09-detail-queued");

  // 2. Save a query-bearing URL — requires explicit privacy confirmation before queuing.
  await page.goto(`${APP_URL}/app/resources/new`);
  await page.getByLabel(/Link URL/).fill("https://example.com/search?page=3");
  await page.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByText("Link saved to your library")).toBeVisible();
  await page.getByRole("link", { name: "View saved link" }).click();
  await expect(page).toHaveURL(/\/app\/resources\/[0-9a-f-]+$/);
  const queryResourceId = page.url().split("/").pop()!;
  await expect(page.getByText("Not extracted")).toBeVisible();
  await page.getByRole("button", { name: "Extract details" }).click();
  await expect(page.getByText("Extract a link with query parameters?")).toBeVisible();
  await expectNoSeriousAxeViolations(page, "stage09-query-consent-modal");
  await page.getByRole("button", { name: "Extract anyway" }).click();
  await expect(page.getByText("Queued", { exact: true })).toBeVisible();

  // 3. Verify extracted content display & malicious HTML strictly rendered as plain text (zero XSS)
  // via the real least-privilege worker role (zero RLS bypass!).
  const workerPool = createDatabasePool(testWorkerConfig, {
    applicationName: "saved-resources-e2e-s9-worker",
  });
  try {
    await verifyConnectedDatabaseIdentity(workerPool, {
      expectedDatabase: expectedWorker.database,
      expectedRole: expectedWorker.username,
      requireRestricted: true,
    });

    await page.goto(`${APP_URL}/app/resources/new`);
    await page.getByLabel(/Link URL/).fill("https://example.com/extracted-xss-fixture");
    await page.getByRole("button", { name: "Save link" }).click();
    await expect(page.getByText("Link saved to your library")).toBeVisible();
    await page.getByRole("link", { name: "View saved link" }).click();
    await expect(page).toHaveURL(/\/app\/resources\/[0-9a-f-]+$/);
    const extractedResId = page.url().split("/").pop()!;

    // Drain any earlier queued jobs, persist extracted XSS-fixture payload on extractedResId.
    const batch = await claimJobs(workerPool, {
      workerId: "w-e2e-s9",
      batchSize: 10,
      leaseDurationMs: 10_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    const xssJob = batch.find((j) => j.resourceId === extractedResId);
    expect(xssJob).toBeTruthy();
    const xssFence = { jobId: xssJob!.id, leaseToken: xssJob!.leaseToken, workerId: "w-e2e-s9" };
    expect(await beginExtractionAttempt(workerPool, xssFence, extractedResId, 1)).toMatchObject({
      status: "ready",
    });
    expect(
      await persistExtractionResult(workerPool, xssFence, extractedResId, 1, {
        status: "extracted",
        errorCode: null,
        sourceHost: "example.com",
        httpStatus: 200,
        contentLengthBytes: 512,
        title: "Safe Plain <script>window.__xss=1</script> Title",
        description: 'Summary <img src=x onerror="window.__xss=2">',
        siteName: "Example Press",
        language: "en",
        readableText: 'Article body text <svg onload="window.__xss=3"> stays inert.',
        wordCount: 8,
      }),
    ).toBe(true);
    expect(await completeJobSucceeded(workerPool, xssFence)).toBe(true);

    await page.reload();
    await expect(page.getByText("Extracted", { exact: true })).toBeVisible();
    await expect(page.getByText("Example Press")).toBeVisible();
    await expect(page.getByText("Safe Plain <script>window.__xss=1</script> Title")).toBeVisible();
    const toggleBtn = page.getByRole("button", {
      name: /Show extracted text|Read extracted text/i,
    });
    if (await toggleBtn.isVisible()) {
      await toggleBtn.click();
    }
    await expect(
      page.getByText('Article body text <svg onload="window.__xss=3"> stays inert.'),
    ).toBeVisible();
    const xssTriggered = await page.evaluate(() =>
      Boolean((window as unknown as { __xss?: number }).__xss),
    );
    expect(xssTriggered).toBe(false);
    await expectNoSeriousAxeViolations(page, "stage09-detail-extracted");

    // 4. Failed extraction shows manual fallback message & Retry extraction button works.
    await page.goto(`${APP_URL}/app/resources/new`);
    await page.getByLabel(/Link URL/).fill("https://example.com/failed-fallback-fixture");
    await page.getByRole("button", { name: "Save link" }).click();
    await expect(page.getByText("Link saved to your library")).toBeVisible();
    await page.getByRole("link", { name: "View saved link" }).click();
    await expect(page).toHaveURL(/\/app\/resources\/[0-9a-f-]+$/);
    const failedResId = page.url().split("/").pop()!;

    // Backdate requested_at while the row is still 'queued' (strictly allowed by app_role RLS policy).
    const rlsClient = await dbPool.connect();
    try {
      await rlsClient.query("BEGIN");
      const uidRow = await rlsClient.query<{ id: string }>(
        "SELECT id FROM app.users WHERE email = $1",
        [email],
      );
      await rlsClient.query("SELECT set_config('app.current_user_id', $1, true)", [
        uidRow.rows[0]!.id,
      ]);
      await rlsClient.query(
        `UPDATE app.resource_extractions
         SET requested_at = date_trunc('milliseconds', clock_timestamp()) - interval '60 seconds'
         WHERE resource_id = $1`,
        [failedResId],
      );
      await rlsClient.query("COMMIT");
    } catch (err) {
      await rlsClient.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      rlsClient.release();
    }

    const failBatch = await claimJobs(workerPool, {
      workerId: "w-e2e-s9",
      batchSize: 10,
      leaseDurationMs: 10_000,
      supportedJobTypes: [EXTRACTION_JOB_TYPE],
    });
    const failJob = failBatch.find((j) => j.resourceId === failedResId);
    expect(failJob).toBeTruthy();
    const failFence = { jobId: failJob!.id, leaseToken: failJob!.leaseToken, workerId: "w-e2e-s9" };
    await beginExtractionAttempt(workerPool, failFence, failedResId, 1);
    await persistExtractionResult(workerPool, failFence, failedResId, 1, {
      status: "failed",
      errorCode: "TIMEOUT",
      sourceHost: "example.com",
      httpStatus: null,
      contentLengthBytes: null,
      title: null,
      description: null,
      siteName: null,
      language: null,
      readableText: null,
      wordCount: null,
    });
    await failJobAttempt(workerPool, {
      ...failFence,
      errorCode: "TIMEOUT",
      permanent: true,
      retryDelayMs: 0,
    });

    await page.reload();
    await expect(page.getByText("Failed", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry extraction" })).toBeVisible();
    await page.getByRole("button", { name: "Retry extraction" }).click();
    await expect(page.getByText("Queued", { exact: true })).toBeVisible();
  } finally {
    await closeDatabasePool(workerPool);
  }

  // 5. Query-consent invalidation on URL change (PATCH clears old consent & extracted flag).
  const patchRes = await page.request.patch(`${API_URL}/api/resources/${queryResourceId}`, {
    headers: { origin: APP_URL },
    data: {
      expectedVersion: 1,
      url: "https://example.com/changed-query?other=9",
    },
  });
  expect(patchRes.status()).toBe(200);
  const patchedBody = await patchRes.json();
  expect(patchedBody.extraction.status).toBe("not_requested");
  expect(patchedBody.extraction.requiresQueryConsent).toBe(true);

  // 6. API extractionStatus=extracted filter matches displayed statuses identically.
  const filteredRes = await page.request.get(`${API_URL}/api/resources?extractionStatus=extracted`);
  expect(filteredRes.status()).toBe(200);
  const filteredBody = (await filteredRes.json()) as {
    items: Array<{ originalUrl: string; extraction: { status: string } }>;
  };
  expect(filteredBody.items.map((i) => i.originalUrl)).toContain(
    "https://example.com/extracted-xss-fixture",
  );
  expect(filteredBody.items.map((i) => i.originalUrl)).not.toContain(
    "https://example.com/e2e-article",
  );
  for (const item of filteredBody.items) {
    expect(item.extraction.status).toBe("extracted");
  }

  // 7. Mobile viewport check on library showing Queued badges cleanly.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${APP_URL}/app`);
  await expect(page.getByText("E2E Save-First Article")).toBeVisible();
  await expectNoSeriousAxeViolations(page, "stage09-library-mobile");
});
