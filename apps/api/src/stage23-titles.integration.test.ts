import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import { EXTRACTION_JOB_TYPE } from "@saved-resources/shared/extraction";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVerifiedTestDbGuard } from "../../../tests/support/verified-test-db.js";
import {
  assertSameTestDatabaseTarget,
  beginExtractionAttempt,
  claimJobs,
  closeDatabasePool,
  completeJobSucceeded,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
  parseEffectiveConnectionTarget,
  persistExtractionResult,
  runMigrationsUp,
  verifyConnectedDatabaseIdentity,
} from "@saved-resources/database";
import { loadWorkerConfig } from "../../worker/src/config.js";
import { runWorkerBatch } from "../../worker/src/engine.js";
import { createExtractionHandler } from "../../worker/src/extraction/handler.js";
import { extractDocument } from "../../worker/src/extraction/parser-worker.js";
import type { SecureFetchResult } from "../../worker/src/extraction/fetcher.js";
import { createWorkerLogger } from "../../worker/src/logger.js";
import { createJobHandlerRegistry } from "../../worker/src/registry.js";
import { buildApp } from "./app.js";
import { loadApiConfig } from "./config.js";
import { createEmailAdapter } from "./email.js";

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
const expectedMig = parseEffectiveConnectionTarget(testMigrationUrl);
const expectedWorker = parseEffectiveConnectionTarget(testWorkerConfig.connectionString);

const ORIGIN = "http://127.0.0.1:5173";
const PASS_A = "Stage23_Pass_Alpha_#2301";
const PASS_B = "Stage23_Pass_Beta_#2302";

