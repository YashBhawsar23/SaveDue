import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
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
import { expect, test, type Page } from "@playwright/test";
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
const SCREENSHOTS_DIR = path.resolve("docs/stages/stage-16/screenshots");
const TEST_PASS = "Stage16_E2E_Pass_#160";

const dbGuard = createVerifiedTestDbGuard();
let dbPool: Pool;
let migPool: Pool;
let apiProc: ChildProcess | undefined;
let webProc: ChildProcess | undefined;
let outboxDir: string | undefined;
const createdUserIds: string[] = [];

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

async function expectNoSeriousAxe(page: Page, context: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    serious.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
    `Axe violations on ${context}`,
  ).toEqual([]);
}

test.describe("Stage 16-R — RelatedResourcesPanel E2E, 320px responsiveness, Unicode/long hosts, archive refresh & axe", () => {
  test.setTimeout(90_000);

  test.beforeAll(async () => {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "savedue-s16-e2e-"));

    const expectedRuntime = parseEffectiveConnectionTarget(testDbConfig.connectionString);
    const expectedMigration = parseEffectiveConnectionTarget(testMigrationUrl);

    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () => createDatabasePool(testDbConfig),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl, poolMax: 2 },
          { applicationName: "saved-resources-e2e-s16-mig" },
        ),
      expectedRuntime,
      expectedMigration,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
      keepMigrationPool: true,
    });
    dbPool = acquired.runtimePool;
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
        : "playwright_stage16_secret_value_0123456789abcdef";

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
        AUTH_RATE_LIMIT_SIGN_IN_MAX: "100",
        AUTH_RATE_LIMIT_REGISTER_MAX: "100",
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
        if (createdUserIds.length > 0) {
          dbGuard.assertVerified();
          await migPool.query("DELETE FROM app.users WHERE id = ANY($1::text[])", [createdUserIds]);
        }
      },
    });
  });

  test("renders related links cleanly on desktop and 320px mobile with long Unicode title, badges, navigation, archive refresh & axe", async ({
    page,
  }) => {
    const email = `s16-e2e-${randomUUID().slice(0, 8)}@example.invalid`;
    const reg = await page.request.post(`${API_URL}/api/auth/sign-up/email`, {
      headers: { origin: APP_URL, "content-type": "application/json" },
      data: { name: "Alice S16", email, password: TEST_PASS },
    });
    expect(reg.status()).toBe(200);
    dbGuard.assertVerified();
    const userRes = await migPool.query<{ id: string }>(
      "UPDATE app.users SET email_verified = true WHERE lower(email) = lower($1) RETURNING id",
      [email],
    );
    const userId = userRes.rows[0]!.id;
    createdUserIds.push(userId);

    const longHost = `${"w".repeat(38)}.example`;
    const longUnicodeTitle = `PostgreSQL Indexing 📚日本語 — SuperLongUnbreakableToken_${"x".repeat(32)}`;
    const ids = await withUserTransaction(dbPool, userId, async (tx) => {
      const cat = await tx.query<{ id: string }>(
        "INSERT INTO app.categories (user_id, name, normalised_name) VALUES ($1, $2, lower($2)) RETURNING id",
        [userId, "Databases"],
      );
      const tag1 = await tx.query<{ id: string }>(
        "INSERT INTO app.tags (user_id, name, normalised_name) VALUES ($1, $2, lower($2)) RETURNING id",
        [userId, "postgres"],
      );
      const tag2 = await tx.query<{ id: string }>(
        "INSERT INTO app.tags (user_id, name, normalised_name) VALUES ($1, $2, lower($2)) RETURNING id",
        [userId, "indexing"],
      );

      const srcId = randomUUID();
      const relId = randomUUID();
      await tx.query(
        `INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title, user_description, category_id)
         VALUES ($1, $2, $3, $3, $4, $5, $6)`,
        [
          srcId,
          userId,
          `https://${longHost}/indexing-basics`,
          "PostgreSQL Indexing Guide",
          "B-tree and GIN index tuning",
          cat.rows[0]!.id,
        ],
      );
      await tx.query(
        `INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title, user_description, category_id)
         VALUES ($1, $2, $3, $3, $4, $5, $6)`,
        [
          relId,
          userId,
          `https://${longHost}/query-tuning`,
          longUnicodeTitle,
          "Indexing and query tuning guide",
          cat.rows[0]!.id,
        ],
      );
      for (const rid of [srcId, relId]) {
        for (const tid of [tag1.rows[0]!.id, tag2.rows[0]!.id]) {
          await tx.query(
            "INSERT INTO app.resource_tags (user_id, resource_id, tag_id) VALUES ($1, $2, $3)",
            [userId, rid, tid],
          );
        }
      }
      return { srcId, relId };
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${APP_URL}/sign-in`);
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(TEST_PASS);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/app\/dashboard/);

    await page.goto(`${APP_URL}/app/resources/${ids.srcId}`);
    const panel = page.getByRole("region", { name: "Related in your library" });
    await expect(panel).toBeVisible();
    await expect(panel.getByText(/no external AI/i)).toBeVisible();
    const relLink = panel.getByRole("link", { name: longUnicodeTitle });
    await expect(relLink).toBeVisible();
    await expect(panel.getByText("2 shared tags")).toBeVisible();
    await expect(panel.getByText("Same category")).toBeVisible();
    await expect(panel.getByText("Same site")).toBeVisible();

    await expectNoSeriousAxe(page, "stage16-detail-desktop");
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "01-desktop-related-resources.png"),
      fullPage: false,
    });

    // 320px mobile overflow check & screenshot
    await page.setViewportSize({ width: 320, height: 740 });
    await panel.scrollIntoViewIfNeeded();
    const overflow320 = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflow320, "Horizontal overflow at 320px with long Unicode related link").toBe(false);
    await expectNoSeriousAxe(page, "stage16-detail-320px");
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, "02-mobile-320-related-resources.png"),
      fullPage: false,
    });

    // Mark the live SPA document so we prove the return navigation does NOT trigger a full reload.
    await page.evaluate(() => {
      (window as unknown as { __s16SpaAlive?: boolean }).__s16SpaAlive = true;
    });

    // Click related resource -> navigates client-side to its detail page, archive it,
    // then return via browser history WITHOUT reloading the SPA and verify cached suggestion disappears.
    await page.setViewportSize({ width: 1280, height: 800 });
    await relLink.focus();
    await expect(relLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/app/resources/${ids.relId}$`));

    await page.getByRole("button", { name: "Archive" }).click();
    await expect(page.getByText("Link archived.")).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/app/resources/${ids.srcId}$`));
    const spaStayedAlive = await page.evaluate(
      () => (window as unknown as { __s16SpaAlive?: boolean }).__s16SpaAlive === true,
    );
    expect(spaStayedAlive, "Expected client-side history return without full page reload").toBe(
      true,
    );
    await expect(
      page
        .getByRole("region", { name: "Related in your library" })
        .getByText(/No closely related active links found yet/i),
    ).toBeVisible();

    // Restore via client-side navigation and verify the suggestion reappears cleanly.
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`/app/resources/${ids.relId}$`));
    await page.getByRole("button", { name: "Restore" }).click();
    await expect(page.getByText("Link restored.")).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/app/resources/${ids.srcId}$`));
    await expect(
      page
        .getByRole("region", { name: "Related in your library" })
        .getByRole("link", { name: longUnicodeTitle }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as unknown as { __s16SpaAlive?: boolean }).__s16SpaAlive === true,
      ),
      "Expected SPA to remain alive through archive + restore round-trip",
    ).toBe(true);
  });
});
