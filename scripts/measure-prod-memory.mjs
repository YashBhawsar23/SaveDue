import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import {
  assertSameTestDatabaseTarget,
  closeDatabasePool,
  createDatabasePool,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestWorkerDatabaseConfig,
} from "@saved-resources/database";
import { loadScopedEnvFile, readScopedEnvFile } from "@saved-resources/shared/env";
import {
  assertHttpStatus,
  assertIsolatedTestTarget,
  buildSanitizedChildEnv,
  getFreePort,
  loadDisallowedDevEnv,
  runWithCleanup,
  stopChild,
  waitForHttp,
  withVerifiedClient,
} from "./stage18-verify-utils.mjs";

const REPO_ROOT = process.cwd();
const DEFAULT_OUT_FILE = path.join(
  REPO_ROOT,
  "docs/stages/stage-19/benchmarks/stage19-prod-memory.json",
);

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
}

/**
 * Starts a persistent process-tree RSS sampler emitting JSON samples ~every 100 ms
 * for the given root PIDs (API process + active worker child + descendants).
 * Zero per-sample PowerShell startup overhead on Windows.
 */
function startPersistentTreeSampler(rootPids) {
  const samples = [];
  if (process.platform !== "win32") {
    let stopped = false;
    const loop = (async () => {
      while (!stopped) {
        try {
          const entries = fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d));
          const children = new Map();
          const rssKb = new Map();
          for (const entry of entries) {
            const pid = Number(entry);
            try {
              const stat = fs.readFileSync(`/proc/${pid}/status`, "utf8");
              const ppidM = /^PPid:\s+(\d+)/m.exec(stat);
              const rssM = /^VmRSS:\s+(\d+)\s+kB/m.exec(stat);
              if (rssM) rssKb.set(pid, Number(rssM[1]));
              if (ppidM) {
                const ppid = Number(ppidM[1]);
                if (!children.has(ppid)) children.set(ppid, []);
                children.get(ppid).push(pid);
              }
            } catch {
              // Exited mid-scan.
            }
          }
          const seen = new Set(rootPids.filter((p) => Number.isInteger(p) && p > 0));
          const queue = [...seen];
          while (queue.length > 0) {
            const cur = queue.shift();
            for (const ch of children.get(cur) ?? []) {
              if (!seen.has(ch)) {
                seen.add(ch);
                queue.push(ch);
              }
            }
          }
          let totalKb = 0;
          let count = 0;
          for (const pid of seen) {
            if (rssKb.has(pid)) {
              totalKb += rssKb.get(pid);
              count += 1;
            }
          }
          const rootKb = rssKb.get(rootPids[0]) ?? 0;
          if (totalKb > 0) {
            samples.push({
              totalRssMb: Number((totalKb / 1024).toFixed(2)),
              apiRssMb: Number((rootKb / 1024).toFixed(2)),
              workerRssMb: Number((Math.max(0, totalKb - rootKb) / 1024).toFixed(2)),
              processCount: count,
            });
          }
        } catch {
          // Ignore transient read error.
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    })();
    return {
      samples,
      stop: async () => {
        stopped = true;
        await loop;
      },
    };
  }

  const validRoots = rootPids.filter((p) => Number.isInteger(p) && p > 0);
  const psScript = `
$roots = @(${validRoots.join(",")})
$apiRoot = [int]${validRoots[0]}
while ($true) {
  $all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize -ErrorAction SilentlyContinue
  if ($all) {
    $byParent = @{}
    $wsByPid = @{}
    foreach ($p in $all) {
      $id = [int]$p.ProcessId
      $ppid = [int]$p.ParentProcessId
      $wsByPid[$id] = [double]$p.WorkingSetSize
      if (-not $byParent.ContainsKey($ppid)) { $byParent[$ppid] = New-Object System.Collections.Generic.List[int] }
      $byParent[$ppid].Add($id)
    }
    $seen = New-Object System.Collections.Generic.HashSet[int]
    $queue = New-Object System.Collections.Generic.Queue[int]
    foreach ($r in $roots) {
      $ri = [int]$r
      if ($wsByPid.ContainsKey($ri) -and $seen.Add($ri)) { $queue.Enqueue($ri) }
    }
    while ($queue.Count -gt 0) {
      $cur = $queue.Dequeue()
      if ($byParent.ContainsKey($cur)) {
        foreach ($ch in $byParent[$cur]) {
          if ($seen.Add($ch)) { $queue.Enqueue($ch) }
        }
      }
    }
    $apiWs = if ($wsByPid.ContainsKey($apiRoot)) { $wsByPid[$apiRoot] } else { 0 }
    $totalWs = 0
    $count = 0
    foreach ($id in $seen) {
      if ($wsByPid.ContainsKey($id)) { $totalWs += $wsByPid[$id]; $count++ }
    }
    if ($totalWs -gt 0) {
      [Console]::Out.WriteLine(([pscustomobject]@{ total=$totalWs; api=$apiWs; desc=($totalWs - $apiWs); count=$count } | ConvertTo-Json -Compress))
      [Console]::Out.Flush()
    }
  }
  Start-Sleep -Milliseconds 100
}
`;
  const proc = spawn("powershell", ["-NoProfile", "-Command", psScript], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  let buf = "";
  proc.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("{")) continue;
      try {
        const parsed = JSON.parse(line);
        const toMb = (b) => Number((b / (1024 * 1024)).toFixed(2));
        if (parsed && typeof parsed.total === "number" && parsed.total > 0) {
          samples.push({
            totalRssMb: toMb(parsed.total),
            apiRssMb: toMb(parsed.api),
            workerRssMb: toMb(Math.max(0, parsed.desc)),
            processCount: parsed.count,
          });
        }
      } catch {
        // Ignore partial line.
      }
    }
  });
  return {
    samples,
    stop: async () => {
      await stopChild(proc, { label: "s19r2-sampler" });
    },
  };
}

