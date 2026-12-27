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
  verifyConnectedDatabaseIdentity,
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

const TEST_USER_PREFIX = "e2e-s10-";
const TEST_PASS = "Playwright_S10_Strong_#2026";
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
  outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-s10-e2e-outbox-"));

  const acquired = await dbGuard.verifyAndAcquire({
    createRuntimePool: () =>
      createDatabasePool(testDbConfig, { applicationName: "saved-resources-e2e-s10" }),
    createMigrationPool: () =>
      createDatabasePool(
        { ...testDbConfig, connectionString: testMigrationUrl },
        { applicationName: "saved-resources-e2e-s10-mig" },
      ),
    expectedRuntime,
    expectedMigration,
    verifyIdentity: verifyConnectedDatabaseIdentity,
    closePool: closeDatabasePool,
  });
  dbPool = acquired.runtimePool;
  await runMigrationsUp({ databaseUrl: testMigrationUrl });

  workerPool = createDatabasePool(testWorkerConfig, {
    applicationName: "saved-resources-e2e-s10-worker",
  });
  await verifyConnectedDatabaseIdentity(workerPool, {
    expectedDatabase: expectedWorker.database,
    expectedRole: expectedWorker.username,
    requireRestricted: true,
  });
  await wipeTestData();

  const secret =
    process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32
      ? process.env.BETTER_AUTH_SECRET
      : "stage10_e2e_ephemeral_secret_with_entropy_123456";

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
    destructiveCleanup: wipeTestData,
  });
});

test("Stage 10 E2E: AI consent toggle, deterministic enrichment, XSS plain text, accept suggestion, deadline review, mobile & axe", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const email = `${TEST_USER_PREFIX}alice@example.invalid`;
  const signUp = await request.post(`${API_URL}/api/auth/sign-up/email`, {
    headers: { origin: APP_URL },
    data: { name: "Stage 10 Alice", email, password: TEST_PASS },
  });
  expect(signUp.status()).toBe(200);
  await dbPool.query("UPDATE app.users SET email_verified = true WHERE email = $1", [email]);

  await page.goto(`${APP_URL}/sign-in`);
  await page.getByLabel(/Email address/).fill(email);
  await page.getByLabel(/^Password/).fill(TEST_PASS);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();

  // 1. Account settings opt-in toggle + axe scan.
  await page.goto(`${APP_URL}/settings`);
  await expect(page.getByRole("heading", { name: "Optional AI enrichment" })).toBeVisible();
  await expect(page.getByText("Off (opt-in)")).toBeVisible();
  await expectNoSeriousAxeViolations(page, "stage10-settings-ai-opt-in");
  await page.getByRole("button", { name: "Enable AI enrichment" }).click();
  await expect(page.getByText("Enabled", { exact: true })).toBeVisible();

  // 2. Save resource & simulate real least-privilege worker extraction + AI enrichment.
  await page.goto(`${APP_URL}/app/resources/new`);
  await page.getByLabel(/Link URL/).fill("https://example.com/fellowship-2027");
  await page.getByRole("button", { name: /Add title, note, category or tags/i }).click();
  await page.getByLabel(/^Title/).fill("My Manual Fellowship Title");
  await page.getByRole("button", { name: "Save link" }).click();
  await expect(page.getByText("Link saved to your library")).toBeVisible();
  await page.getByRole("link", { name: "View saved link" }).click();
  await expect(page).toHaveURL(/\/app\/resources\/[0-9a-f-]+$/);
  const resourceId = page.url().split("/").pop()!;

  const extJobs = await claimJobs(workerPool, {
    workerId: "w-e2e-s10",
    batchSize: 5,
    leaseDurationMs: 10_000,
    supportedJobTypes: [EXTRACTION_JOB_TYPE],
  });
  const extJob = extJobs.find((j) => j.resourceId === resourceId)!;
  const extFence = { jobId: extJob.id, leaseToken: extJob.leaseToken, workerId: "w-e2e-s10" };
  await beginExtractionAttempt(workerPool, extFence, resourceId, 1);
  await persistExtractionResult(workerPool, extFence, resourceId, 1, {
    status: "extracted",
    errorCode: null,
    sourceHost: "example.com",
    httpStatus: 200,
    contentLengthBytes: 512,
    title: "Fellowship 2027",
    description: "Official fellowship portal.",
    siteName: "Example Org",
    language: "en",
    readableText: "Applications close January 31, 2027 at the official portal.",
    wordCount: 9,
  });
  await completeJobSucceeded(workerPool, extFence);

  // Trigger AI enrichment via UI button.
  await page.reload();
  await page.getByRole("button", { name: "Generate AI suggestions" }).click();
  await expect(page.getByText("Queued", { exact: true })).toBeVisible();

  const enrJobs = await claimJobs(workerPool, {
    workerId: "w-e2e-s10",
    batchSize: 5,
    leaseDurationMs: 10_000,
    supportedJobTypes: [ENRICHMENT_JOB_TYPE],
  });
  const enrJob = enrJobs.find((j) => j.resourceId === resourceId)!;
  const enrFence = { jobId: enrJob.id, leaseToken: enrJob.leaseToken, workerId: "w-e2e-s10" };
  await beginEnrichmentAttempt(workerPool, enrFence, resourceId, 1, 1);
  await persistEnrichmentSuccess(workerPool, enrFence, resourceId, 1, 1, {
    provider: "test-deterministic",
    model: "deterministic-fixture-v1",
    isSynthetic: true,
    output: {
      suggestedTitle: "Fellowship <script>window.__s10xss=1</script> Guide",
      summary: "Public fellowship summary generated for E2E verification.",
      purpose: "event",
      purposeDetail: "Application with upcoming deadline.",
      categorySuggestions: ["Opportunities"],
      tagSuggestions: ["fellowship"],
      nextActions: ["Review eligibility rules."],
      deadlineCandidates: [
        {
          label: "Application deadline",
          dateIso: "2027-01-31",
          rawText: "Closes January 31, 2027",
          precision: "exact_date",
          timeText: null,
          timezoneMentioned: null,
          evidence: "Applications close January 31, 2027.",
          isExpired: false,
        },
      ],
      uncertaintyNotes: ["No closing time or timezone specified."],
    },
  });
  await completeJobSucceeded(workerPool, enrFence);

  // 3. Reload, verify plain-text XSS safety, synthetic badge, manual title preserved, confirm deadline, axe desktop + mobile!
  await page.reload();
  await expect(page.getByText("Synthetic test output")).toBeVisible();
  await expect(page.getByText("My Manual Fellowship Title")).toBeVisible();
  await expect(page.getByText("Fellowship <script>window.__s10xss=1</script> Guide")).toBeVisible();
  const xssRan = await page.evaluate(() =>
    Boolean((window as unknown as { __s10xss?: number }).__s10xss),
  );
  expect(xssRan).toBe(false);
  await expectNoSeriousAxeViolations(page, "stage10-detail-desktop");

  await page.getByRole("button", { name: "Confirm date" }).click();
  await expect(page.getByText("Confirmed (no reminder yet)")).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoSeriousAxeViolations(page, "stage10-detail-mobile");
});
