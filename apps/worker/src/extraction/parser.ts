import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { performance } from "node:perf_hooks";
import { EXTRACTION_LIMITS, type ExtractionErrorCode } from "@saved-resources/shared/extraction";
import type { ParsedWebpageResult } from "./parser-worker.js";

export type { ParsedWebpageResult };

export interface ParseHtmlOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  sourceUrl: string;
  maxOldGenerationSizeMb?: number;
}

export type ParseHtmlOutcome =
  | { ok: true; result: ParsedWebpageResult; durationMs: number }
  | { ok: false; code: ExtractionErrorCode; durationMs: number };

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const COMPILED_WORKER_PATH = path.join(CURRENT_DIR, "parser-worker.js");
const SOURCE_WORKER_PATH = path.join(CURRENT_DIR, "parser-worker.ts");

function resolveParserWorkerTarget(): { filename: string; execArgv: string[] } {
  if (fs.existsSync(COMPILED_WORKER_PATH)) {
    return { filename: COMPILED_WORKER_PATH, execArgv: [] };
  }
  // Dev / Vitest clean-checkout fallback using native Node.js 26 type stripping (zero tsx startup overhead).
  return { filename: SOURCE_WORKER_PATH, execArgv: [] };
}

/**
 * Parses untrusted HTML inside a dedicated, memory-bounded Node.js `worker_threads`
 * worker so synchronous DOM/Readability parsing can NEVER block worker heartbeats
 * or escape timeout/cancellation limits.
 */
export async function parseHtmlIsolated(
  html: string,
  options: ParseHtmlOptions,
): Promise<ParseHtmlOutcome> {
  const startedAt = performance.now();
  const timeoutMs = Math.min(
    EXTRACTION_LIMITS.PARSE_TIMEOUT_MS,
    Math.max(50, Math.floor(options.timeoutMs ?? EXTRACTION_LIMITS.PARSE_TIMEOUT_MS)),
  );
  const elapsed = () => Math.max(0, Math.round(performance.now() - startedAt));

  if (options.signal?.aborted) {
    return { ok: false, code: "EXTRACTION_CANCELLED", durationMs: elapsed() };
  }

  const target = resolveParserWorkerTarget();
  let worker: Worker;
  try {
    worker = new Worker(target.filename, {
      workerData: { html, sourceUrl: options.sourceUrl },
      execArgv: target.execArgv,
      // Do not inherit parent environment secrets (DATABASE_WORKER_URL, AI_API_KEY, email keys).
      env: {},
      resourceLimits: {
        maxOldGenerationSizeMb: options.maxOldGenerationSizeMb ?? 96,
        maxYoungGenerationSizeMb: 32,
        stackSizeMb: 4,
      },
    });
  } catch {
    return { ok: false, code: "PARSE_FAILED", durationMs: elapsed() };
  }

  return new Promise<ParseHtmlOutcome>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    let terminating = false;

    const finish = (outcome: ParseHtmlOutcome) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };

    const terminateAndFinish = (outcome: ParseHtmlOutcome) => {
      if (settled || terminating) return;
      terminating = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);
      // Swallow worker termination promise rejections so callers never hit unhandled rejections.
      Promise.resolve()
        .then(() => worker.terminate())
        .catch(() => {})
        .finally(() => {
          finish(outcome);
        });
    };

    const onAbort = () => {
      terminateAndFinish({ ok: false, code: "EXTRACTION_CANCELLED", durationMs: elapsed() });
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => {
      terminateAndFinish({ ok: false, code: "PARSE_TIMEOUT", durationMs: elapsed() });
    }, timeoutMs);

    worker.once(
      "message",
      (msg: { ok: boolean; result?: ParsedWebpageResult; code?: ExtractionErrorCode }) => {
        if (msg && msg.ok && msg.result) {
          terminateAndFinish({ ok: true, result: msg.result, durationMs: elapsed() });
          return;
        }
        terminateAndFinish({ ok: false, code: msg?.code ?? "PARSE_FAILED", durationMs: elapsed() });
      },
    );

    worker.once("error", () => {
      if (!terminating) {
        terminateAndFinish({ ok: false, code: "PARSE_FAILED", durationMs: elapsed() });
      }
    });

    worker.once("exit", (exitCode) => {
      if (!settled && !terminating) {
        finish({
          ok: false,
          // Non-zero exit outside an explicit timeout (e.g. OOM cap or crash) is a parse failure.
          code: exitCode === 0 ? "PARSE_FAILED" : "PARSE_FAILED",
          durationMs: elapsed(),
        });
      }
    });
  });
}
