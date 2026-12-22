import type { ReactNode } from "react";
import { IconAlertCircle, IconCheck } from "./Icons.js";

export type AlertTone = "info" | "success" | "warning" | "error";

const STYLES: Record<AlertTone, string> = {
  info: "border-border-strong bg-surface-subtle text-ink",
  success: "border-success-border bg-success-subtle text-[#0b473c]",
  warning: "border-warning-border bg-warning-subtle text-warning",
  error: "border-danger-border bg-danger-subtle text-danger",
};

export function Alert({
  tone = "info",
  title,
  children,
  className = "",
}: {
  tone?: AlertTone;
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  const role = tone === "error" || tone === "warning" ? "alert" : "status";
  return (
    <div
      role={role}
      aria-live={role === "alert" ? "assertive" : "polite"}
      className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-sm leading-relaxed ${STYLES[tone]} ${className}`}
    >
      <span className="mt-0.5 shrink-0">
        {tone === "success" ? <IconCheck /> : <IconAlertCircle />}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        {title ? <p className="font-semibold">{title}</p> : null}
        <div>{children}</div>
      </div>
    </div>
  );
}
