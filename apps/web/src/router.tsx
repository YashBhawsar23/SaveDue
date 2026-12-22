import { sanitizeReturnPath } from "@saved-resources/shared/auth-validation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useDirtyGuard } from "./lib/dirty-guard-hooks.js";
import { RouterContext, useRouter, type RouterLocation } from "./router-hooks.js";

function readLocation(): RouterLocation {
  return {
    pathname: window.location.pathname || "/",
    search: window.location.search || "",
  };
}

function readHistoryIndex(): number | null {
  const state = window.history.state as { __srIdx?: unknown } | null;
  return typeof state?.__srIdx === "number" && Number.isInteger(state.__srIdx)
    ? state.__srIdx
    : null;
}

function withHistoryIndex(idx: number): { __srIdx: number } {
  return { __srIdx: idx };
}

interface PendingPopState {
  fromIdx: number;
  toIdx: number | null;
  deltaToTarget: number | null;
  targetUrl: string;
}

export function RouterProvider({ children }: { children: ReactNode }) {
  const [location, setLocation] = useState<RouterLocation>(() => readLocation());
  const { confirmNavigation, setDirty, isDirty, clearPending } = useDirtyGuard();
  const currentIdxRef = useRef<number>(readHistoryIndex() ?? 0);
  const currentPathRef = useRef<string>(`${location.pathname}${location.search}`);
  const internalNavKindRef = useRef<"revert" | "commit" | null>(null);
  const pendingPopRef = useRef<PendingPopState | null>(null);

  // Stamp the initial history entry with a numeric index if missing so Back/Forward
  // dirty-navigation cancellation restores cleanly without duplicate entries.
  useEffect(() => {
    if (readHistoryIndex() === null) {
      // Read live window.location so child mount effects (e.g. token scrubbing on
      // /reset-password) are never overwritten by an initial closure snapshot.
      window.history.replaceState(
        withHistoryIndex(0),
        "",
        `${window.location.pathname}${window.location.search}${window.location.hash}`,
      );
      currentIdxRef.current = 0;
    }
    // Intentionally run once on mount to stamp entry index 0.
  }, []);

  useEffect(() => {
    currentPathRef.current = `${location.pathname}${location.search}`;
  }, [location.pathname, location.search]);

  useEffect(() => {
    const onPopState = () => {
      const targetLoc = readLocation();
      const targetUrl = `${targetLoc.pathname}${targetLoc.search}`;
      const targetIdx = readHistoryIndex();

      // Handle completion of an internal revert (Back/Forward bounce back to dirty page).
      if (internalNavKindRef.current === "revert") {
        internalNavKindRef.current = null;
        const expectedIdx = pendingPopRef.current?.fromIdx ?? currentIdxRef.current;
        if (targetIdx !== null && targetIdx !== expectedIdx) {
          // Another rapid Back/Forward arrived before revert settled; bounce back safely.
          const correction = expectedIdx - targetIdx;
          if (Number.isFinite(correction) && correction !== 0) {
            internalNavKindRef.current = "revert";
            window.history.go(correction);
          }
          return;
        }
        currentIdxRef.current = expectedIdx;
        return;
      }

      // Handle completion of an approved original Back/Forward movement.
      if (internalNavKindRef.current === "commit") {
        internalNavKindRef.current = null;
        pendingPopRef.current = null;
        if (targetIdx !== null) {
          currentIdxRef.current = targetIdx;
        }
        setLocation(targetLoc);
        return;
      }

      // If a dirty confirmation dialog is already open, do not stack or overwrite it.
      // Revert any additional rapid Back/Forward movement back to the active dirty entry.
      if (pendingPopRef.current !== null) {
        const anchorIdx = pendingPopRef.current.fromIdx;
        if (targetIdx !== null && targetIdx !== anchorIdx) {
          const correction = anchorIdx - targetIdx;
          if (Number.isFinite(correction) && correction !== 0) {
            internalNavKindRef.current = "revert";
            window.history.go(correction);
          }
        } else if (targetIdx === null) {
          window.history.replaceState(withHistoryIndex(anchorIdx), "", currentPathRef.current);
        }
        return;
      }

      if (!isDirty()) {
        if (targetIdx !== null) {
          currentIdxRef.current = targetIdx;
        }
        setLocation(targetLoc);
        return;
      }

      const prevIdx = currentIdxRef.current;
      const safeTo = sanitizeReturnPath(targetUrl, "/");

      // Missing or unexpected history index: avoid unsafe history.go() loops and
      // never create duplicate entries; fall back cleanly on confirm.
      if (targetIdx === null || targetIdx === prevIdx) {
        const pending: PendingPopState = {
          fromIdx: prevIdx,
          toIdx: targetIdx,
          deltaToTarget: null,
          targetUrl: safeTo,
        };
        pendingPopRef.current = pending;
        window.history.replaceState(withHistoryIndex(prevIdx), "", currentPathRef.current);
        confirmNavigation(
          () => {
            const active = pendingPopRef.current;
            pendingPopRef.current = null;
            if (!active) return;
            setDirty(false);
            window.history.replaceState(withHistoryIndex(active.fromIdx), "", active.targetUrl);
            currentIdxRef.current = active.fromIdx;
            setLocation(readLocation());
          },
          {
            onCancel: () => {
              pendingPopRef.current = null;
            },
            onCleared: () => {
              pendingPopRef.current = null;
              internalNavKindRef.current = null;
            },
          },
        );
        return;
      }

      const deltaToTarget = targetIdx - prevIdx;
      const revertDelta = prevIdx - targetIdx;

      pendingPopRef.current = {
        fromIdx: prevIdx,
        toIdx: targetIdx,
        deltaToTarget,
        targetUrl: safeTo,
      };

      // Immediately revert to the dirty entry so the original target entry remains
      // untouched in browser history for either cancellation or confirmation.
      internalNavKindRef.current = "revert";
      window.history.go(revertDelta);

      confirmNavigation(
        () => {
          const active = pendingPopRef.current;
          pendingPopRef.current = null;
          if (!active) return;
          setDirty(false);
          if (active.deltaToTarget !== null && active.deltaToTarget !== 0) {
            internalNavKindRef.current = "commit";
            window.history.go(active.deltaToTarget);
          } else {
            window.history.replaceState(withHistoryIndex(active.fromIdx), "", active.targetUrl);
            currentIdxRef.current = active.fromIdx;
            setLocation(readLocation());
          }
        },
        {
          onCancel: () => {
            pendingPopRef.current = null;
          },
          onCleared: () => {
            pendingPopRef.current = null;
            internalNavKindRef.current = null;
          },
        },
      );
    };

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [confirmNavigation, isDirty, setDirty]);

  useEffect(() => {
    const heading = document.querySelector("main h1");
    if (heading instanceof HTMLElement) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: false });
    }
  }, [location.pathname]);

  const navigate = useCallback(
    (to: string, options?: { replace?: boolean; bypassDirty?: boolean }) => {
      const safeTo = sanitizeReturnPath(to, "/");
      const perform = () => {
        pendingPopRef.current = null;
        internalNavKindRef.current = null;
        if (options?.replace) {
          window.history.replaceState(withHistoryIndex(currentIdxRef.current), "", safeTo);
        } else {
          const nextIdx = currentIdxRef.current + 1;
          window.history.pushState(withHistoryIndex(nextIdx), "", safeTo);
          currentIdxRef.current = nextIdx;
        }
        setLocation(readLocation());
      };

      if (options?.bypassDirty || options?.replace) {
        clearPending();
        perform();
        return;
      }
      confirmNavigation(perform, {
        onCancel: () => {
          pendingPopRef.current = null;
        },
        onCleared: () => {
          pendingPopRef.current = null;
          internalNavKindRef.current = null;
        },
      });
    },
    [clearPending, confirmNavigation],
  );

  return <RouterContext.Provider value={{ location, navigate }}>{children}</RouterContext.Provider>;
}

interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  to: string;
  replace?: boolean;
}

export function Link({ to, replace, onClick, children, ...rest }: LinkProps) {
  const { navigate } = useRouter();
  const safeTo = sanitizeReturnPath(to, "/");

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigate(safeTo, replace ? { replace: true } : undefined);
  };

  return (
    <a href={safeTo} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}
