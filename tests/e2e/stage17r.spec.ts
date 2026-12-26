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
  parseEffectiveConnectionTarget,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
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
const WEB_DIST_DIR = path.resolve("apps/web/dist");

const dbGuard = createVerifiedTestDbGuard();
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

async function spaNavigate(page: Page, targetPath: string): Promise<void> {
  await page.evaluate((to) => {
    const nextIdx =
      window.history.state &&
      typeof window.history.state === "object" &&
      typeof (window.history.state as { __srIdx?: unknown }).__srIdx === "number"
        ? (window.history.state as { __srIdx: number }).__srIdx + 1
        : 1;
    window.history.pushState({ __srIdx: nextIdx }, "", to);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, targetPath);
}

test.describe("Stage 17-R — UnsubscribePage real-browser lifecycle & accessibility", () => {
  test.beforeAll(async () => {
    const expectedRuntime = parseEffectiveConnectionTarget(testDbConfig.connectionString);
    const expectedMigration = parseEffectiveConnectionTarget(testMigrationUrl);
    await dbGuard.verifyAndAcquire({
      createRuntimePool: () => createDatabasePool(testDbConfig),
      createMigrationPool: () =>
        createDatabasePool({ ...testDbConfig, connectionString: testMigrationUrl, poolMax: 2 }),
      expectedRuntime,
      expectedMigration,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });

    if (!fs.existsSync(path.join(WEB_DIST_DIR, "index.html"))) {
      throw new Error("apps/web/dist/index.html missing — run npm run build before E2E tests.");
    }

    webProc = spawn(
      process.execPath,
      [
        path.resolve("node_modules/vite/bin/vite.js"),
        "preview",
        "--host",
        "127.0.0.1",
        "--port",
        "5173",
        "--strictPort",
      ],
      {
        cwd: path.resolve("apps/web"),
        env: { ...process.env, NODE_ENV: "production" },
        stdio: "ignore",
      },
    );
    await waitForUrl(APP_URL);
  });

  test.afterAll(async () => {
    await dbGuard.cleanup({
      closeResources: async () => {
        if (webProc && !webProc.killed) {
          webProc.kill("SIGTERM");
          await new Promise((r) => setTimeout(r, 400));
        }
      },
    });
  });

  test("FIX-S17R-05: initial valid link, A -> B race without reload, invalid replacement, back/forward, explicit confirm, history state integrity & axe", async ({
    page,
  }) => {
    const confirmedTokens: string[] = [];
    let releaseTokenA: (() => void) | null = null;
    const tokenAGate = new Promise<void>((resolve) => {
      releaseTokenA = resolve;
    });

    await page.route("**/api/me", async (route) => {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Auth required" } }),
      });
    });

    await page.route("**/api/notifications/unsubscribe*", async (route) => {
      const req = route.request();
      if (req.method() === "GET") {
        const token = new URL(req.url()).searchParams.get("token") ?? "";
        if (token === "token-A-slow") {
          await tokenAGate;
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ valid: false, reason: "expired" }),
          });
          return;
        }
        if (token === "token-B-valid") {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ valid: true }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ valid: false, reason: "invalid" }),
        });
        return;
      }

      if (req.method() === "POST") {
        const body = JSON.parse(req.postData() ?? "{}") as { token?: string };
        if (body.token) confirmedTokens.push(body.token);
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ unsubscribed: true }),
        });
      }
    });

    // 1. Load token A (slow lookup) — URL scrubbed immediately & __srIdx preserved.
    await page.goto(`${APP_URL}/unsubscribe?token=token-A-slow`);
    await expect(page.getByText(/Checking unsubscribe link/i)).toBeVisible();
    expect(new URL(page.url()).search).toBe("");
    const idxA = await page.evaluate(
      () => (window.history.state as { __srIdx?: number } | null)?.__srIdx,
    );
    expect(typeof idxA).toBe("number");

    // 2. Navigate to token B without full reload — URL scrubbed & history index increments.
    await spaNavigate(page, "/unsubscribe?token=token-B-valid");
    await expect(
      page.getByRole("button", { name: /Unsubscribe from reminder emails/i }),
    ).toBeVisible();
    expect(new URL(page.url()).search).toBe("");
    const idxB = await page.evaluate(
      () => (window.history.state as { __srIdx?: number } | null)?.__srIdx,
    );
    expect(idxB).toBe(idxA! + 1);

    // 3. Release obsolete delayed token A response — must NOT overwrite token B UI.
    releaseTokenA?.();
    await page.waitForTimeout(150);
    await expect(
      page.getByRole("button", { name: /Unsubscribe from reminder emails/i }),
    ).toBeVisible();

    // 4. Axe accessibility check on /unsubscribe.
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations, JSON.stringify(axe.violations)).toEqual([]);

    // 5. Explicit confirmation submits strictly token B.
    await page.getByRole("button", { name: /Unsubscribe from reminder emails/i }).click();
    await expect(page.getByText(/Unsubscribed from reminder emails/i)).toBeVisible();
    expect(confirmedTokens).toEqual(["token-B-valid"]);

    // 6. Navigate to missing-token /unsubscribe — resets confirmation & fails closed.
    await spaNavigate(page, "/unsubscribe");
    await expect(page.getByText(/Invalid unsubscribe link/i)).toBeVisible();
    await expect(page.getByText(/Unsubscribed from reminder emails/i)).toHaveCount(0);

    // 7. Browser Back restores previous scrubbed entry without resurrecting token A or B.
    await page.goBack();
    await expect(page.getByText(/Invalid unsubscribe link/i)).toBeVisible();
    expect(new URL(page.url()).search).toBe("");
    const backIdx = await page.evaluate(
      () => (window.history.state as { __srIdx?: number } | null)?.__srIdx,
    );
    expect(backIdx).toBe(idxB);

    // 8. Browser Forward returns to tokenless /unsubscribe entry cleanly.
    await page.goForward();
    await expect(page.getByText(/Invalid unsubscribe link/i)).toBeVisible();
    const fwdIdx = await page.evaluate(
      () => (window.history.state as { __srIdx?: number } | null)?.__srIdx,
    );
    expect(fwdIdx).toBe(idxB! + 1);
  });
});
