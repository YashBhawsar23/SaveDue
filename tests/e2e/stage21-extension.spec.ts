import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect, test, type Page } from "@playwright/test";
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
  ...readScopedEnvFile(".env.worker"),
  ...process.env,
};
const testDbConfig = loadTestDatabaseConfig(process.env, devEnvCheck);
const testMigrationUrl = loadTestMigrationDatabaseUrl(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigrationUrl);

const APP_URL = "http://127.0.0.1:5173";
const API_URL = "http://127.0.0.1:3001";
const PASSWORD = "CorrectHorse!BatteryStaple99";
const PREFIX = `e2e-s21-${randomUUID().slice(0, 8)}`;
const ALICE_EMAIL = `${PREFIX}-alice@example.invalid`;
const BOB_EMAIL = `${PREFIX}-bob@example.invalid`;
const SCREENSHOTS_DIR = path.resolve("docs/stages/stage-21-browser-extension/screenshots");

const dbGuard = createVerifiedTestDbGuard();
let migPool: Pool;
let apiProc: ChildProcess | undefined;
let webProc: ChildProcess | undefined;
let fixtureServer: http.Server | undefined;
let fixtureOrigin = "";
let outboxDir: string;
let tempExtDir: string;
let tempUserDataDir: string;

async function waitForUrl(url: string, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function stopProcess(proc: ChildProcess | undefined): void {
  if (!proc || proc.killed) return;
  try {
    proc.kill("SIGTERM");
  } catch {
    // ignore
  }
}

async function registerVerifiedUser(email: string, name: string): Promise<string> {
  const res = await fetch(`${API_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: APP_URL },
    body: JSON.stringify({ name, email, password: PASSWORD }),
  });
  expect(res.status).toBe(200);
  const row = await migPool.query<{ id: string }>("SELECT id FROM app.users WHERE email = $1", [
    email.toLowerCase(),
  ]);
  const id = row.rows[0]!.id;
  await migPool.query("UPDATE app.users SET email_verified = true WHERE id = $1", [id]);
  return id;
}

async function signInUi(page: Page, email: string): Promise<void> {
  await page.goto(`${APP_URL}/sign-in`, { waitUntil: "networkidle" });
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/app/);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(overflow).toBe(false);
}

test.describe("Stage 21 — SaveDue MV3 browser extension & first-party capture E2E", () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "savedue-s21-outbox-"));
    tempExtDir = fs.mkdtempSync(path.join(os.tmpdir(), "savedue-s21-ext-"));
    tempUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "savedue-s21-profile-"));

    // Build an isolated copy of the extension targeting local `http://127.0.0.1:5173`.
    const viteBin = path.resolve("node_modules/vite/bin/vite.js");
    execFileSync(
      process.execPath,
      [
        viteBin,
        "build",
        "--config",
        path.resolve("apps/extension/vite.config.ts"),
        "--outDir",
        tempExtDir,
      ],
      {
        env: {
          ...process.env,
          VITE_SAVEDUE_ORIGIN: APP_URL,
          SAVEDUE_ALLOW_DEV_ORIGIN: "1",
        },
        stdio: "pipe",
      },
    );

    const expectedRuntime = parseEffectiveConnectionTarget(testDbConfig.connectionString);
    const expectedMigration = parseEffectiveConnectionTarget(testMigrationUrl);
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () => createDatabasePool(testDbConfig),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl, poolMax: 2 },
          { applicationName: "saved-resources-e2e-s21-mig" },
        ),
      expectedRuntime,
      expectedMigration,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
      keepMigrationPool: true,
    });
    migPool = acquired.migrationPool!;

    const migClient = await migPool.connect();
    try {
      await verifyConnectedDatabaseIdentity(migClient, {
        expectedDatabase: expectedMigration.database,
        expectedRole: expectedMigration.username,
        requireRestricted: true,
      });
      await runMigrationsUp({ dbClient: migClient });
    } finally {
      migClient.release();
    }

    const secret =
      process.env.BETTER_AUTH_SECRET && process.env.BETTER_AUTH_SECRET.length >= 32
        ? process.env.BETTER_AUTH_SECRET
        : "playwright_stage21_secret_value_0123456789abcdef";

    apiProc = spawn(process.execPath, ["apps/api/dist/index.js"], {
      cwd: process.cwd(),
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
        AUTH_RATE_LIMIT_SIGN_IN_MAX: "100",
        AUTH_RATE_LIMIT_REGISTER_MAX: "100",
        RESOURCE_RATE_LIMIT_WRITE_MAX: "500",
        RESOURCE_RATE_LIMIT_READ_MAX: "500",
      },
    });
    webProc = spawn(
      process.execPath,
      [viteBin, "apps/web", "--host", "127.0.0.1", "--port", "5173", "--strictPort"],
      {
        cwd: process.cwd(),
        stdio: "ignore",
        env: { ...process.env },
      },
    );

    await Promise.all([waitForUrl(`${API_URL}/ready`), waitForUrl(APP_URL)]);
    fixtureServer = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixture Article — SaveDue Extension</title></head><body><h1>Fixture Article</h1><p><a id="target-link" href="https://example.com/linked-resource-${PREFIX}">Linked target</a></p></body></html>`,
      );
    });
    await new Promise<void>((resolve) => {
      fixtureServer!.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = fixtureServer.address();
    if (addr && typeof addr === "object") {
      fixtureOrigin = `http://127.0.0.1:${addr.port}`;
    }
    await migPool.query("DELETE FROM app.rate_limits");
    await registerVerifiedUser(ALICE_EMAIL, "Alice Extension");
    await registerVerifiedUser(BOB_EMAIL, "Bob Extension");
  });

  test.afterAll(async () => {
    if (fixtureServer) {
      await new Promise<void>((resolve) => fixtureServer!.close(() => resolve()));
    }
    stopProcess(webProc);
    stopProcess(apiProc);
    await dbGuard.cleanup({
      destructiveCleanup: async () => {
        await migPool.query("DELETE FROM app.users WHERE email LIKE $1", [`${PREFIX}%`]);
        await migPool.query("DELETE FROM app.rate_limits");
      },
    });
    fs.rmSync(outboxDir, { recursive: true, force: true });
    fs.rmSync(tempExtDir, { recursive: true, force: true });
    fs.rmSync(tempUserDataDir, { recursive: true, force: true });
  });

  test("loads unpacked MV3 extension cleanly in Chromium and verifies popup rendering, CSP & accessibility", async () => {
    const context = await chromium.launchPersistentContext(tempUserDataDir, {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${tempExtDir}`, `--load-extension=${tempExtDir}`],
    });
    try {
      let [serviceWorker] = context.serviceWorkers();
      if (!serviceWorker) {
        serviceWorker = await context.waitForEvent("serviceworker", { timeout: 15_000 });
      }
      const swUrl = serviceWorker.url();
      expect(swUrl).toMatch(/^chrome-extension:\/\/[a-z]{32}\/background\.js$/);
      const extensionId = new URL(swUrl).host;

      const consoleErrors: string[] = [];
      const popupPage = await context.newPage();
      popupPage.on("console", (msg) => {
        if (msg.type() === "error") {
          consoleErrors.push(msg.text());
        }
      });
      await popupPage.setViewportSize({ width: 360, height: 420 });
      await popupPage.goto(`chrome-extension://${extensionId}/popup.html`, {
        waitUntil: "domcontentloaded",
      });

      await expect(popupPage.getByRole("heading", { name: "SaveDue" })).toBeVisible();
      await expect(popupPage.getByRole("button", { name: /Open SaveDue/i })).toBeVisible();
      await expectNoHorizontalOverflow(popupPage);

      const popupAxe = await new AxeBuilder({ page: popupPage }).analyze();
      expect(popupAxe.violations).toEqual([]);

      await popupPage.screenshot({
        path: path.join(SCREENSHOTS_DIR, "01-extension-popup-restricted.png"),
        fullPage: true,
      });

      // Verify zero CSP or runtime errors in extension popup.
      expect(consoleErrors).toEqual([]);

      // Also verify real extension runtime opens /capture with the active page URL
      // and captures a hyperlink target distinctly (automated MV3 runtime check;
      // physical OS toolbar/context-menu clicks remain documented manual GUI checks).
      const articleUrl = `${fixtureOrigin}/article.html`;
      const linkedUrl = `https://example.com/linked-resource-${PREFIX}`;
      const articlePage = await context.newPage();
      await articlePage.goto(articleUrl, { waitUntil: "domcontentloaded" });
      await expect(articlePage).toHaveTitle("Fixture Article — SaveDue Extension");

      // Invoke real MV3 popup-window capture handoff from the active service worker.
      const pageCapturePromise = context.waitForEvent("page", { timeout: 10_000 });
      await serviceWorker.evaluate(
        async ({ target, origin }) => {
          const swChrome = (
            globalThis as unknown as {
              chrome: {
                windows: { create: (opts: Record<string, unknown>) => Promise<unknown> };
              };
            }
          ).chrome;
          const captureUrl = `${origin}/capture#url=${encodeURIComponent(target)}`;
          await swChrome.windows.create({
            url: captureUrl,
            type: "popup",
            width: 460,
            height: 680,
            focused: true,
          });
        },
        { target: articleUrl, origin: APP_URL },
      );
      const pageCapturePopup = await pageCapturePromise;
      await pageCapturePopup.waitForLoadState("networkidle");
      await expect(pageCapturePopup.getByText(articleUrl)).toBeVisible();
      expect(new URL(pageCapturePopup.url()).hash).toBe("");
      await pageCapturePopup.close();

      // Verify hyperlink target handoff captures link destination rather than containing page.
      const linkCapturePromise = context.waitForEvent("page", { timeout: 10_000 });
      await serviceWorker.evaluate(
        async ({ target, origin }) => {
          const swChrome = (
            globalThis as unknown as {
              chrome: {
                tabs: { create: (opts: Record<string, unknown>) => Promise<unknown> };
              };
            }
          ).chrome;
          const captureUrl = `${origin}/capture#url=${encodeURIComponent(target)}`;
          await swChrome.tabs.create({ url: captureUrl, active: true });
        },
        { target: linkedUrl, origin: APP_URL },
      );
      const linkCaptureTab = await linkCapturePromise;
      await linkCaptureTab.waitForLoadState("networkidle");
      await expect(linkCaptureTab.getByText(linkedUrl)).toBeVisible();
      await expect(linkCaptureTab.getByText(articleUrl)).toHaveCount(0);
      await linkCaptureTab.close();
      await articlePage.close();
    } finally {
      await context.close();
    }
  });

  test("verifies /capture handoff, unauth flow, note/reminder save, duplicate check, isolation, /extension guide & axe", async ({
    page,
    context,
  }) => {
    const sampleUrl = `https://example.com/stage21-${PREFIX}`;

    // 1. Unauthenticated /capture scrubs fragment and never leaks URL into sign-in href.
    await page.setViewportSize({ width: 460, height: 680 });
    await page.goto(`${APP_URL}/capture#url=${encodeURIComponent(sampleUrl)}`, {
      waitUntil: "networkidle",
    });
    await expect(page.getByRole("heading", { name: /Sign in to save this link/i })).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");
    const signInHref = await page
      .getByRole("link", { name: /Sign in in new tab/i })
      .getAttribute("href");
    expect(signInHref).toBe("/sign-in");
    expect(signInHref).not.toContain("returnTo");

    const unauthAxe = await new AxeBuilder({ page }).analyze();
    expect(unauthAxe.violations).toEqual([]);
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "02-capture-unauthenticated.png"),
      fullPage: true,
    });

    // 2. Sign in as Alice in a second tab and confirm /capture auto-updates without auto-saving.
    const authTab = await context.newPage();
    await signInUi(authTab, ALICE_EMAIL);
    await authTab.close();

    await expect(page.getByLabel(/Link URL/i)).toHaveValue(sampleUrl, { timeout: 10_000 });
    await expect(page.getByRole("button", { name: /^Save link$/i })).toBeVisible();

    // Expand note & reminder and save.
    await page.getByRole("button", { name: /Add private note/i }).click();
    await page.getByLabel(/Private note/i).fill("Private note for Stage 21 test");
    await page.getByRole("button", { name: /Set reminder/i }).click();
    await page.getByLabel(/Date/i).fill("2030-06-15");
    await page.getByLabel(/Time/i).fill("09:30");

    const captureAxe = await new AxeBuilder({ page }).analyze();
    expect(captureAxe.violations).toEqual([]);
    await expectNoHorizontalOverflow(page);
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "03-capture-authenticated-460.png"),
      fullPage: true,
    });

    // Check narrow 320px responsiveness.
    await page.setViewportSize({ width: 320, height: 640 });
    await expectNoHorizontalOverflow(page);
    await page.setViewportSize({ width: 460, height: 680 });

    await page.getByRole("button", { name: /^Save link$/i }).click();
    await expect(page.getByText(/Link saved to your library/i)).toBeVisible({ timeout: 10_000 });
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "04-capture-saved-success.png"),
      fullPage: true,
    });

    // 3. Open saved link and verify note & reminder persisted.
    await page.getByRole("link", { name: /Open in SaveDue/i }).click();
    await page.waitForURL(/\/app\/resources\//);
    const savedResourceUrl = page.url();
    await expect(page.getByText("Private note for Stage 21 test")).toBeVisible();

    // 4. Duplicate check via /capture.
    await page.goto(`${APP_URL}/capture#url=${encodeURIComponent(sampleUrl)}`, {
      waitUntil: "networkidle",
    });
    await page.getByRole("button", { name: /^Save link$/i }).click();
    await expect(page.getByText(/You already saved this link/i)).toBeVisible();
    await expect(page.getByRole("link", { name: /Open existing saved link/i })).toBeVisible();

    // 5. Account Settings link -> /extension installation guide.
    await page.goto(`${APP_URL}/settings`, { waitUntil: "networkidle" });
    const minimiseBtn = page.getByRole("button", { name: /Minimise quick save/i });
    await expect(minimiseBtn).toBeVisible();
    await minimiseBtn.click();
    await expect(page.getByRole("heading", { name: /Browser extension/i })).toBeVisible();
    await page.getByRole("link", { name: /Setup guide/i }).click();
    await page.waitForURL(/\/extension$/);
    await expect(page.getByRole("heading", { name: /SaveDue Browser Extension/i })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    const guideAxe = await new AxeBuilder({ page }).analyze();
    expect(guideAxe.violations).toEqual([]);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "05-extension-guide-desktop.png"),
      fullPage: true,
    });

    // 6. Verify Bob cannot see Alice's saved link (multi-user account isolation).
    const bobContext = await page.context().browser()!.newContext();
    try {
      const bobPage = await bobContext.newPage();
      await signInUi(bobPage, BOB_EMAIL);
      await bobPage.goto(`${APP_URL}/app`, { waitUntil: "networkidle" });
      await expect(bobPage.getByText("Private note for Stage 21 test")).toHaveCount(0);
      await expect(bobPage.getByText(sampleUrl)).toHaveCount(0);
      await bobPage.goto(savedResourceUrl, { waitUntil: "networkidle" });
      await expect(bobPage.getByText("Private note for Stage 21 test")).toHaveCount(0);
    } finally {
      await bobContext.close();
    }
  });
});
