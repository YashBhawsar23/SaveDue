import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestOwnerDatabaseConfig,
  parseEffectiveConnectionTarget,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { randomUUID } from "node:crypto";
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
const testOwnerConfig = loadTestOwnerDatabaseConfig(process.env, devEnvCheck);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testMigrationUrl);
assertSameTestDatabaseTarget(testDbConfig.connectionString, testOwnerConfig.connectionString);

const APP_URL = "http://127.0.0.1:5173";
const API_URL = "http://127.0.0.1:3001";
const PASSWORD = "CorrectHorse!BatteryStaple99";
const PREFIX = `e2e-s171-${randomUUID().slice(0, 8)}`;
const OWNER_EMAIL = `${PREFIX}-owner@example.invalid`;
const REGULAR_EMAIL = `${PREFIX}-regular@example.invalid`;
const LONG_UNICODE_EMAIL = `über-long-synthetic-${"a".repeat(36)}@example.invalid`;
const SCREENSHOT_DIR = path.resolve("docs/stages/stage-17-1/screenshots");

const dbGuard = createVerifiedTestDbGuard();
let migrationPool: Pool;
let apiProc: ChildProcess | undefined;
let webProc: ChildProcess | undefined;

async function waitForUrl(url: string, timeoutMs = 20_000): Promise<void> {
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

async function signInUi(page: Page, email: string): Promise<void> {
  await page.goto(`${APP_URL}/sign-in`, { waitUntil: "networkidle" });
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/app/);
}

async function registerViaApi(email: string, name: string, verified: boolean): Promise<string> {
  const res = await fetch(`${API_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: APP_URL },
    body: JSON.stringify({ name, email, password: PASSWORD }),
  });
  expect(res.status).toBe(200);
  const row = await migrationPool.query<{ id: string }>(
    "SELECT id FROM app.users WHERE email = $1",
    [email.toLowerCase()],
  );
  const id = row.rows[0]!.id;
  if (verified) {
    await migrationPool.query("UPDATE app.users SET email_verified = true WHERE id = $1", [id]);
  }
  return id;
}

function stopProcess(proc: ChildProcess | undefined): void {
  if (!proc || proc.killed) return;
  try {
    proc.kill("SIGTERM");
  } catch {
    // ignore
  }
}

test.describe("Stage 17.1 — Owner administration real-browser E2E & accessibility", () => {
  test.beforeAll(async () => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const expectedRuntime = parseEffectiveConnectionTarget(testDbConfig.connectionString);
    const expectedMigration = parseEffectiveConnectionTarget(testMigrationUrl);
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () => createDatabasePool(testDbConfig),
      createMigrationPool: () =>
        createDatabasePool({
          ...testConfigWithPool(testDbConfig),
          connectionString: testMigrationUrl,
        }),
      expectedRuntime,
      expectedMigration,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
      keepMigrationPool: true,
    });
    migrationPool = acquired.migrationPool!;

    // Start web dev/preview server & temporary API (first without owner enabled to seed owner user ID)
    const secret = process.env.BETTER_AUTH_SECRET || "e2e-stage17-1-secret-0123456789abcdef012345";
    const apiEnvBase: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: testDbConfig.connectionString,
      DATABASE_OWNER_URL: testOwnerConfig.connectionString,
      BETTER_AUTH_SECRET: secret,
      EMAIL_TRANSPORT: "memory",
      APP_PUBLIC_ORIGIN: APP_URL,
      API_PUBLIC_ORIGIN: APP_URL,
      API_HOST: "127.0.0.1",
      API_PORT: "3001",
    };

    // Start API briefly to create synthetic accounts, then restart with exact OWNER_USER_ID
    apiProc = spawn(process.execPath, ["apps/api/dist/index.js"], {
      env: { ...apiEnvBase, OWNER_ADMIN_ENABLED: "false" },
      stdio: "pipe",
    });
    await waitForUrl(`${API_URL}/health`);

    await migrationPool.query("DELETE FROM app.rate_limits");
    const ownerId = await registerViaApi(OWNER_EMAIL, "Owner E2E", true);
    await registerViaApi(REGULAR_EMAIL, "Regular E2E", true);
    await migrationPool.query(
      "INSERT INTO app.users (id, name, email, email_verified) VALUES ($1, $2, $3, false)",
      [`${PREFIX}-unicode`, "Unicode Synth", LONG_UNICODE_EMAIL.toLowerCase()],
    );

    // Restart API with OWNER_ADMIN_ENABLED=true bound to the exact newly created synthetic OWNER_USER_ID
    stopProcess(apiProc);
    await new Promise((r) => setTimeout(r, 400));

    apiProc = spawn(process.execPath, ["apps/api/dist/index.js"], {
      env: {
        ...apiEnvBase,
        OWNER_ADMIN_ENABLED: "true",
        OWNER_USER_ID: ownerId,
        OWNER_EXPECTED_EMAIL: OWNER_EMAIL,
      },
      stdio: "pipe",
    });
    await waitForUrl(`${API_URL}/ready`);

    webProc = spawn(
      process.execPath,
      [
        "node_modules/vite/bin/vite.js",
        "preview",
        "apps/web",
        "--host",
        "127.0.0.1",
        "--port",
        "5173",
        "--strictPort",
      ],
      { env: { ...process.env }, stdio: "pipe" },
    );
    await waitForUrl(APP_URL);
  });

  test.afterAll(async () => {
    stopProcess(webProc);
    stopProcess(apiProc);
    await dbGuard.cleanup({
      destructiveCleanup: async () => {
        await migrationPool.query("DELETE FROM app.users WHERE email LIKE $1", [`${PREFIX}%`]);
        await migrationPool.query("DELETE FROM app.users WHERE email = $1", [
          LONG_UNICODE_EMAIL.toLowerCase(),
        ]);
        await migrationPool.query("DELETE FROM app.rate_limits");
      },
    });
  });

  test("owner can view metrics and directory across desktop and 320px mobile with zero axe violations", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInUi(page, OWNER_EMAIL);

    const ownerLink = page.getByRole("link", { name: "Owner" });
    await expect(ownerLink).toBeVisible();
    await ownerLink.click();
    await expect(page.getByRole("heading", { name: "Owner overview" })).toBeVisible();
    await expect(page.getByText(LONG_UNICODE_EMAIL).first()).toBeVisible();
    await expect(page.getByText(REGULAR_EMAIL).first()).toBeVisible();

    const desktopAxe = await new AxeBuilder({ page }).analyze();
    expect(desktopAxe.violations).toEqual([]);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "owner-overview-desktop.png"),
      fullPage: true,
    });

    // Mobile 320px check: zero horizontal overflow and clean stacked card layout
    await page.setViewportSize({ width: 320, height: 740 });
    await page.waitForTimeout(150);
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasHorizontalOverflow).toBe(false);
    const mobileAxe = await new AxeBuilder({ page }).analyze();
    expect(mobileAxe.violations).toEqual([]);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "owner-overview-mobile-320.png"),
      fullPage: true,
    });
  });

  test("ordinary user does not see Owner nav link and is denied on direct /app/owner navigation", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInUi(page, REGULAR_EMAIL);

    await expect(page.getByRole("link", { name: "Owner" })).toHaveCount(0);
    await page.goto(`${APP_URL}/app/owner`, { waitUntil: "networkidle" });
    await expect(page.getByText("Owner access unavailable")).toBeVisible();
    await expect(page.getByText(OWNER_EMAIL)).toHaveCount(0);
  });
});

function testConfigWithPool(cfg: ReturnType<typeof loadTestDatabaseConfig>) {
  return { ...cfg, poolMax: 2 };
}
