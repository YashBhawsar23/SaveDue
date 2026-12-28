import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "./Button.js";
import { IconClose } from "./Icons.js";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Module-level modal stack prevents nested focus traps and scroll-lock collisions
// and keeps background content genuinely inert while any dialog is open.
const modalStack: symbol[] = [];
let savedRootInert: boolean | null = null;
let savedBodyOverflow: string | null = null;

function syncBackgroundLock() {
  const root = document.getElementById("root");
  if (modalStack.length > 0) {
    if (savedBodyOverflow === null) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    if (root && savedRootInert === null) {
      savedRootInert = root.hasAttribute("inert");
      root.setAttribute("inert", "");
    }
  } else {
    if (savedBodyOverflow !== null) {
      document.body.style.overflow = savedBodyOverflow;
      savedBodyOverflow = null;
    }
    if (root && savedRootInert !== null) {
      if (!savedRootInert) root.removeAttribute("inert");
      savedRootInert = null;
    }
  }
}

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  maxWidthClass?: string;
  /** Set false while a non-cancellable mutation is in flight. */
  dismissible?: boolean;
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  initialFocusRef,
  maxWidthClass = "max-w-md",
  dismissible = true,
}: ModalProps) {
  const titleId = useId();
  const descId = useId();
  const tokenRef = useRef<symbol>(Symbol("modal"));
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const dismissibleRef = useRef(dismissible);
  const initialFocusRefHolder = useRef(initialFocusRef);

  useEffect(() => {
    onCloseRef.current = onClose;
    dismissibleRef.current = dismissible;
    initialFocusRefHolder.current = initialFocusRef;
  });

  // Focus entry, background inertness, scroll lock, and keyboard trap run strictly
  // on open/close transitions so typing or parent rerenders never reset focus.
  useEffect(() => {
    if (!open) return;

    const token = tokenRef.current;
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modalStack.push(token);
    syncBackgroundLock();

    const focusTimer = window.setTimeout(() => {
      if (modalStack[modalStack.length - 1] !== token) return;
      const explicit = initialFocusRefHolder.current?.current;
      if (explicit && explicit.isConnected && !explicit.matches(":disabled")) {
        explicit.focus();
        return;
      }
      const first =
        bodyRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ??
        panelRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (first ?? panelRef.current)?.focus();
    }, 0);

    const onKeyDown = (event: KeyboardEvent) => {
      if (modalStack[modalStack.length - 1] !== token) return;
      if (event.key === "Escape") {
        if (!dismissibleRef.current) {
          event.preventDefault();
          return;
        }
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusables = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (focusables.length === 0) {
        event.preventDefault();
        panelRef.current.focus();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || active === panelRef.current || !panelRef.current.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !panelRef.current.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", onKeyDown);
      const idx = modalStack.lastIndexOf(token);
      if (idx >= 0) modalStack.splice(idx, 1);
      syncBackgroundLock();

      const opener = openerRef.current;
      if (opener && opener.isConnected && !opener.matches(":disabled")) {
        opener.focus();
      }
      openerRef.current = null;
    };
  }, [open]);

  if (!open) return null;

  const content = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-3 sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && dismissibleRef.current) {
          onCloseRef.current();
        }
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={`flex max-h-[calc(100dvh-1.5rem)] w-full ${maxWidthClass} flex-col overflow-hidden rounded-2xl border-2 border-ink bg-surface shadow-[6px_6px_0_0_var(--color-ink)] outline-none sm:max-h-[calc(100dvh-2rem)]`}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <h2 id={titleId} className="break-words text-lg font-semibold tracking-tight text-ink">
              {title}
            </h2>
            {description ? (
              <p
                id={descId}
                className="mt-1.5 break-words text-sm leading-relaxed text-ink-secondary"
              >
                {description}
              </p>
            ) : null}
          </div>
          <Button
            variant="ghost"
            size="icon"
            disabled={!dismissible}
            onClick={() => {
              if (dismissibleRef.current) onCloseRef.current();
            }}
            aria-label="Close dialog"
            className="shrink-0 -mt-1 -mr-1"
          >
            <IconClose />
          </Button>
        </div>

        {children !== undefined && children !== null ? (
          <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
            {children}
          </div>
        ) : null}

        {footer ? (
          <div className="shrink-0 border-t border-border bg-surface px-5 py-3.5 sm:px-6">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );

  return createPortal(content, document.body);
}

export interface ConfirmDialogProps {
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  children?: ReactNode;
}

export function ConfirmDialog({
  open,
  onCancel,
  onConfirm,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
  busy = false,
  children,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      description={description}
      dismissible={!busy}
      {...(destructive ? { initialFocusRef: cancelRef } : {})}
      footer={
        <div className="flex flex-wrap justify-end gap-2.5">
          <Button ref={cancelRef} variant="secondary" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button variant={destructive ? "danger" : "primary"} onClick={onConfirm} loading={busy}>
            {confirmLabel}
          </Button>
        </div>
      }
    >
      {children ?? null}
    </Modal>
  );
}
