import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger" | "star";

const TONES: Record<BadgeTone, string> = {
  neutral: "bg-surface-subtle text-ink-secondary border border-border",
  accent: "bg-accent-subtle text-accent border border-success-border",
  success: "bg-success-subtle text-success border border-success-border",
  warning: "bg-warning-subtle text-warning border border-warning-border",
  danger: "bg-danger-subtle text-danger border border-danger-border",
  star: "bg-star-subtle text-star border border-warning-border",
};

export function Badge({
  tone = "neutral",
  className = "",
  children,
}: {
  tone?: BadgeTone;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${TONES[tone]} ${className}`}
    >
      <span className="truncate">{children}</span>
    </span>
  );
}
