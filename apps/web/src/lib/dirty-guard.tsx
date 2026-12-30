import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ConfirmDialog } from "../components/ui/Modal.js";
import { DirtyGuardContext, type ConfirmNavigationCallbacks } from "./dirty-guard-hooks.js";
import { useTrackUnsavedWork } from "./pwa-update-safety.js";

interface PendingNavigation {
  onProceed: () => void;
  onCancel?: (() => void) | undefined;
  onCleared?: (() => void) | undefined;
}

export function DirtyGuardProvider({ children }: { children: ReactNode }) {
  const dirtyRef = useRef(false);
  const [dirtyActive, setDirtyActive] = useState(false);
  useTrackUnsavedWork("dirty-guard", dirtyActive);
  const [pendingNav, setPendingNav] = useState<PendingNavigation | null>(null);
  const pendingNavRef = useRef<PendingNavigation | null>(null);

  const setDirty = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
    setDirtyActive(dirty);
  }, []);

  const isDirty = useCallback(() => dirtyRef.current, []);

  const clearPending = useCallback(() => {
    const existing = pendingNavRef.current;
    pendingNavRef.current = null;
    dirtyRef.current = false;
    setDirtyActive(false);
    setPendingNav(null);
    existing?.onCleared?.();
  }, []);

  const confirmNavigation = useCallback(
    (onProceed: () => void, callbacks?: ConfirmNavigationCallbacks) => {
      if (!dirtyRef.current) {
        onProceed();
        return;
      }
      const next: PendingNavigation = {
        onProceed,
        ...(callbacks?.onCancel ? { onCancel: callbacks.onCancel } : {}),
        ...(callbacks?.onCleared ? { onCleared: callbacks.onCleared } : {}),
      };
      pendingNavRef.current = next;
      setPendingNav(next);
    },
    [],
  );

  // Attach beforeunload strictly while meaningful unsaved edits exist.
  useEffect(() => {
    if (!dirtyActive) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirtyActive]);

  return (
    <DirtyGuardContext.Provider value={{ setDirty, isDirty, confirmNavigation, clearPending }}>
      {children}
      <ConfirmDialog
        open={pendingNav !== null}
        title="Discard unsaved changes?"
        description="You have unsaved changes on this page. Leaving now will discard them."
        confirmLabel="Discard changes"
        cancelLabel="Stay on page"
        destructive
        onCancel={() => {
          const existing = pendingNavRef.current;
          pendingNavRef.current = null;
          setPendingNav(null);
          existing?.onCancel?.();
        }}
        onConfirm={() => {
          const existing = pendingNavRef.current;
          pendingNavRef.current = null;
          dirtyRef.current = false;
          setDirtyActive(false);
          setPendingNav(null);
          existing?.onProceed();
        }}
      />
    </DirtyGuardContext.Provider>
  );
}
