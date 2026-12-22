import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ToastContext, type ToastItem, type ToastTone } from "./toast-hooks.js";
import { IconCheck, IconClose, IconAlertCircle } from "./Icons.js";

const TONE_CLASSES: Record<ToastTone, string> = {
  success: "border-success-border bg-surface text-ink",
  info: "border-border-strong bg-surface text-ink",
  error: "border-danger-border bg-danger-subtle text-danger",
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clearAll = useCallback(() => {
    setItems([]);
  }, []);

  const push = useCallback((message: string, tone: ToastTone = "info") => {
    const id = Date.now() + Math.floor(Math.random() * 10_000);
    setItems((prev) => [...prev.slice(-2), { id, message, tone }]);
  }, []);

  useEffect(() => {
    if (items.length === 0) return;
    const timers = items.map((item) =>
      window.setTimeout(() => {
        setItems((prev) => prev.filter((entry) => entry.id !== item.id));
      }, 5000),
    );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [items]);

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
            <span className={`mt-0.5 shrink-0 ${item.tone === "success" ? "text-accent" : ""}`}>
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