describe("Stage 23 — API summaries, effective title search, sorting, pagination & lifecycle (PostgreSQL)", () => {
  let pool: Pool;
  let workerPool: Pool;
  let app: FastifyInstance;
  const dbGuard = createVerifiedTestDbGuard();
  const capturedEmails: Array<{ to: string; actionUrl?: string | undefined }> = [];

  const clearData = async () => {
    dbGuard.assertVerified();
    await pool.query("DELETE FROM app.users WHERE email LIKE 's23-%@example.invalid'");
  };

  const getSetCookie = (res: { headers: Record<string, unknown> }): string => {
    const raw = res.headers["set-cookie"];
    if (Array.isArray(raw)) return raw.map((c) => String(c).split(";")[0]).join("; ");
    return raw ? (String(raw).split(";")[0] ?? "") : "";
  };

  async function registerVerifySignIn(name: string, email: string, password: string) {
    const signUp = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: ORIGIN },
      payload: { name, email, password, callbackURL: "/verify-email?verified=true" },
    });
    expect(signUp.statusCode).toBe(200);
    const verifyMsg = [...capturedEmails].reverse().find((m) => m.to === email);
    const token = new URL(verifyMsg!.actionUrl!).searchParams.get("token");
    await app.inject({
      method: "GET",
      url: `/api/auth/verify-email?token=${encodeURIComponent(token!)}`,
    });
    const signIn = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: ORIGIN },
      payload: { email, password },
    });
    expect(signIn.statusCode).toBe(200);
    const cookie = getSetCookie(signIn);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    return { cookie, userId: me.json<{ user: { id: string } }>().user.id };
  }

  function makeWorkerCfg(workerId: string) {
    return loadWorkerConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      WORKER_ID: workerId,
      WORKER_CONCURRENCY: "1",
      WORKER_BATCH_SIZE: "5",
      WORKER_LEASE_DURATION_MS: "10000",
      WORKER_HEARTBEAT_INTERVAL_MS: "2500",
      WORKER_HANDLER_TIMEOUT_MS: "8000",
      WORKER_BATCH_BUDGET_MS: "20000",
      WORKER_SHUTDOWN_GRACE_MS: "2000",
      WORKER_RETRY_BASE_DELAY_MS: "100",
      WORKER_RETRY_MAX_DELAY_MS: "500",
      WORKER_RETRY_JITTER_RATIO: "0",
    });
  }

  beforeAll(async () => {
    const acquired = await dbGuard.verifyAndAcquire({
      createRuntimePool: () =>
        createDatabasePool(testDbConfig, { applicationName: "sr-s23-api-test" }),
      createMigrationPool: () =>
        createDatabasePool(
          { ...testDbConfig, connectionString: testMigrationUrl },
          { applicationName: "sr-s23-mig-test" },
        ),
      expectedRuntime,
      expectedMigration: expectedMig,
      verifyIdentity: verifyConnectedDatabaseIdentity,
      closePool: closeDatabasePool,
    });
    pool = acquired.runtimePool;
    await runMigrationsUp({ databaseUrl: testMigrationUrl });

    workerPool = createDatabasePool(testWorkerConfig, { applicationName: "sr-s23-worker-test" });
    await verifyConnectedDatabaseIdentity(workerPool, {
      expectedDatabase: expectedWorker.database,
      expectedRole: expectedWorker.username,
      requireRestricted: true,
    });

    const apiConfig = loadApiConfig({
      NODE_ENV: "test",
      API_HOST: "127.0.0.1",
      API_PORT: "3001",
      LOG_LEVEL: "silent",
      DATABASE_URL: testDbConfig.connectionString,
      API_DOCS_ENABLED: "false",
      SERVE_STATIC_WEB: "false",
      EMAIL_TRANSPORT: "memory",
      APP_PUBLIC_ORIGIN: ORIGIN,
      API_PUBLIC_ORIGIN: ORIGIN,
      BETTER_AUTH_SECRET: "stage23-integration-secret-0123456789abcdefghijklmnopqrstuvwxyz",
      AUTH_RATE_LIMIT_ENABLED: "false",
      RESOURCE_RATE_LIMIT_WRITE_MAX: "200",
      RESOURCE_RATE_LIMIT_READ_MAX: "200",
    });
    const baseEmail = createEmailAdapter({ nodeEnv: "test", mode: "memory" });
    app = await buildApp(apiConfig, {
      databasePool: pool,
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
    await clearData();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (workerPool) await closeDatabasePool(workerPool);
    if (pool) {
      await clearData();
      await closeDatabasePool(pool);
    }
  });

  it("exposes extraction.title on summaries, searches/sorts/paginates on effective title, isolates accounts, protects manual edits, and clears stale titles on URL change", async () => {
    const userA = await registerVerifySignIn("Alice", "s23-alice@example.invalid", PASS_A);
    const userB = await registerVerifySignIn("Bob", "s23-bob@example.invalid", PASS_B);

    const urlAlpha = "https://jobs-example.invalid/global/en/job/1/alpha-cloud-role";
    const urlBeta = "https://news-example.invalid/story/beta-avalanche-rescue";
    const urlManual = "https://docs-example.invalid/guides/zeta-manual-reference";

    const createRes = async (cookie: string, url: string, title?: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/resources",
        headers: { origin: ORIGIN, cookie },
        payload: title ? { url, title } : { url },
      });
      expect(res.statusCode).toBe(201);
      return res.json<{ id: string; version: number; title: string | null }>();
    };

    const rAlpha = await createRes(userA.cookie, urlAlpha);
    const rBeta = await createRes(userA.cookie, urlBeta);
    const rManual = await createRes(userA.cookie, urlManual, "Charlie Manual Override");
    const rBob = await createRes(userB.cookie, "https://private-example.invalid/bob-secret-doc");

    const fixtures = new Map<string, string>([
      [
        urlAlpha,
        `<html><head><title>Example</title><script type="application/ld+json">{"@type":"JobPosting","title":"Alpha Cloud Architect","hiringOrganization":{"name":"Acme"}}</script></head><body><main><h1>Alpha Cloud Architect</h1><p>Cloud infrastructure architecture and distributed network operations role for enterprise reliability engineering.</p></main></body></html>`,
      ],
      [
        urlBeta,
        `<html><head><title>News</title><meta property="og:title" content="Bravo Avalanche Rescue Story" /></head><body><article><h1>Bravo Avalanche Rescue Story</h1><p>Rescue teams pulled a child alive from snow debris six days after an avalanche struck the mountain valley.</p></article></body></html>`,
      ],
      [
        urlManual,
        `<html><head><title>Zeta Unrelated Extracted Title</title></head><body><main><p>Reference documentation covering configuration details and safe manual title preservation during background extraction.</p></main></body></html>`,
      ],
      [
        "https://private-example.invalid/bob-secret-doc",
        `<html><head><title>Bob Exclusive Secret Blueprint</title></head><body><main><p>Confidential document belonging strictly to Bob and invisible to every other user account.</p></main></body></html>`,
      ],
    ]);

    const registry = createJobHandlerRegistry();
    registry.register(
      EXTRACTION_JOB_TYPE,
      createExtractionHandler({
        pool: workerPool,
        workerId: "s23-test-worker",
        logger: createWorkerLogger("silent"),
        hostPacer: { waitTurn: async () => {} },
        fetchFn: async (targetUrl): Promise<SecureFetchResult> => {
          const html = fixtures.get(targetUrl);
          if (!html) {
            return {
              ok: false,
              code: "HTTP_NOT_FOUND",
              retryable: false,
              httpStatus: 404,
              retryAfterMs: null,
              durationMs: 5,
            };
          }
          return {
            ok: true,
            finalUrl: targetUrl,
            finalHost: new URL(targetUrl).hostname,
            httpStatus: 200,
            contentType: "text/html",
            charset: "utf-8",
            bodyBytes: Buffer.byteLength(html, "utf8"),
            html,
            redirectCount: 0,
            durationMs: 5,
            hadQueryParams: false,
          };
        },
        parseFn: async (html, opts) => ({
          ok: true,
          result: extractDocument({ html, sourceUrl: opts.sourceUrl }),
          durationMs: 5,
        }),
      }),
    );

    await runWorkerBatch({
      pool: workerPool,
      registry,
      config: makeWorkerCfg("s23-test-worker"),
      logger: createWorkerLogger("silent"),
    });

    // 1. Summary API exposes extraction.title directly (zero N+1 detail calls).
    const listAsc = await app.inject({
      method: "GET",
      url: "/api/resources?sort=title-asc&limit=2",
      headers: { cookie: userA.cookie },
    });
    expect(listAsc.statusCode).toBe(200);
    const page1 = listAsc.json<{
      items: Array<{ id: string; title: string | null; extraction: { title: string | null } }>;
      nextCursor: string | null;
    }>();
    expect(page1.items.map((i) => i.id)).toEqual([rAlpha.id, rBeta.id]);
    expect(page1.items[0]!.title).toBeNull();
    expect(page1.items[0]!.extraction.title).toBe("Alpha Cloud Architect | Acme");
    expect(page1.items[1]!.extraction.title).toBe("Bravo Avalanche Rescue Story");
    expect(page1.nextCursor).toBeTruthy();

    // 2. Cursor pagination on title-asc remains lossless with extracted_title.
    const listAscP2 = await app.inject({
      method: "GET",
      url: `/api/resources?sort=title-asc&limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`,
      headers: { cookie: userA.cookie },
    });
    expect(listAscP2.statusCode).toBe(200);
    const page2 = listAscP2.json<{
      items: Array<{ id: string; title: string | null; extraction: { title: string | null } }>;
    }>();
    expect(page2.items.map((i) => i.id)).toEqual([rManual.id]);
    // Manual title strictly preserved over extracted title.
    expect(page2.items[0]!.title).toBe("Charlie Manual Override");

    // 3. Search matches automatically extracted title AND isolates accounts.
    const searchAlpha = await app.inject({
      method: "GET",
      url: "/api/resources?q=Architect",
      headers: { cookie: userA.cookie },
    });
    expect(searchAlpha.statusCode).toBe(200);
    expect(searchAlpha.json<{ items: Array<{ id: string }> }>().items.map((i) => i.id)).toEqual([
      rAlpha.id,
    ]);

    const searchBob = await app.inject({
      method: "GET",
      url: "/api/resources?q=Blueprint",
      headers: { cookie: userA.cookie },
    });
    expect(searchBob.statusCode).toBe(200);
    expect(searchBob.json<{ items: Array<{ id: string }> }>().items).toEqual([]);
    expect(rBob.id).toBeTruthy();

    // 4. Dashboard snapshot exposes extractedTitle on resource previews.
    const dashRes = await app.inject({
      method: "GET",
      url: "/api/dashboard",
      headers: { cookie: userA.cookie },
    });
    expect(dashRes.statusCode).toBe(200);
    const dash = dashRes.json<{
      recentResources: Array<{ id: string; title: string | null; extractedTitle?: string | null }>;
    }>();
    const dashAlpha = dash.recentResources.find((i) => i.id === rAlpha.id);
    expect(dashAlpha?.extractedTitle).toBe("Alpha Cloud Architect | Acme");

    // 5. URL change invalidates stale extracted_title.
    const urlUpdated = await app.inject({
      method: "PATCH",
      url: `/api/resources/${rAlpha.id}`,
      headers: { origin: ORIGIN, cookie: userA.cookie },
      payload: { expectedVersion: 1, url: "https://changed-example.invalid/new-target" },
    });
    expect(urlUpdated.statusCode).toBe(200);
    expect(urlUpdated.json<{ extraction: { title: string | null } }>().extraction.title).toBeNull();
  });

  it("FIX-S23R-05: preserves good extracted titles across failed/limited/placeholder retries, allows reliable replacement, and blocks stale URL-change writes", async () => {
    const user = await registerVerifySignIn("RetryUser", "s23-retry@example.invalid", PASS_A);
    const targetUrl = "https://jobs-retry.example.invalid/global/cloud-architect";

    const created = await app.inject({
      method: "POST",
      url: "/api/resources",
      headers: { origin: ORIGIN, cookie: user.cookie },
      payload: { url: targetUrl },
    });
    expect(created.statusCode).toBe(201);
    const resourceId = created.json<{ id: string }>().id;

    // Seed an initial good extracted title (claim specifically the job for `resourceId`).
    const claimedJobs = await claimJobs(workerPool, {
      workerId: "s23r-retry-w1",
      batchSize: 10,
      leaseDurationMs: 10_000,
    });
    const job1 = claimedJobs.find((j) => j.resourceId === resourceId);
    expect(job1).toBeTruthy();
    const fence1 = {
      jobId: job1!.id,
      leaseToken: job1!.leaseToken,
      workerId: "s23r-retry-w1",
    };
    const p1 = job1!.payload as { resourceId: string; generation: number };
    expect(
      (await beginExtractionAttempt(workerPool, fence1, p1.resourceId, p1.generation)).status,
    ).toBe("ready");
    expect(
      await persistExtractionResult(workerPool, fence1, p1.resourceId, p1.generation, {
        status: "extracted",
        errorCode: null,
        sourceHost: "jobs-retry.example.invalid",
        httpStatus: 200,
        contentLengthBytes: 1200,
        title: "Senior Cloud Architect | Example Corp",
        description: "Initial good description",
        siteName: "Example Corp",
        language: "en",
        readableText: "Initial good readable text content covering distributed systems design.",
        wordCount: 9,
      }),
    ).toBe(true);

    // Retry with an expired-job placeholder & limited status: title MUST be preserved while metadata updates!
    expect(
      await persistExtractionResult(workerPool, fence1, p1.resourceId, p1.generation, {
        status: "limited",
        errorCode: "LOGIN_WALL_DETECTED",
        sourceHost: "jobs-retry.example.invalid",
        httpStatus: 200,
        contentLengthBytes: 400,
        title: "This job is no longer available",
        description: "Updated limited description",
        siteName: "Example Corp",
        language: "en",
        readableText: null,
        wordCount: 0,
      }),
    ).toBe(true);

    const afterLimited = await app.inject({
      method: "GET",
      url: `/api/resources/${resourceId}`,
      headers: { cookie: user.cookie },
    });
    expect(afterLimited.statusCode).toBe(200);
    expect(
      afterLimited.json<{ extraction: { title: string | null; description: string | null } }>()
        .extraction,
    ).toMatchObject({
      title: "Senior Cloud Architect | Example Corp",
      description: "Updated limited description",
    });

    // Retry with a failed result (empty title): good title MUST still be preserved!
    expect(
      await persistExtractionResult(workerPool, fence1, p1.resourceId, p1.generation, {
        status: "failed",
        errorCode: "HTTP_ACCESS_RESTRICTED",
        sourceHost: "jobs-retry.example.invalid",
        httpStatus: 403,
        contentLengthBytes: null,
        title: null,
        description: null,
        siteName: null,
        language: null,
        readableText: null,
        wordCount: null,
      }),
    ).toBe(true);
    const afterFailed = await app.inject({
      method: "GET",
      url: `/api/resources/${resourceId}`,
      headers: { cookie: user.cookie },
    });
    expect(afterFailed.json<{ extraction: { title: string | null } }>().extraction.title).toBe(
      "Senior Cloud Architect | Example Corp",
    );

    // Retry with a NEW reliable extracted result: MUST replace previous automatic title cleanly!
    expect(
      await persistExtractionResult(workerPool, fence1, p1.resourceId, p1.generation, {
        status: "extracted",
        errorCode: null,
        sourceHost: "jobs-retry.example.invalid",
        httpStatus: 200,
        contentLengthBytes: 1500,
        title: "Principal Cloud Platform Architect | Example Corp",
        description: "Refreshed reliable description",
        siteName: "Example Corp",
        language: "en",
        readableText: "Refreshed reliable readable body content describing platform architecture.",
        wordCount: 8,
      }),
    ).toBe(true);
    const afterImproved = await app.inject({
      method: "GET",
      url: `/api/resources/${resourceId}`,
      headers: { cookie: user.cookie },
    });
    expect(afterImproved.json<{ extraction: { title: string | null } }>().extraction.title).toBe(
      "Principal Cloud Platform Architect | Example Corp",
    );

    // URL change MUST invalidate old extracted title AND reject stale worker writes!
    const changed = await app.inject({
      method: "PATCH",
      url: `/api/resources/${resourceId}`,
      headers: { origin: ORIGIN, cookie: user.cookie },
      payload: { expectedVersion: 1, url: "https://new-host.example.invalid/different-page" },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json<{ extraction: { title: string | null } }>().extraction.title).toBeNull();

    expect(
      await persistExtractionResult(workerPool, fence1, p1.resourceId, p1.generation, {
        status: "extracted",
        errorCode: null,
        sourceHost: "jobs-retry.example.invalid",
        httpStatus: 200,
        contentLengthBytes: 1000,
        title: "Stale Old URL Title Must Not Persist",
        description: null,
        siteName: null,
        language: "en",
        readableText: null,
        wordCount: 0,
      }),
    ).toBe(false);
    await completeJobSucceeded(workerPool, fence1);

    const afterStale = await app.inject({
      method: "GET",
      url: `/api/resources/${resourceId}`,
      headers: { cookie: user.cookie },
    });
    expect(afterStale.json<{ extraction: { title: string | null } }>().extraction.title).toBeNull();
  });
});
