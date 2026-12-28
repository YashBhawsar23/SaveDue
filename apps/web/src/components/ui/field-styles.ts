export const INPUT_BASE_CLASS =
  "block w-full rounded-xl border border-border-control bg-surface px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted hover:border-border-control-hover focus:border-accent focus:outline-2 focus:outline-offset-0 focus:outline-accent disabled:cursor-not-allowed disabled:border-border disabled:bg-surface-subtle disabled:text-ink-muted";

export function inputClassName(hasError = false, extra = ""): string {
  return [
    INPUT_BASE_CLASS,
    hasError ? "border-danger hover:border-danger focus:border-danger focus:outline-danger" : "",
    extra,
  ]
    .filter(Boolean)
    .join(" ");
}
