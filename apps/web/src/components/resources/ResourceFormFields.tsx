import { MAX_TAGS_PER_RESOURCE } from "@saved-resources/shared/organisation-validation";
import type { DictionaryItem } from "../../lib/organisation-api.js";
import { Button } from "../ui/Button.js";
import { FormField, Select } from "../ui/Field.js";

export function CategorySelect({
  id,
  label = "Category",
  value,
  onChange,
  categories,
  resolvedById,
  disabled = false,
  error,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  allowNone = true,
  noneLabel = "No category",
  hint,
}: {
  id: string;
  label?: string;
  value: string;
  onChange: (value: string) => void;
  categories: DictionaryItem[];
  resolvedById?: Map<string, DictionaryItem>;
  disabled?: boolean;
  error?: string;
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  onLoadMore?: () => void;
  allowNone?: boolean;
  noneLabel?: string;
  hint?: string;
}) {
  const inList = !value || categories.some((c) => c.id === value);
  const resolved = value ? resolvedById?.get(value) : undefined;

  return (
    <FormField
      id={id}
      label={label}
      {...(error ? { error } : {})}
      {...(hint ? { hint } : {})}
      labelExtra={
        hasNextPage && onLoadMore ? (
          <button
            type="button"
            onClick={onLoadMore}
            disabled={isFetchingNextPage || disabled}
            className="text-xs font-medium text-accent underline underline-offset-2 hover:text-accent-hover disabled:opacity-50"
          >
            {isFetchingNextPage ? "Loading..." : "Load more categories"}
          </button>
        ) : null
      }
    >
      {(ariaProps) => (
        <Select
          {...ariaProps}
          value={value}
          disabled={disabled}
          hasError={Boolean(error)}
          onChange={(e) => onChange(e.target.value)}
        >
          {allowNone ? <option value="">{noneLabel}</option> : null}
          {!inList ? (
            <option value={value}>
              {resolved ? resolved.name : "Assigned category (unavailable)"}
            </option>
          ) : null}
          {categories.map((cat) => (
            <option key={cat.id} value={cat.id}>
              {cat.name}
            </option>
          ))}
        </Select>
      )}
    </FormField>
  );
}

export function TagSelector({
  idPrefix,
  label = "Tags",
  selectedIds,
  onChange,
  tags,
  resolvedById,
  disabled = false,
  error,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
}: {
  idPrefix: string;
  label?: string;
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  tags: DictionaryItem[];
  resolvedById?: Map<string, DictionaryItem>;
  disabled?: boolean;
  error?: string;
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  onLoadMore?: () => void;
}) {
  const atLimit = selectedIds.length >= MAX_TAGS_PER_RESOURCE;

  // Include selected tags that live outside the loaded first page so users can
  // still see their real names and remove them without losing assignments.
  const loadedIdSet = new Set(tags.map((t) => t.id));
  const extraSelected = selectedIds
    .filter((id) => !loadedIdSet.has(id))
    .map(
      (id) =>
        resolvedById?.get(id) ?? {
          id,
          name: "Assigned tag",
          version: 1,
          createdAt: "",
          updatedAt: "",
        },
    );
  const displayedTags = [...extraSelected, ...tags];

  const toggle = (tagId: string) => {
    if (selectedIds.includes(tagId)) {
      onChange(selectedIds.filter((id) => id !== tagId));
      return;
    }
    if (atLimit) return;
    onChange([...selectedIds, tagId]);
  };

  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <legend className="text-sm font-medium text-ink">{label}</legend>
        <span className="text-xs text-ink-muted">
          {selectedIds.length} / {MAX_TAGS_PER_RESOURCE} selected
        </span>
      </div>

      {displayedTags.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border bg-surface-subtle/60 px-3 py-2.5 text-xs text-ink-muted">
          No tags created yet. You can add tags from the Tags section anytime.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {displayedTags.map((tag) => {
            const checked = selectedIds.includes(tag.id);
            const blocked = !checked && atLimit;
            const inputId = `${idPrefix}-tag-${tag.id}`;
            return (
              <label
                key={tag.id}
                htmlFor={inputId}
                className={`inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium select-none transition-none has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${
                  checked
                    ? "border-accent bg-accent-subtle text-accent"
                    : blocked
                      ? "cursor-not-allowed border-border bg-surface-subtle text-ink-muted opacity-60"
                      : "border-border-strong bg-surface text-ink-secondary hover:bg-surface-subtle hover:text-ink"
                }`}
              >
                <input
                  id={inputId}
                  type="checkbox"
                  checked={checked}
                  disabled={disabled || blocked}
                  onChange={() => toggle(tag.id)}
                  className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded accent-accent focus-visible:outline-none disabled:cursor-not-allowed"
                />
                <span className="max-w-[180px] truncate">{tag.name}</span>
              </label>
            );
          })}
        </div>
      )}

      {hasNextPage && onLoadMore ? (
        <div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onLoadMore}
            loading={Boolean(isFetchingNextPage)}
            disabled={disabled}
            className="px-2 text-accent hover:text-accent-hover"
          >
            {isFetchingNextPage ? "Loading tags..." : "Load more tags"}
          </Button>
        </div>
      ) : null}

      {atLimit ? (
        <p className="text-xs text-warning">
          Maximum of {MAX_TAGS_PER_RESOURCE} tags per link reached.
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs font-medium text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
