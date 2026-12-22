import { createContext, useContext } from "react";

export interface ConfirmNavigationCallbacks {
  onCancel?: () => void;
  onCleared?: () => void;
}

export interface DirtyGuardContextValue {
  setDirty: (dirty: boolean) => void;
  isDirty: () => boolean;
  confirmNavigation: (onProceed: () => void, callbacks?: ConfirmNavigationCallbacks) => void;
  clearPending: () => void;
}

export const DirtyGuardContext = createContext<DirtyGuardContextValue | null>(null);

export function useDirtyGuard(): DirtyGuardContextValue {
  const ctx = useContext(DirtyGuardContext);
  if (!ctx) {
    return {
      setDirty: () => {},
      isDirty: () => false,
      confirmNavigation: (onProceed) => onProceed(),
      clearPending: () => {},
    };
  }
  return ctx;
}
