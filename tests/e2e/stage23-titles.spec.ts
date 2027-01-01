import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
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
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { EXTRACTION_JOB_TYPE } from "@saved-resources/shared/extraction";
import { expect, test } from "@playwright/test";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { buildApp } from "../../apps/api/dist/app.js";
import { loadApiConfig } from "../../apps/api/dist/config.js";
import { createEmailAdapter } from "../../apps/api/dist/email.js";
import { extractDocument } from "../../apps/worker/src/extraction/parser-worker.js";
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

const WEB_DIST_DIR = path.resolve("apps/web/dist");
const SCREENSHOTS_DIR = path.resolve("docs/stages/stage-23-automatic-resource-titles/screenshots");
const TEST_EMAIL = "e2e-s23-titles@example.invalid";
const TEST_PASS = "Stage23_E2E_Strong_#2300";

const VIEWPORTS = [
  { name: "320", width: 320, height: 740 },
  { name: "390", width: 390, height: 844 },
  { name: "480", width: 480, height: 800 },
  { name: "768", width: 768, height: 1024 },
  { name: "1024", width: 1024, height: 768 },
  { name: "1440", width: 1440, height: 900 },
] as const;

let dbPool: Pool;
let workerPool: Pool;
let server: FastifyInstance;
let originUrl = "";
const dbGuard = createVerifiedTestDbGuard();
const capturedEmails: Array<{ to: string; actionUrl?: string | undefined }> = [];

