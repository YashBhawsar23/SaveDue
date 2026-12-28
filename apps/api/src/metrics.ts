import fs from "node:fs";
import path from "node:path";
import type { Pool } from "pg";

const MAX_LATENCY_SAMPLES = 500;
const CGROUP_MAX_SENTINEL_BYTES = 1n << 60n;

export interface LatencySummary {
  sampleCount: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
}

export interface HttpMetricsSnapshot {
  totalRequests: number;
  inFlightRequests: number;
  status2xx: number;
  status3xx: number;
  status4xx: number;
  status5xx: number;
  latency: LatencySummary;
}

export interface PoolMetricsSnapshot {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
}

export interface ProcessMemorySnapshot {
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  externalMb: number;
}

export interface ContainerMemorySnapshot {
  available: boolean;
  version: "v2" | "v1" | null;
  currentMb: number | null;
  limitMb: number | null;
  peakMb: number | null;
}

export interface ApiMetricsCollector {
  onRequestStart: () => void;
  onRequestFinish: (statusCode: number, durationMs: number) => void;
  getHttpSnapshot: () => HttpMetricsSnapshot;
  getProcessSnapshot: () => {
    uptimeSeconds: number;
    nodeVersion: string;
    memory: ProcessMemorySnapshot;
    containerMemory: ContainerMemorySnapshot;
  };
  getPoolSnapshot: (pool?: Pool) => PoolMetricsSnapshot | null;
}

function readCgroupByteValue(filePath: string): number | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw || raw === "max" || !/^\d+$/.test(raw)) return null;
    const val = BigInt(raw);
    if (val <= 0n || val >= CGROUP_MAX_SENTINEL_BYTES) return null;
    const asNumber = Number(val);
    if (!Number.isFinite(asNumber)) return null;
    return bytesToMb(asNumber);
  } catch {
    return null;
  }
}

/**
 * Safely reads Linux cgroup v2 or v1 container memory metrics on demand.
 * Returns `{ available: false, ... }` when unavailable (e.g. Windows, restricted sysfs,
 * or non-cgroup hosts). Never estimates or fabricates instance-level memory figures.
 */
export function readContainerMemorySnapshot(
  cgroupRoot = "/sys/fs/cgroup",
): ContainerMemorySnapshot {
  const v2Current = readCgroupByteValue(path.join(cgroupRoot, "memory.current"));
  if (v2Current !== null) {
    return {
      available: true,
      version: "v2",
      currentMb: v2Current,
      limitMb: readCgroupByteValue(path.join(cgroupRoot, "memory.max")),
      peakMb: readCgroupByteValue(path.join(cgroupRoot, "memory.peak")),
    };
  }

  const v1Current = readCgroupByteValue(path.join(cgroupRoot, "memory", "memory.usage_in_bytes"));
  if (v1Current !== null) {
    return {
      available: true,
      version: "v1",
      currentMb: v1Current,
      limitMb: readCgroupByteValue(path.join(cgroupRoot, "memory", "memory.limit_in_bytes")),
      peakMb: readCgroupByteValue(path.join(cgroupRoot, "memory", "memory.max_usage_in_bytes")),
    };
  }

  return {
    available: false,
    version: null,
    currentMb: null,
    limitMb: null,
    peakMb: null,
  };
}

function bytesToMb(bytes: number): number {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

/**
 * Lightweight, zero-dependency, bounded-memory aggregate metrics collector.
 *
 * Privacy invariants:
 * - Never records URLs, query parameters, user IDs, email addresses, IP addresses,
 *   request payloads, or error stack traces.
 * - Retains at most `MAX_LATENCY_SAMPLES` numeric durations in a fixed ring buffer.
 */
export function createApiMetricsCollector(options?: { cgroupRoot?: string }): ApiMetricsCollector {
  const startedAtMs = Date.now();
  const cgroupRoot = options?.cgroupRoot ?? "/sys/fs/cgroup";
  const samples: number[] = [];
  let writeIdx = 0;

  let totalRequests = 0;
  let inFlightRequests = 0;
  let status2xx = 0;
  let status3xx = 0;
  let status4xx = 0;
  let status5xx = 0;

  return {
    onRequestStart() {
      inFlightRequests += 1;
    },

    onRequestFinish(statusCode: number, durationMs: number) {
      inFlightRequests = Math.max(0, inFlightRequests - 1);
      totalRequests += 1;
      if (statusCode >= 500) status5xx += 1;
      else if (statusCode >= 400) status4xx += 1;
      else if (statusCode >= 300) status3xx += 1;
      else if (statusCode >= 200) status2xx += 1;

      if (Number.isFinite(durationMs) && durationMs >= 0) {
        if (samples.length < MAX_LATENCY_SAMPLES) {
          samples.push(durationMs);
        } else {
          samples[writeIdx] = durationMs;
          writeIdx = (writeIdx + 1) % MAX_LATENCY_SAMPLES;
        }
      }
    },

    getHttpSnapshot(): HttpMetricsSnapshot {
      const sorted = [...samples].sort((a, b) => a - b);
      return {
        totalRequests,
        inFlightRequests,
        status2xx,
        status3xx,
        status4xx,
        status5xx,
        latency: {
          sampleCount: sorted.length,
          p50Ms: percentile(sorted, 50),
          p95Ms: percentile(sorted, 95),
          p99Ms: percentile(sorted, 99),
        },
      };
    },

    getProcessSnapshot() {
      const mem = process.memoryUsage();
      return {
        uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
        nodeVersion: process.version,
        memory: {
          rssMb: bytesToMb(mem.rss),
          heapUsedMb: bytesToMb(mem.heapUsed),
          heapTotalMb: bytesToMb(mem.heapTotal),
          externalMb: bytesToMb(mem.external),
        },
        containerMemory: readContainerMemorySnapshot(cgroupRoot),
      };
    },

    getPoolSnapshot(pool?: Pool): PoolMetricsSnapshot | null {
      if (!pool) return null;
      return {
        totalCount: pool.totalCount,
        idleCount: pool.idleCount,
        waitingCount: pool.waitingCount,
      };
    },
  };
}
