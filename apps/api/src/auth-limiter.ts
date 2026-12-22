/**
 * Bounded-concurrency admission controller for expensive authentication operations
 * (scrypt hashing & verification, ~32 MiB transient memory per op with OWASP
 * baseline N=32768, r=8, p=3).
 *
 * Concurrency invariants:
 * - Atomic slot ownership: a finishing task transfers its occupied slot directly
 *   to the next non-cancelled queued waiter WITHOUT decrementing `active`, so a
 *   newly arriving operation or microtask can never steal a reserved slot or push
 *   `active` above `maxConcurrency`.
 * - Single-release guarantee: each acquired slot has a per-execution release guard.
 * - Bounded queue depth: requests arriving when both `active === maxConcurrency`
 *   and `queued === maxQueue` fail fast with `AuthOverloadError` (503).
 * - Optional cancellation (`AbortSignal`) removes pending waiters BEFORE they
 *   start expensive work; already-active non-cancellable work retains its slot
 *   until settlement.
 */
export class AuthOverloadError extends Error {
  readonly statusCode = 503;
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds = 2) {
    super("Authentication service is temporarily busy. Please retry shortly.");
    this.name = "AuthOverloadError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class AuthWorkCancelledError extends Error {
  readonly statusCode = 499;

  constructor(message = "Authentication request was cancelled before execution.") {
    super(message);
    this.name = "AuthWorkCancelledError";
  }
}

export interface AuthWorkRunOptions {
  signal?: AbortSignal;
}

export interface AuthWorkLimiterStats {
  active: number;
  queued: number;
  maxConcurrency: number;
  maxQueue: number;
  rejectedCount: number;
  cancelledCount: number;
  peakActive: number;
}

interface QueueWaiter {
  cancelled: boolean;
  grant: () => void;
  cleanup: () => void;
}

export class AuthWorkLimiter {
  private active = 0;
  private peakActive = 0;
  private rejectedCount = 0;
  private cancelledCount = 0;
  private readonly queue: QueueWaiter[] = [];

  constructor(
    readonly maxConcurrency: number,
    readonly maxQueue: number,
  ) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
      throw new Error("maxConcurrency must be a positive integer.");
    }
    if (!Number.isInteger(maxQueue) || maxQueue < 0) {
      throw new Error("maxQueue must be a non-negative integer.");
    }
  }

  private acquireSlot(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      this.cancelledCount++;
      return Promise.reject(new AuthWorkCancelledError());
    }

    // Fast path: claim slot synchronously when capacity is genuinely free AND no
    // waiter is already ahead in the queue (preserves FIFO fairness).
    if (this.active < this.maxConcurrency && this.queue.length === 0) {
      this.active++;
      if (this.active > this.peakActive) {
        this.peakActive = this.active;
      }
      return Promise.resolve();
    }

    if (this.queue.length >= this.maxQueue) {
      this.rejectedCount++;
      return Promise.reject(new AuthOverloadError(2));
    }

    return new Promise<void>((resolve, reject) => {
      const waiter: QueueWaiter = {
        cancelled: false,
        grant: () => {
          waiter.cleanup();
          // Slot ownership was already kept reserved in `this.active` by the
          // releasing task, so we never re-increment `active` here.
          if (this.active > this.peakActive) {
            this.peakActive = this.active;
          }
          resolve();
        },
        cleanup: () => {
          if (signal && onAbort) {
            signal.removeEventListener("abort", onAbort);
          }
        },
      };

      const onAbort = signal
        ? () => {
            if (waiter.cancelled) return;
            waiter.cancelled = true;
            const idx = this.queue.indexOf(waiter);
            if (idx >= 0) {
              this.queue.splice(idx, 1);
            }
            waiter.cleanup();
            this.cancelledCount++;
            reject(new AuthWorkCancelledError());
          }
        : undefined;

      if (signal && onAbort) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      this.queue.push(waiter);
    });
  }

  private releaseSlot(): void {
    // Transfer slot ownership atomically to the next non-cancelled queued waiter.
    while (this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (!next.cancelled) {
        next.grant();
        return;
      }
    }
    this.active--;
    if (this.active < 0) {
      this.active = 0;
    }
  }

  async run<T>(fn: () => Promise<T>, options?: AuthWorkRunOptions): Promise<T> {
    const signal = options?.signal;
    await this.acquireSlot(signal);

    let released = false;
    const releaseOnce = () => {
      if (released) return;
      released = true;
      this.releaseSlot();
    };

    try {
      // If aborted between slot grant and microtask resumption, do not start
      // expensive hashing work; immediately hand the slot onward.
      if (signal?.aborted) {
        this.cancelledCount++;
        throw new AuthWorkCancelledError();
      }
      return await fn();
    } finally {
      releaseOnce();
    }
  }

  getStats(): AuthWorkLimiterStats {
    return {
      active: this.active,
      queued: this.queue.length,
      maxConcurrency: this.maxConcurrency,
      maxQueue: this.maxQueue,
      rejectedCount: this.rejectedCount,
      cancelledCount: this.cancelledCount,
      peakActive: this.peakActive,
    };
  }
}