/**
 * Writes a tiny standalone test-only worker script that executes the REAL
 * `createExtractionHandler` + `parseHtmlIsolated` (`worker_threads` + `linkedom` + `Readability`)
 * + `runWorkerBatch` against the isolated test DB using a controlled HTML fixture `fetchFn`.
 * ZERO production SSRF or DNS-rebinding protections are weakened.
 */
function writeExtractionFixtureWorkerScript(filePath) {
  const workerExtractionHandlerUrl = pathToFileURL(
    path.join(REPO_ROOT, "apps/worker/dist/extraction/handler.js"),
  ).href;
  const workerEngineUrl = pathToFileURL(path.join(REPO_ROOT, "apps/worker/dist/engine.js")).href;
  const workerLoggerUrl = pathToFileURL(path.join(REPO_ROOT, "apps/worker/dist/logger.js")).href;
  const workerRegistryUrl = pathToFileURL(
    path.join(REPO_ROOT, "apps/worker/dist/registry.js"),
  ).href;
  const dbIndexUrl = pathToFileURL(path.join(REPO_ROOT, "packages/database/dist/index.js")).href;

  const src = `
import { createDatabasePool, closeDatabasePool, loadWorkerDatabaseConfig } from ${JSON.stringify(dbIndexUrl)};
import { createExtractionHandler, EXTRACTION_JOB_TYPE } from ${JSON.stringify(workerExtractionHandlerUrl)};
import { runWorkerBatch } from ${JSON.stringify(workerEngineUrl)};
import { createWorkerLogger } from ${JSON.stringify(workerLoggerUrl)};
import { createJobHandlerRegistry } from ${JSON.stringify(workerRegistryUrl)};

const fixtureHtml = "<!doctype html><html lang=\\"en\\"><head><title>Stage 19-R2 Worker Extraction Fixture</title>" +
  "<meta name=\\"description\\" content=\\"Controlled HTML fixture parsed inside the real worker execution path.\\" /></head>" +
  "<body><main><article><h1>PostgreSQL Partial Indexes Guide</h1>" +
  "<p>" + "SaveDue extracts readable text inside a real worker_threads isolate without Chromium or JSDOM. ".repeat(180) + "</p>" +
  "</article></main></body></html>";

const dbConfig = loadWorkerDatabaseConfig(process.env);
const pool = createDatabasePool(dbConfig, { applicationName: "s19r2-extract-mem-worker" });
const events = [];
const logger = createWorkerLogger("info", (line) => {
  try { events.push(JSON.parse(line)); } catch {}
  console.log(line);
});
let peakSelfRssMb = 0;
const selfTimer = setInterval(() => {
  const rss = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));
  if (rss > peakSelfRssMb) peakSelfRssMb = rss;
}, 40);
selfTimer.unref();

try {
  const registry = createJobHandlerRegistry({
    [EXTRACTION_JOB_TYPE]: createExtractionHandler({
      pool,
      workerId: "s19r2-extract-worker",
      logger,
      fetchFn: async (url) => ({
        ok: true,
        finalUrl: url,
        finalHost: new URL(url).hostname,
        httpStatus: 200,
        contentType: "text/html",
        charset: "utf-8",
        bodyBytes: Buffer.byteLength(fixtureHtml, "utf8"),
        html: fixtureHtml,
        redirectCount: 0,
        durationMs: 12,
      }),
    }),
  });

  const summary = await runWorkerBatch({
    pool,
    config: {
      NODE_ENV: "test",
      LOG_LEVEL: "info",
      WORKER_MODE: "batch",
      WORKER_ID: "s19r2-extract-worker",
      WORKER_CONCURRENCY: 1,
      WORKER_BATCH_SIZE: 2,
      WORKER_POLL_INTERVAL_MS: 200,
      WORKER_MAX_POLL_INTERVAL_MS: 1000,
      WORKER_LEASE_DURATION_MS: 60000,
      WORKER_HEARTBEAT_INTERVAL_MS: 15000,
      WORKER_HANDLER_TIMEOUT_MS: 30000,
      WORKER_BATCH_BUDGET_MS: 40000,
      WORKER_MIN_CLAIM_BUDGET_MS: 25000,
      WORKER_SHUTDOWN_GRACE_MS: 5000,
      WORKER_RETRY_BASE_DELAY_MS: 100,
      WORKER_RETRY_MAX_DELAY_MS: 500,
      WORKER_RETRY_JITTER_RATIO: 0,
      WORKER_RETENTION_MAX_AGE_MS: 60000,
      WORKER_CLEANUP_BATCH_SIZE: 10,
    },
    registry,
    logger,
  });
  const rssFinal = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));
  if (rssFinal > peakSelfRssMb) peakSelfRssMb = rssFinal;
  const extractionOk = events.some((e) => e.event === "extraction.completed");
  console.log(JSON.stringify({ event: "s19r2.extract_probe_done", claimed: summary.claimed, succeeded: summary.succeeded, extractionOk, peakSelfRssMb }));
  if (!extractionOk || summary.succeeded < 1) process.exitCode = 1;
} finally {
  clearInterval(selfTimer);
  await closeDatabasePool(pool).catch(() => {});
}
`;
  fs.writeFileSync(filePath, src, "utf8");
}