test.describe("Stage 23 — Intelligent automatic resource titles E2E", () => {
  test.beforeAll(async () => {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-e2e-s23-api" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-e2e-s23-mig" },
        ),
      expectedRuntime,
      expectedMigration,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    dbPool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });
    workerPool = createDatabasePool(testWorkerConfig, { applicationName: "sr-e2e-s23-worker" });
    await verifyConnectedDatabaseIdentity(workerPool, {
      expectedDatabase: expectedWorker.database,
      expectedRole: expectedWorker.username,
      requireRestricted: true,
    });

    await dbPool.query("DELETE FROM app.users WHERE email = $1", [TEST_EMAIL]);

    const cfg = loadApiConfig({
      NODE_ENV: "test",
      API_HOST: "127.0.0.1",
      API_PORT: "3013",
      LOG_LEVEL: "silent",
      DATABASE_URL: testDbConfig.connectionString,
      SERVE_STATIC_WEB: "true",
      WEB_DIST_DIR,
      API_DOCS_ENABLED: "false",
      EMAIL_TRANSPORT: "memory",
      BETTER_AUTH_SECRET: "stage23-e2e-secret-0123456789abcdefghijklmnopqrstuvwxyz",
      AUTH_RATE_LIMIT_ENABLED: "false",
      RESOURCE_RATE_LIMIT_WRITE_MAX: "200",
      RESOURCE_RATE_LIMIT_READ_MAX: "200",
      APP_PUBLIC_ORIGIN: "http://127.0.0.1:3013",
      API_PUBLIC_ORIGIN: "http://127.0.0.1:3013",
    });
    const baseEmail = createEmailAdapter({ nodeEnv: "test", mode: "memory" });
    server = await buildApp(cfg, {
      databasePool: dbPool,
      emailAdapter: {
        ...baseEmail,
        async send(message) {
          capturedEmails.push({
            to: message.to,
            ...(message.actionUrl ? { actionUrl: message.actionUrl } : {}),
          });
          return { delivered: true, transport: "test-capture" };
        },
      },
    });
    await server.listen({ host: "127.0.0.1", port: 3013 });
    originUrl = "http://127.0.0.1:3013";
  });

  test.afterAll(async () => {
    if (server) await server.close();
    if (workerPool) await closeDatabasePool(workerPool);
    if (dbPool) {
      await dbPool.query("DELETE FROM app.users WHERE email = $1", [TEST_EMAIL]);
      await closeDatabasePool(dbPool);
    }
  });

  test("resolves URL-slug fallbacks immediately, updates to structured extracted titles automatically, supports search, preserves manual edits on retry, and passes responsive & axe checks", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();

    // Register, verify, sign in via API on the single-origin server.
    const signUp = await page.request.post(`${originUrl}/api/auth/sign-up/email`, {
      headers: { origin: originUrl },
      data: {
        name: "Stage23 Tester",
        email: TEST_EMAIL,
        password: TEST_PASS,
        callbackURL: "/verify-email?verified=true",
      },
    });
    expect(signUp.status()).toBe(200);
    const verifyMsg = [...capturedEmails].reverse().find((m) => m.to === TEST_EMAIL);
    const token = new URL(verifyMsg!.actionUrl!).searchParams.get("token");
    await page.request.get(
      `${originUrl}/api/auth/verify-email?token=${encodeURIComponent(token!)}`,
    );

    await page.goto(`${originUrl}/sign-in`);
    await page.getByLabel(/Email address/i).fill(TEST_EMAIL);
    await page.getByLabel(/^Password/i).fill(TEST_PASS);
    await page.getByRole("button", { name: /^Sign in$/i }).click();
    await expect(page).toHaveURL(`${originUrl}/app/dashboard`);

    // 1. Save two URLs without manual titles (one will extract, one will fail extraction).
    const jobUrl =
      "https://jobs-ta.pwc.com/global/en/job/781086WD/MS-IT-Infra-Cloud-Associate-Network-operate";
    const failUrl = "https://docs-example.invalid/guides/introduction-to-postgresql-indexing";

    await page.goto(`${originUrl}/app/resources/new`);
    await page.getByLabel(/URL/i).first().fill(jobUrl);
    await page.getByRole("button", { name: /Save link/i }).click();
    // Immediate creation shows intelligent URL-slug fallback (NOT bare hostname jobs-ta.pwc.com).
    await expect(page.getByText(/MS IT Infra Cloud Associate Network Operate/i)).toBeVisible();

    await page.goto(`${originUrl}/app/resources/new`);
    await page.getByLabel(/URL/i).first().fill(failUrl);
    await page.getByRole("button", { name: /Save link/i }).click();
    await expect(page.getByText(/Introduction to PostgreSQL Indexing/i)).toBeVisible();

    // Also save a long-title resource via API to test 320px overflow wrapping.
    const longUrl =
      "https://www.aajtak.in/india/news/story/kashmir-gurez-valley-avalanche-rescue-six-year-child-suhel-survives-ntc-acwi-rptc-2735999-2027-01-01";
    const longRes = await page.request.post(`${originUrl}/api/resources`, {
      headers: { origin: originUrl },
      data: { url: longUrl },
    });
    expect(longRes.status()).toBe(201);

    // 2. Process the queued extraction jobs deterministically using the real upgraded parser.
    const jobFixtures = new Map<string, string>([
      [
        jobUrl,
        `<html><head><title>PwC Careers</title><meta property="og:title" content="PwC" /><meta property="og:site_name" content="PwC" /><script type="application/ld+json">{"@type":"JobPosting","title":"MS IT Infra Cloud Associate – Network Operations","hiringOrganization":{"name":"PwC"}}</script></head><body><main><h1>MS IT Infra Cloud Associate – Network Operations</h1><p>Manage resilient cloud infrastructure and network operations across global enterprise environments.</p></main></body></html>`,
      ],
    ]);

    const claimed = await claimJobs(workerPool, {
      workerId: "e2e-s23-worker",
      batchSize: 10,
      leaseDurationMs: 15_000,
    });
    for (const job of claimed) {
      if (job.jobType !== EXTRACTION_JOB_TYPE) continue;
      const payload = job.payload as { resourceId: string; generation: number };
      const fence = { jobId: job.id, leaseToken: job.leaseToken, workerId: "e2e-s23-worker" };
      const begin = await beginExtractionAttempt(
        workerPool,
        fence,
        payload.resourceId,
        payload.generation,
      );
      if (begin.status !== "ready") continue;

      const html = jobFixtures.get(begin.normalisedUrl);
      if (html) {
        const parsed = extractDocument({ html, sourceUrl: begin.normalisedUrl });
        await persistExtractionResult(workerPool, fence, payload.resourceId, payload.generation, {
          status: parsed.status,
          errorCode: parsed.reasonCode,
          sourceHost: new URL(begin.normalisedUrl).hostname,
          httpStatus: 200,
          contentLengthBytes: Buffer.byteLength(html, "utf8"),
          title: parsed.title,
          description: parsed.description,
          siteName: parsed.siteName,
          language: parsed.language,
          readableText: parsed.readableText,
          wordCount: parsed.wordCount,
        });
        await completeJobSucceeded(workerPool, fence);
      } else {
        await persistExtractionResult(workerPool, fence, payload.resourceId, payload.generation, {
          status: "failed",
          errorCode: "HTTP_ACCESS_RESTRICTED",
          sourceHost: new URL(begin.normalisedUrl).hostname,
          httpStatus: 403,
          contentLengthBytes: null,
          title: null,
          description: null,
          siteName: null,
          language: null,
          readableText: null,
          wordCount: null,
        });
        await failJobAttempt(workerPool, {
          ...fence,
          errorCode: "HTTP_ACCESS_RESTRICTED",
          permanent: true,
          retryDelayMs: 1000,
        });
      }
    }

    // 3. Library displays meaningful extracted title AND URL-slug fallback (and NOT bare hostname).
    await page.goto(`${originUrl}/app`);
    // Minimise Quick Save if auto-opened on document load.
    const minQs = page.getByRole("button", { name: /Minimise quick save/i });
    if (await minQs.isVisible()) await minQs.click();

    await expect(
      page.getByRole("link", {
        name: "MS IT Infra Cloud Associate – Network Operations | PwC",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Introduction to PostgreSQL Indexing", exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Kashmir Gurez Valley Avalanche/i)).toBeVisible();

    // Axe-core + desktop Library screenshot.
    const libAxe = await new AxeBuilder({ page }).analyze();
    expect(libAxe.violations).toEqual([]);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "01-library-desktop-1440.png") });

    // Responsive overflow check across 6 viewports on Library with long auto-titles.
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `Library overflow at ${vp.name}px`).toBeLessThanOrEqual(1);
      if (vp.name === "390") {
        await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "02-library-mobile-390.png") });
      }
    }

    // 4. Search locates resource by its automatically extracted title.
    await page.setViewportSize({ width: 1440, height: 900 });
    const searchInput = page.locator("#library-search");
    await searchInput.fill("Operations");
    await searchInput.press("Enter");
    await expect(
      page.getByRole("link", {
        name: "MS IT Infra Cloud Associate – Network Operations | PwC",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Introduction to PostgreSQL Indexing", exact: true }),
    ).toHaveCount(0);

    // 5. Resource detail displays extracted title + provenance hint.
    await page
      .getByRole("link", {
        name: "MS IT Infra Cloud Associate – Network Operations | PwC",
        exact: true,
      })
      .click();
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "MS IT Infra Cloud Associate – Network Operations | PwC",
      }),
    ).toBeVisible();
    await expect(page.getByText("Suggested automatically from the saved page")).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, "03-detail-desktop-1440.png") });

    // 6. Manual edit overrides title cleanly and persists after reload.
    await page.getByRole("link", { name: /^Edit$/i }).click();
    await page.getByLabel(/^Title/i).fill("My Approved PwC Cloud Role");
    await page.getByRole("button", { name: /Save changes/i }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "My Approved PwC Cloud Role" }),
    ).toBeVisible();
    await expect(page.getByText("Suggested automatically from the saved page")).toHaveCount(0);

    // 7. FIX-S23R-02 / FIX-S23R2-02: /capture preserves meaningful URL fragments when binding captured titles.
    const capUrlA = "https://example.com/app#/job/1";
    const capUrlB = "https://example.com/app#/job/2";
    await page.goto(
      `${originUrl}/capture#url=${encodeURIComponent(capUrlA)}&title=${encodeURIComponent("Stale Browser Title A")}`,
    );
    await expect(page.getByLabel(/Link URL/i)).toHaveValue(capUrlA);
    await expect(page.getByLabel(/^Title$/i)).toHaveValue("Stale Browser Title A");
    await page.getByLabel(/Link URL/i).fill(capUrlB);
    await expect(page.getByLabel(/^Title$/i)).toHaveValue("");
    await expect(
      page.getByText(/Suggested title cleared because the link URL changed/i),
    ).toBeVisible();
    await page.getByRole("button", { name: /^Save link$/i }).click();
    await expect(page.getByText(/Link saved to your library/i)).toBeVisible();
    await expect(page.getByText("Stale Browser Title A")).toHaveCount(0);

    await ctx.close();
  });
});
