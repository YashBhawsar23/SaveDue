export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-outline";
export type ButtonSize = "sm" | "md" | "icon";

const BASE =
  "inline-flex items-center justify-center gap-1.5 rounded-xl font-semibold whitespace-nowrap transition-[background-color,border-color,color,box-shadow,transform] duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-55 disabled:shadow-none";

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "border-2 border-ink bg-accent text-accent-ink shadow-[2px_2px_0_0_var(--color-ink)] hover:bg-accent-hover active:translate-x-[1px] active:translate-y-[1px] active:shadow-none focus-visible:outline-accent",
  secondary:
    "border border-border-control bg-surface text-ink hover:border-ink hover:bg-surface-subtle focus-visible:outline-accent",
  ghost: "text-ink-secondary hover:bg-surface-subtle hover:text-ink focus-visible:outline-accent",
  danger:
    "border-2 border-ink bg-danger text-white shadow-[2px_2px_0_0_var(--color-ink)] hover:bg-danger-hover active:translate-x-[1px] active:translate-y-[1px] active:shadow-none focus-visible:outline-danger",
  "danger-outline":
    "border border-danger-border bg-danger-subtle text-danger hover:bg-danger-soft-hover focus-visible:outline-danger",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "px-3 py-1.5 text-xs min-h-[32px]",
  md: "px-4 py-2 text-sm min-h-[40px]",
  icon: "h-9 w-9 p-0 text-sm",
};

export function buttonClassName({
  variant = "primary",
  size = "md",
  fullWidth = false,
  className = "",
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string;
} = {}): string {
  return [BASE, VARIANTS[variant], SIZES[size], fullWidth ? "w-full" : "", className]
    .filter(Boolean)
    .join(" ");
}