async function runExtractionFixtureWorker(scriptPath, workerDbUrl) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ["--max-old-space-size=160", scriptPath], {
      cwd: REPO_ROOT,
      env: buildSanitizedChildEnv(process.env, {
        NODE_ENV: "test",
        LOG_LEVEL: "info",
        DATABASE_WORKER_URL: workerDbUrl,
        WORKER_DB_POOL_MAX: "2",
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString("utf8")));
    proc.stderr.on("data", (d) => (stderr += d.toString("utf8")));
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Exited.
      }
      reject(new Error("Extraction fixture worker timed out."));
    }, 30_000);
    timer.unref();
    proc.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.once("close", (code) => {
      clearTimeout(timer);
      let probe = null;
      for (const line of stdout.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) continue;
        try {
          const obj = JSON.parse(trimmed);
          if (obj.event === "s19r2.extract_probe_done") probe = obj;
        } catch {
          // Ignore non-JSON.
        }
      }
      if (code !== 0 || !probe?.extractionOk) {
        reject(
          new Error(`Extraction fixture worker failed (code=${code}): ${stderr.slice(0, 300)}`),
        );
        return;
      }
      resolve({ pid: proc.pid, probe });
    });
    proc._pidReady = proc.pid;
  });
}

/**
 * Stage 19-R2 Representative Memory Benchmark (TEST-MODE LABORATORY SIMULATION).
 *
 * Exercises:
 * 1. Real extraction worker child running `createExtractionHandler` + `parseHtmlIsolated`
 *    (`worker_threads` + `linkedom` + `Readability`) with a controlled fixture `fetchFn`
 *    (zero SSRF weakening) concurrently with authenticated API requests.
 * 2. Real `POST /internal/worker/dispatch` (`batch`) running `resource.enrich`
 *    (`test-deterministic`), due reminder discovery, and local-outbox email delivery
 *    concurrently with authenticated API requests.
 * 3. Persistent ~100 ms multi-process tree RSS sampling across BOTH phases.
 *
 * Clearly distinguishes directly measured RSS, sampled lower-bound combined peak, and
 * estimated margin vs 512 MB. Real Linux 512 MB cgroup RSS remains NOT VERIFIED until Gate C.
 */
