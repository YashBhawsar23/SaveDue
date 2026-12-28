import type { ReactNode } from "react";

export type BadgeTone =
  "neutral" | "accent" | "success" | "warning" | "danger" | "star" | "ai" | "info";

const TONES: Record<BadgeTone, string> = {
  neutral: "bg-surface-subtle text-ink-secondary border border-border",
  accent: "bg-accent-subtle text-info border border-accent-border",
  info: "bg-info-subtle text-info border border-info-border",
  ai: "bg-ai-subtle text-ai border border-ai-border",
  success: "bg-success-subtle text-success border border-success-border",
  warning: "bg-warning-subtle text-warning border border-warning-border",
  danger: "bg-danger-subtle text-danger border border-danger-border",
  star: "bg-brand-yellow-soft text-star border border-brand-yellow",
};

export function Badge({
  tone = "neutral",
  icon,
  className = "",
  children,
}: {
  tone?: BadgeTone;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${TONES[tone]} ${className}`}
    >
      {icon ? <span className="shrink-0">{icon}</span> : null}
      <span className="truncate">{children}</span>
    </span>
  );
}
