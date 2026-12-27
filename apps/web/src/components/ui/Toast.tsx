import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ToastContext, type ToastItem, type ToastTone } from "./toast-hooks.js";
import { IconCheck, IconClose, IconAlertCircle } from "./Icons.js";

const TONE_CLASSES: Record<ToastTone, string> = {
  success: "border-success-border bg-surface text-ink",
  info: "border-border-strong bg-surface text-ink",
  error: "border-danger-border bg-danger-subtle text-danger",
};

const MAX_VISIBLE_TOASTS = 3;
const TOAST_TTL_MS = 5_000;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(1);
  const timersRef = useRef<Map<number, number>>(new Map());

  const dismiss = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clearAll = useCallback(() => {
    for (const timer of timersRef.current.values()) {
      window.clearTimeout(timer);
    }
    timersRef.current.clear();
    setItems([]);
  }, []);

  const push = useCallback((message: string, tone: ToastTone = "info") => {
    const id = nextIdRef.current++;
    setItems((prev) => [...prev.slice(-(MAX_VISIBLE_TOASTS - 1)), { id, message, tone }]);
  }, []);

  // Reconcile per-toast timers purely outside state updaters (StrictMode-safe):
  // - Cancel timers for dismissed or evicted toasts.
  // - Start a single 5s timer ONLY for newly inserted IDs without resetting existing ones.
  useEffect(() => {
    const timers = timersRef.current;
    const activeIds = new Set(items.map((item) => item.id));

    for (const [id, timer] of timers.entries()) {
      if (!activeIds.has(id)) {
        window.clearTimeout(timer);
        timers.delete(id);
      }
    }

    for (const item of items) {
      if (!timers.has(item.id)) {
        const timer = window.setTimeout(() => {
          timers.delete(item.id);
          setItems((prev) => prev.filter((entry) => entry.id !== item.id));
        }, TOAST_TTL_MS);
        timers.set(item.id, timer);
      }
    }
  }, [items]);

  // Clear all active timers on unmount (handles React StrictMode cleanup cleanly;
  // simulated remount re-runs the `[items]` effect above to restore remaining timers).
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  return (
    <ToastContext.Provider value={{ push, dismiss, clearAll }}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed right-4 bottom-4 left-4 z-40 flex flex-col items-end gap-2 sm:left-auto sm:max-w-sm"
      >
        {items.map((item) => (
          <div
            key={item.id}
            role="status"
            className={`pointer-events-auto flex w-full max-w-[calc(100vw-2rem)] items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm shadow-md sm:w-auto sm:max-w-sm ${TONE_CLASSES[item.tone]}`}
          >
            <span
              className={`mt-0.5 shrink-0 ${item.tone === "success" ? "text-success-border" : ""}`}
            >
              {item.tone === "success" ? <IconCheck /> : <IconAlertCircle />}
            </span>
            <p className="min-w-0 flex-1 break-words leading-snug">{item.message}</p>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              aria-label="Dismiss notification"
              className="shrink-0 rounded p-0.5 text-ink-muted hover:bg-surface-subtle hover:text-ink"
            >
              <IconClose className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