async function main() {
  const outFile = process.argv[2] ?? DEFAULT_OUT_FILE;
  loadScopedEnvFile(".env.test");
  const testFileEnv = readScopedEnvFile(".env.test", { rootDir: REPO_ROOT });
  const testEnv = { ...testFileEnv, ...process.env };
  const disallowedEnv = loadDisallowedDevEnv(REPO_ROOT, process.env);

  const appConfig = loadTestDatabaseConfig(testEnv, disallowedEnv);
  const migUrl = loadTestMigrationDatabaseUrl(testEnv, disallowedEnv);
  const workerConfig = loadTestWorkerDatabaseConfig(testEnv, disallowedEnv);
  assertSameTestDatabaseTarget(appConfig.connectionString, migUrl);

  const appTarget = assertIsolatedTestTarget(
    appConfig.connectionString,
    testEnv,
    "DATABASE_TEST_URL",
  );
  const migTarget = assertIsolatedTestTarget(migUrl, testEnv, "DATABASE_TEST_MIGRATION_URL");
  const workerTarget = assertIsolatedTestTarget(
    workerConfig.connectionString,
    testEnv,
    "DATABASE_TEST_WORKER_URL",
  );

  const migIdentity = {
    expectedDatabase: migTarget.database,
    expectedRole: migTarget.username,
    requireRestricted: true,
  };
  const appIdentity = {
    expectedDatabase: appTarget.database,
    expectedRole: appTarget.username,
    requireRestricted: true,
  };
  const workerIdentity = {
    expectedDatabase: workerTarget.database,
    expectedRole: workerTarget.username,
    requireRestricted: true,
  };

  const migPool = createDatabasePool(
    {
      connectionString: migUrl,
      poolMax: 2,
      connectTimeoutMs: 5000,
      queryTimeoutMs: 15000,
      idleTimeoutMs: 10000,
      readinessTimeoutMs: 2000,
    },
    { applicationName: "s19r2-mem-mig" },
  );
  const appPool = createDatabasePool(
    { ...appConfig, poolMax: 2 },
    { applicationName: "s19r2-mem-app" },
  );
  const workerPool = createDatabasePool(
    { ...workerConfig, poolMax: 1 },
    { applicationName: "s19r2-mem-worker" },
  );

  const runToken = crypto.randomUUID().slice(0, 8);
  const email = `s19r2-mem-${runToken}@example.invalid`;
  const pass = "cedar harbor lantern quiet pine";
  const createdUserIds = [];
  let apiProc = null;
  let tmpDir = null;
  let outboxDir = null;
  let reminderOutboxDir = null;

  await runWithCleanup(async () => {
    console.log("[s19r2-mem] Verifying isolated DB identities...");
    await withVerifiedClient(migPool, migIdentity, async () => {});
    await withVerifiedClient(appPool, appIdentity, async () => {});
    await withVerifiedClient(workerPool, workerIdentity, async () => {});

    const port = await getFreePort("127.0.0.1");
    const baseUrl = `http://127.0.0.1:${port}`;
    const dispatchSecret = crypto.randomBytes(32).toString("base64url");
    const metricsSecret = crypto.randomBytes(32).toString("base64url");

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `s19r2-mem-${runToken}-`));
    outboxDir = path.join(REPO_ROOT, ".tmp", `s19r2-auth-outbox-${runToken}`);
    reminderOutboxDir = path.join(REPO_ROOT, ".tmp", `s19r2-rem-outbox-${runToken}`);
    fs.mkdirSync(outboxDir, { recursive: true });
    fs.mkdirSync(reminderOutboxDir, { recursive: true });
    const extractWorkerScript = path.join(tmpDir, "extract-worker.mjs");
    writeExtractionFixtureWorkerScript(extractWorkerScript);

    const coldStartT0 = performance.now();
    const apiEnv = buildSanitizedChildEnv(process.env, {
      NODE_ENV: "test",
      LOG_LEVEL: "info",
      API_HOST: "127.0.0.1",
      API_PORT: String(port),
      SERVE_STATIC_WEB: "true",
      DATABASE_URL: appConfig.connectionString,
      DATABASE_POOL_MAX: "5",
      DATABASE_WORKER_URL: workerConfig.connectionString,
      WORKER_DB_POOL_MAX: "2",
      BETTER_AUTH_SECRET: crypto.randomBytes(32).toString("base64url"),
      APP_PUBLIC_ORIGIN: baseUrl,
      API_PUBLIC_ORIGIN: baseUrl,
      EMAIL_TRANSPORT: "local-outbox",
      EMAIL_OUTBOX_DIR: outboxDir,
      REMINDER_EMAIL_TRANSPORT: "local-outbox",
      REMINDER_EMAIL_OUTBOX_DIR: reminderOutboxDir,
      AI_PROVIDER: "test-deterministic",
      AI_ENRICHMENT_ENABLED: "true",
      BETA_ALLOWLIST_ENABLED: "false",
      WORKER_DISPATCH_ENABLED: "true",
      WORKER_DISPATCH_SECRET: dispatchSecret,
      WORKER_DISPATCH_TIMEOUT_MS: "55000",
      WORKER_DISPATCH_MIN_INTERVAL_MS: "0",
      WORKER_MAX_OLD_SPACE_MB: "160",
      OPS_METRICS_ENABLED: "true",
      OPS_METRICS_SECRET: metricsSecret,
      AUTH_RATE_LIMIT_ENABLED: "false",
      AUTH_HASH_CONCURRENCY_MAX: "2",
      AUTH_HASH_QUEUE_MAX: "4",
    });

    const spawnErrRef = { error: null };
    apiProc = spawn(process.execPath, ["apps/api/dist/index.js"], {
      cwd: REPO_ROOT,
      env: apiEnv,
      stdio: ["ignore", "ignore", "pipe"],
    });
    apiProc.once("error", (err) => {
      spawnErrRef.error = err;
    });
    apiProc.stderr?.on("data", (d) => process.stderr.write(`[s19r2-mem:api] ${d}`));

    await waitForHttp(`${baseUrl}/ready`, {
      proc: apiProc,
      spawnErrorRef: spawnErrRef,
      label: "API single-origin",
    });
    const coldStartMs = Number((performance.now() - coldStartT0).toFixed(2));

    // Register & verify synthetic user
    const regRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ name: "S19R2 Mem User", email, password: pass }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(regRes.status, 200, "sign-up");
    const userId = await withVerifiedClient(migPool, migIdentity, async (client) => {
      const u = await client.query(
        "UPDATE app.users SET email_verified = true WHERE lower(email) = lower($1) RETURNING id",
        [email],
      );
      const uid = u.rows[0]?.id;
      if (!uid) throw new Error("Synthetic user missing.");
      createdUserIds.push(uid);
      return uid;
    });

    const signInRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ email, password: pass }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(signInRes.status, 200, "sign-in");
    const cookie = signInRes.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");

    // Create resource #1 (for real extraction worker child path) and #2 (for AI + reminder dispatch)
    const createExtractRes = await fetch(`${baseUrl}/api/resources`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, cookie },
      body: JSON.stringify({
        url: "https://s19r2-extract.example.com/article",
        title: "Stage 19-R2 Extraction Fixture",
      }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(createExtractRes.status, 201, "create extract resource");
    const extractResourceId = (await createExtractRes.json()).id;

    const createPrimaryRes = await fetch(`${baseUrl}/api/resources`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, cookie },
      body: JSON.stringify({
        url: "https://s19r2-mem.example.invalid/primary?bench=1",
        title: "Stage 19-R2 Primary Memory Resource postgres",
        description: "Testing concurrent API + AI + reminder RSS.",
      }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(createPrimaryRes.status, 201, "create primary resource");
    const primaryId = (await createPrimaryRes.json()).id;

    await withVerifiedClient(migPool, migIdentity, async (client) => {
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.current_user_id', $1, true)", [userId]);
        await client.query(
          `INSERT INTO app.resources (id, user_id, original_url, normalised_url, user_title, user_description)
           SELECT gen_random_uuid(), $1, 'https://s19r2-mem.example.invalid/item-' || g, 'https://s19r2-mem.example.invalid/item-' || g,
                  'Memory resource ' || g || ' postgres', 'Synthetic description ' || g
           FROM generate_series(1, 200) g`,
          [userId],
        );
        await client.query(
          `INSERT INTO app.user_preferences (user_id, email_reminders_enabled, ai_enrichment_enabled, timezone)
           VALUES ($1, true, true, 'UTC')
           ON CONFLICT (user_id) DO UPDATE SET email_reminders_enabled = true, ai_enrichment_enabled = true`,
          [userId],
        );
        await client.query(
          `INSERT INTO app.resource_extractions (
             resource_id, user_id, extraction_status, generation, source_host,
             extracted_title, extracted_description, readable_text, word_count, extracted_at
           ) VALUES ($1, $2, 'extracted', 1, 's19r2-mem.example.invalid',
             'Postgres Indexing Guide', 'Synthetic guide for AI enrichment benchmark.',
             'PostgreSQL B-tree and partial indexes reduce table scans significantly. Review deadline 2027-01-15.', 14, now())
           ON CONFLICT (resource_id) DO UPDATE SET
             extraction_status = 'extracted',
             source_host = EXCLUDED.source_host,
             extracted_title = EXCLUDED.extracted_title,
             extracted_description = EXCLUDED.extracted_description,
             readable_text = EXCLUDED.readable_text,
             word_count = EXCLUDED.word_count,
             extracted_at = EXCLUDED.extracted_at`,
          [primaryId, userId],
        );
        await client.query(
          `INSERT INTO app.reminders (id, user_id, resource_id, due_at, scheduled_timezone, status, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, $2, now() - interval '2 minutes', 'UTC', 'scheduled', now(), now())`,
          [userId, primaryId],
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    });

    // Queue real extraction job via API
    const queueExtractRes = await fetch(
      `${baseUrl}/api/resources/${extractResourceId}/extraction`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: baseUrl, cookie },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (queueExtractRes.status !== 200 && queueExtractRes.status !== 202) {
      throw new Error(
        `Unexpected HTTP status for request webpage extraction: expected 200 or 202, got ${queueExtractRes.status}.`,
      );
    }
    const queueExtractBody = await queueExtractRes.json();
    const extStatus =
      queueExtractBody.extraction?.status ??
      queueExtractBody.extractionStatus ??
      queueExtractBody.processingStatus;
    if (extStatus !== "queued" && extStatus !== "processing") {
      throw new Error(`Expected extraction status queued/processing, got "${extStatus}".`);
    }

    // Start persistent tree sampler on API process BEFORE Phase 1 (real extraction worker + API)
    const apiUrls = [
      `${baseUrl}/`,
      `${baseUrl}/privacy`,
      `${baseUrl}/api/dashboard`,
      `${baseUrl}/api/resources?limit=25&q=postgres`,
      `${baseUrl}/api/resources/${primaryId}`,
      `${baseUrl}/api/resources/${primaryId}/related?limit=5`,
    ];
    const latMs = [];

    console.log(
      "[s19r2-mem] Phase 1: Running real extraction worker (with parseHtmlIsolated) + concurrent API requests...",
    );
    const samplerPhase1 = startPersistentTreeSampler([apiProc.pid]);
    const apiPhase1 = Promise.all(
      apiUrls.map(async (u) => {
        const t0 = performance.now();
        const r = await fetch(u, { headers: { cookie }, signal: AbortSignal.timeout(15_000) });
        await r.text();
        assertHttpStatus(r.status, 200, u);
        latMs.push(performance.now() - t0);
      }),
    );
    const extractResult = await runExtractionFixtureWorker(
      extractWorkerScript,
      workerConfig.connectionString,
    );
    await apiPhase1;
    await samplerPhase1.stop();

    // Queue real AI enrichment job via API AFTER extraction worker exits (matching sequential production WORKER_CONCURRENCY=1)
    const queueEnrichRes = await fetch(`${baseUrl}/api/resources/${primaryId}/enrichment`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl, cookie },
      body: JSON.stringify({ expectedExtractionGeneration: 1 }),
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(queueEnrichRes.status, 202, "request AI enrichment");

    console.log(
      "[s19r2-mem] Phase 2: Running real POST /internal/worker/dispatch (AI + reminders + email) + concurrent API requests...",
    );
    const samplerPhase2 = startPersistentTreeSampler([apiProc.pid]);
    const apiPhase2 = Promise.all(
      apiUrls.map(async (u) => {
        const t0 = performance.now();
        const r = await fetch(u, { headers: { cookie }, signal: AbortSignal.timeout(15_000) });
        await r.text();
        assertHttpStatus(r.status, 200, u);
        latMs.push(performance.now() - t0);
      }),
    );
    const dispatchT0 = performance.now();
    const dispatchRes = await fetch(`${baseUrl}/internal/worker/dispatch`, {
      method: "POST",
      headers: { authorization: `Bearer ${dispatchSecret}`, "content-type": "application/json" },
      body: JSON.stringify({ mode: "batch" }),
      signal: AbortSignal.timeout(60_000),
    });
    const dispatchBody = await dispatchRes.json();
    const dispatchDurationMs = Number((performance.now() - dispatchT0).toFixed(2));
    await apiPhase2;
    await samplerPhase2.stop();

    assertHttpStatus(dispatchRes.status, 200, "POST /internal/worker/dispatch");
    latMs.sort((a, b) => a - b);

    const metricsRes = await fetch(`${baseUrl}/internal/ops/metrics`, {
      headers: { authorization: `Bearer ${metricsSecret}` },
      signal: AbortSignal.timeout(10_000),
    });
    assertHttpStatus(metricsRes.status, 200, "GET /internal/ops/metrics");
    const opsMetrics = await metricsRes.json();

    const reminderEmailsSent = fs.existsSync(reminderOutboxDir)
      ? fs.readdirSync(reminderOutboxDir).length
      : 0;

    // Graceful SIGTERM shutdown
    const shutdownT0 = performance.now();
    const exitCode = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(-1), 6_000);
      t.unref?.();
      apiProc.once("exit", (code) => {
        clearTimeout(t);
        resolve(code);
      });
      apiProc.kill("SIGTERM");
    });
    const shutdownDurationMs = Number((performance.now() - shutdownT0).toFixed(2));

    // Mandatory fail-closed assertions across ALL 4 workloads!
    const allSamples = [...samplerPhase1.samples, ...samplerPhase2.samples];
    const workerEvents = opsMetrics.workerDispatch?.workerEvents ?? {};
    if (!extractResult.probe.extractionOk || extractResult.probe.succeeded < 1) {
      throw new Error("Mandatory check failed: extraction worker did not complete parsing.");
    }
    if ((workerEvents.aiSucceeded ?? 0) < 1) {
      throw new Error(
        `Mandatory check failed: expected >= 1 AI enrichment completion, got ${workerEvents.aiSucceeded ?? 0}.`,
      );
    }
    if (reminderEmailsSent < 1 || (workerEvents.emailSent ?? 0) < 1) {
      throw new Error(
        "Mandatory check failed: expected >= 1 reminder email sent & written to outbox.",
      );
    }
    if ((opsMetrics.http?.status5xx ?? 1) !== 0) {
      throw new Error(
        `Mandatory check failed: observed ${opsMetrics.http.status5xx} HTTP 5xx responses.`,
      );
    }
    if (allSamples.length < 4) {
      throw new Error(
        `Mandatory check failed: insufficient process-tree RSS samples (${allSamples.length}).`,
      );
    }

    const peakApiMb = Math.max(...allSamples.map((s) => s.apiRssMb));
    const peakSampledDispatchTreeMb = Math.max(
      ...samplerPhase2.samples.map((s) => s.totalRssMb),
      0,
    );
    const extractionWorkerPeakSelfMb = extractResult.probe.peakSelfRssMb;
    const dispatchWorkerSelfMb = workerEvents.peakWorkerRssMb ?? null;
    const estimatedWorstCaseCombinedMb = Number(
      (peakApiMb + Math.max(extractionWorkerPeakSelfMb, dispatchWorkerSelfMb ?? 0)).toFixed(2),
    );

    const report = {
      capturedAt: new Date().toISOString(),
      classification: "test-mode laboratory simulation",
      environment: {
        node: process.version,
        platform: process.platform,
        note: "Local Windows laboratory test-mode simulation (AI_PROVIDER=test-deterministic, REMINDER_EMAIL_TRANSPORT=local-outbox, controlled fixture fetchFn keeping SSRF intact). Real Linux 512 MB Render Free cgroup RSS is NOT VERIFIED until Gate C. WORKER_MAX_OLD_SPACE_MB=160 caps ONLY V8 old-gen heap, NOT total worker RSS.",
      },
      coldStartReadyMs: coldStartMs,
      directlyMeasuredRssMb: {
        renderFreeLimitMb: 512,
        peakApiProcessRssMb: peakApiMb,
        extractionWorkerPeakSelfRssMb: extractionWorkerPeakSelfMb,
        dispatchWorkerSelfReportedRssMb: dispatchWorkerSelfMb,
      },
      sampledLowerBoundMb: {
        phase1Samples: samplerPhase1.samples.length,
        phase2Samples: samplerPhase2.samples.length,
        totalSamples: allSamples.length,
        phase2PeakCombinedApiAndDispatchTreeRssMb: peakSampledDispatchTreeMb,
        maxProcessesInPhase2Tree: Math.max(...samplerPhase2.samples.map((s) => s.processCount), 0),
        note: "Periodic polling (~100 ms) captures a sampled lower bound; short-lived spikes between ticks may exceed sampled values.",
      },
      estimatedBudgetMb: {
        estimatedSequentialWorstCaseApiPlusWorkerMb: estimatedWorstCaseCombinedMb,
        estimatedHeadroomTo512Mb: Number((512 - estimatedWorstCaseCombinedMb).toFixed(2)),
        note: "Estimate adds peak API RSS + max(extraction worker peak self RSS, dispatch worker self RSS). Must be replaced with live Linux cgroup measurement in Gate C.",
      },
      concurrentApiLatencyMs: {
        p50: percentile(latMs, 50),
        p95: percentile(latMs, 95),
        sampleCount: latMs.length,
      },
      workloadsVerified: {
        extractionWorkerPath: extractResult.probe,
        dispatchBatch: {
          status: dispatchBody.status,
          durationMs: dispatchDurationMs,
          jobs: dispatchBody.jobs,
          reminderEmailsWrittenToLocalOutbox: reminderEmailsSent,
        },
        opsMetricsSummary: {
          totalRequests: opsMetrics.http.totalRequests,
          status5xx: opsMetrics.http.status5xx,
          workerDispatchRuns: opsMetrics.workerDispatch.totalRuns,
          workerDispatchOutcome: opsMetrics.workerDispatch.lastOutcome,
          workerEvents,
          queueStatsPresent: opsMetrics.queue !== null,
        },
      },
      shutdown: {
        exitCode,
        durationMs: shutdownDurationMs,
        note: "Node emits exitCode=null on win32 SIGTERM termination; POSIX clean exit=0 is verified in unit/process-tree tests.",
      },
    };

    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
    console.log("[s19r2-mem] Saved report:", outFile);
  }, [
    { name: "stop_api", fn: () => stopChild(apiProc, { label: "s19r2-mem API" }) },
    {
      name: "cleanup_dirs",
      fn: () => {
        if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
        if (outboxDir) fs.rmSync(outboxDir, { recursive: true, force: true });
        if (reminderOutboxDir) fs.rmSync(reminderOutboxDir, { recursive: true, force: true });
      },
    },
    {
      name: "cleanup_users",
      fn: async () => {
        if (createdUserIds.length === 0) return;
        await withVerifiedClient(migPool, migIdentity, async (client) => {
          await client.query("BEGIN");
          try {
            for (const uid of createdUserIds) {
              await client.query("SELECT set_config('app.current_user_id', $1, true)", [uid]);
              await client.query("DELETE FROM app.users WHERE id = $1", [uid]);
            }
            await client.query("COMMIT");
          } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
          }
        });
      },
    },
    { name: "close_worker_pool", fn: () => closeDatabasePool(workerPool) },
    { name: "close_app_pool", fn: () => closeDatabasePool(appPool) },
    { name: "close_mig_pool", fn: () => closeDatabasePool(migPool) },
  ]);
  console.log("[s19r2-mem] Completed cleanly.");
}

const isMain =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  await main();
}
