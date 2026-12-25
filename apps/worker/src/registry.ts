import type { ClaimedBackgroundJob } from "@saved-resources/database";
import { jobTypeSchema } from "@saved-resources/shared";

export interface JobHandlerContext {
  readonly job: ClaimedBackgroundJob;
  /** Aborted on handler timeout, lease loss, or graceful shutdown grace expiry. */
  readonly signal: AbortSignal;
  /** Authoritative monotonic deadline (compared against `nowMs()`) bounding handler + DB calls. */
  readonly deadlineMs: number;
  /** Monotonic clock source matching `deadlineMs`. */
  nowMs(): number;
  /** Remaining monotonic execution budget (ms) before handler/batch/lease deadline expires. */
  remainingDeadlineMs(): number;
  /** Returns true if lease ownership has been lost or expired locally/remotely. */
  isLeaseLost(): boolean;
  /** Requests an immediate fenced heartbeat renewal against PostgreSQL. */
  renewLeaseNow(): Promise<boolean>;
  /** Throws if lease ownership has already been lost. */
  assertLeaseHeld(): void;
}

export type JobHandler = (context: JobHandlerContext) => Promise<void>;

export interface JobHandlerRegistry {
  register(jobType: string, handler: JobHandler): void;
  get(jobType: string): JobHandler | undefined;
  listTypes(): string[];
  has(jobType: string): boolean;
}

/**
 * Creates an explicit allowlist handler registry. Unknown job types are never
 * dynamically imported or executed; the engine transitions them directly to
 * `dead_letter` with `UNSUPPORTED_JOB_TYPE`.
 *
 * Stage 08 ships an EMPTY default production registry — business handlers
 * (webpage extraction, AI enrichment, reminders, email) arrive in Stages 09–12.
 */
export function createJobHandlerRegistry(
  initial: Readonly<Record<string, JobHandler>> = {},
): JobHandlerRegistry {
  const handlers = new Map<string, JobHandler>();

  const register = (rawJobType: string, handler: JobHandler): void => {
    const jobType = jobTypeSchema.parse(rawJobType);
    if (handlers.has(jobType)) {
      throw new Error(`Duplicate job handler registration for type "${jobType}".`);
    }
    handlers.set(jobType, handler);
  };

  for (const [jobType, handler] of Object.entries(initial)) {
    register(jobType, handler);
  }

  return {
    register,
    get: (jobType) => handlers.get(jobType),
    listTypes: () => [...handlers.keys()].sort(),
    has: (jobType) => handlers.has(jobType),
  };
}
