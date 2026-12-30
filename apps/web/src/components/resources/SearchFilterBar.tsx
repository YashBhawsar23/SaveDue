import {
  RESOURCE_SORT_VALUES,
  SEARCH_DATE_MAX,
  SEARCH_DATE_MIN,
  SEARCH_QUERY_MAX_CODE_POINTS,
  SEARCH_TAG_FILTER_MAX,
  UNCATEGORISED_FILTER_VALUE,
  isValidCalendarDate,
  normalizeSearchQuery,
  type ResourceSort,
} from "@saved-resources/shared/search-validation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import type { DictionaryItem } from "../../lib/organisation-api.js";
import {
  EMPTY_LIBRARY_SEARCH_STATE,
  SORT_LABELS,
  canonicalSearchCacheKey,
  countActiveFilters,
  hasActiveSearchOrFilters,
  type LibrarySearchState,
} from "../../lib/search-params.js";
import { Alert } from "../ui/Alert.js";
import { Button } from "../ui/Button.js";
import { FormField, Select, TextInput } from "../ui/Field.js";
import { IconClose, IconFilter, IconSearch } from "../ui/Icons.js";
import { Modal } from "../ui/Modal.js";

const SEARCH_DEBOUNCE_MS = 300;

interface SearchFilterBarProps {
  searchState: LibrarySearchState;
  onCommit: (next: LibrarySearchState, options?: { replace?: boolean }) => void;
  categories: DictionaryItem[];
  categoriesHasNextPage: boolean;
  categoriesFetchingNext: boolean;
  onLoadMoreCategories: () => void;
  tags: DictionaryItem[];
  tagsHasNextPage: boolean;
  tagsFetchingNext: boolean;
  onLoadMoreTags: () => void;
  timezone: string;
  disabled?: boolean;
}

export function SearchFilterBar({
  searchState,
  onCommit,
  categories,
  categoriesHasNextPage,
  categoriesFetchingNext,
  onLoadMoreCategories,
  tags,
  tagsHasNextPage,
  tagsFetchingNext,
  onLoadMoreTags,
  timezone,
  disabled = false,
}: SearchFilterBarProps) {
  const [draftQ, setDraftQ] = useState(searchState.q);
  const [draftSavedFrom, setDraftSavedFrom] = useState(searchState.savedFrom ?? "");
  const [draftSavedTo, setDraftSavedTo] = useState(searchState.savedTo ?? "");
  const [qError, setQError] = useState<string | null>(null);
  const [dateError, setDateError] = useState<string | null>(null);
  const [tagLimitError, setTagLimitError] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [mobileModalOpen, setMobileModalOpen] = useState(false);
  const [prevUrlQ, setPrevUrlQ] = useState(searchState.q);
  const [prevUrlSavedFrom, setPrevUrlSavedFrom] = useState(searchState.savedFrom ?? "");
  const [prevUrlSavedTo, setPrevUrlSavedTo] = useState(searchState.savedTo ?? "");

  const composingRef = useRef(false);
  const debounceRef = useRef<number | undefined>(undefined);
  const searchStateRef = useRef(searchState);

  const cancelDebounce = useCallback(() => {
    if (debounceRef.current !== undefined) {
      window.clearTimeout(debounceRef.current);
      debounceRef.current = undefined;
    }
  }, []);

  useEffect(() => {
    searchStateRef.current = searchState;
  }, [searchState]);

  // Synchronise input draft when URL changes via Back/Forward, reset, or account switch.
  if (searchState.q !== prevUrlQ) {
    setPrevUrlQ(searchState.q);
    setDraftQ(searchState.q);
    setQError(null);
  }
  const urlSavedFrom = searchState.savedFrom ?? "";
  if (urlSavedFrom !== prevUrlSavedFrom) {
    setPrevUrlSavedFrom(urlSavedFrom);
    setDraftSavedFrom(urlSavedFrom);
    setDateError(null);
  }
  const urlSavedTo = searchState.savedTo ?? "";
  if (urlSavedTo !== prevUrlSavedTo) {
    setPrevUrlSavedTo(urlSavedTo);
    setDraftSavedTo(urlSavedTo);
    setDateError(null);
  }

  // Cancel any stale pending debounce whenever the committed URL search state changes
  // externally (e.g. Back/Forward, reset, or external link navigation) so it cannot
  // overwrite newly restored history state.
  const searchKey = canonicalSearchCacheKey(searchState);
  useEffect(() => {
    cancelDebounce();
  }, [searchKey, cancelDebounce]);

  useEffect(() => {
    return () => {
      cancelDebounce();
    };
  }, [cancelDebounce]);

  const commitQueryText = (raw: string, replace: boolean) => {
    const res = normalizeSearchQuery(raw);
    if (!res.valid) {
      setQError(res.error);
      return;
    }
    setQError(null);
    const current = searchStateRef.current;
    if (res.normalized === current.q) return;
    onCommit({ ...current, q: res.normalized }, { replace });
  };

  const commitFilterPatch = (patch: Partial<LibrarySearchState>, replace = false) => {
    const hadPendingDebounce = debounceRef.current !== undefined;
    cancelDebounce();
    const current = searchStateRef.current;
    let nextQ = current.q;
    if (hadPendingDebounce && !composingRef.current) {
      const parsedDraft = normalizeSearchQuery(draftQ);
      if (parsedDraft.valid) {
        nextQ = parsedDraft.normalized;
        setQError(null);
      }
    }
    onCommit({ ...current, q: nextQ, ...patch }, { replace });
  };

  const scheduleDebouncedSearch = (value: string) => {
    cancelDebounce();
    const validation = normalizeSearchQuery(value);
    if (!validation.valid) {
      setQError(validation.error);
      return;
    }
    setQError(null);
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = undefined;
      if (!composingRef.current) {
        commitQueryText(value, true);
      }
    }, SEARCH_DEBOUNCE_MS);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      event.key === "Enter" &&
      (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229)
    ) {
      event.preventDefault();
    }
  };

  const handleSearchSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (composingRef.current) return;
    cancelDebounce();
    commitQueryText(draftQ, false);
  };

  const handleClearSearch = () => {
    cancelDebounce();
    setDraftQ("");
    setQError(null);
    if (searchState.q !== "") {
      onCommit({ ...searchState, q: "" }, { replace: false });
    }
  };

  const handleClearAll = () => {
    cancelDebounce();
    setDraftQ("");
    setDraftSavedFrom("");
    setDraftSavedTo("");
    setQError(null);
    setDateError(null);
    setTagLimitError(null);
    onCommit(EMPTY_LIBRARY_SEARCH_STATE, { replace: false });
  };

  const handleDateChange = (field: "savedFrom" | "savedTo", value: string) => {
    const trimmed = value.trim();
    const nextFromDraft = field === "savedFrom" ? trimmed : draftSavedFrom.trim();
    const nextToDraft = field === "savedTo" ? trimmed : draftSavedTo.trim();
    if (field === "savedFrom") setDraftSavedFrom(value);
    else setDraftSavedTo(value);

    if (nextFromDraft && !isValidCalendarDate(nextFromDraft)) {
      setDateError(
        `Start date must be a valid date between ${SEARCH_DATE_MIN} and ${SEARCH_DATE_MAX}.`,
      );
      return;
    }
    if (nextToDraft && !isValidCalendarDate(nextToDraft)) {
      setDateError(
        `End date must be a valid date between ${SEARCH_DATE_MIN} and ${SEARCH_DATE_MAX}.`,
      );
      return;
    }
    const nextFrom = nextFromDraft || null;
    const nextTo = nextToDraft || null;
    if (nextFrom && nextTo && nextFrom > nextTo) {
      setDateError("End date must not be earlier than start date.");
      return;
    }
    setDateError(null);
    commitFilterPatch({ savedFrom: nextFrom, savedTo: nextTo });
  };

  const toggleTagFilter = (tagId: string) => {
    const exists = searchState.tagIds.includes(tagId);
    if (!exists && searchState.tagIds.length >= SEARCH_TAG_FILTER_MAX) {
      setTagLimitError(
        `You can filter by up to ${SEARCH_TAG_FILTER_MAX} tags at once. Remove a tag to select another.`,
      );
      return;
    }
    setTagLimitError(null);
    const nextTags = exists
      ? searchState.tagIds.filter((id) => id !== tagId)
      : [...searchState.tagIds, tagId].sort();
    commitFilterPatch({ tagIds: nextTags });
  };

  const isAllView = searchState.status === null && searchState.isFavourite === null;
  const isActiveView = searchState.status === "active" && searchState.isFavourite === null;
  const isFavView = searchState.isFavourite === true && searchState.status === null;
  const isArchivedView = searchState.status === "archived" && searchState.isFavourite === null;

  const filterCount = countActiveFilters(searchState);
  const anyActive = hasActiveSearchOrFilters(searchState);
  const atTagFilterLimit = searchState.tagIds.length >= SEARCH_TAG_FILTER_MAX;
  const categoryNameById = new Map(categories.map((c) => [c.id, c.name]));
  const tagNameById = new Map(tags.map((t) => [t.id, t.name]));

  const renderFilterFields = (idPrefix: string) => (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <FormField
          id={`${idPrefix}-category`}
          label="Category"
          labelExtra={
            categoriesHasNextPage ? (
              <button
                type="button"
                onClick={onLoadMoreCategories}
                disabled={categoriesFetchingNext || disabled}
                className="text-xs font-medium text-accent underline underline-offset-2 hover:text-accent-hover disabled:opacity-50"
              >
                {categoriesFetchingNext ? "Loading..." : "Load more"}
              </button>
            ) : null
          }
        >
          {(ariaProps) => (
            <Select
              {...ariaProps}
              disabled={disabled}
              value={searchState.categoryId ?? ""}
              onChange={(e) => commitFilterPatch({ categoryId: e.target.value || null })}
            >
              <option value="">All categories</option>
              <option value={UNCATEGORISED_FILTER_VALUE}>Uncategorised</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
              {searchState.categoryId &&
              searchState.categoryId !== UNCATEGORISED_FILTER_VALUE &&
              !categoryNameById.has(searchState.categoryId) ? (
                <option value={searchState.categoryId}>Selected category</option>
              ) : null}
            </Select>
          )}
        </FormField>

        <FormField
          id={`${idPrefix}-saved-from`}
          label="Saved from"
          hint={`Inclusive (${timezone})`}
        >
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              type="date"
              min={SEARCH_DATE_MIN}
              max={SEARCH_DATE_MAX}
              disabled={disabled}
              value={draftSavedFrom}
              onChange={(e) => handleDateChange("savedFrom", e.target.value)}
            />
          )}
        </FormField>

        <FormField id={`${idPrefix}-saved-to`} label="Saved to" hint={`Inclusive (${timezone})`}>
          {(ariaProps) => (
            <TextInput
              {...ariaProps}
              type="date"
              min={SEARCH_DATE_MIN}
              max={SEARCH_DATE_MAX}
              disabled={disabled}
              value={draftSavedTo}
              onChange={(e) => handleDateChange("savedTo", e.target.value)}
            />
          )}
        </FormField>
      </div>

      {dateError ? (
        <Alert tone="error">
          <p>{dateError}</p>
        </Alert>
      ) : null}

      <fieldset className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <legend className="text-sm font-medium text-ink">
            Tags{" "}
            <span className="text-xs font-normal text-ink-muted">
              (match ALL selected · {searchState.tagIds.length}/{SEARCH_TAG_FILTER_MAX})
            </span>
          </legend>
          {tagsHasNextPage ? (
            <button
              type="button"
              onClick={onLoadMoreTags}
              disabled={tagsFetchingNext || disabled}
              className="text-xs font-medium text-accent underline underline-offset-2 hover:text-accent-hover disabled:opacity-50"
            >
              {tagsFetchingNext ? "Loading..." : "Load more tags"}
            </button>
          ) : null}
        </div>
        {tagLimitError ? (
          <Alert tone="error">
            <p>{tagLimitError}</p>
          </Alert>
        ) : atTagFilterLimit ? (
          <p role="status" aria-live="polite" className="text-xs text-ink-secondary">
            Maximum of {SEARCH_TAG_FILTER_MAX} tags selected. Uncheck a tag to choose another.
          </p>
        ) : null}
        {tags.length === 0 ? (
          <p className="text-xs text-ink-muted">No tags created yet.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {tags.map((tag) => {
              const checked = searchState.tagIds.includes(tag.id);
              const tagDisabled = disabled || (!checked && atTagFilterLimit);
              return (
                <label
                  key={tag.id}
                  className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-none focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent ${
                    checked
                      ? "cursor-pointer border-accent bg-accent-subtle text-accent"
                      : tagDisabled
                        ? "cursor-not-allowed border-border bg-surface-subtle text-ink-muted opacity-60"
                        : "cursor-pointer border-border-control bg-surface text-ink-secondary hover:border-ink hover:bg-surface-subtle hover:text-ink"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={tagDisabled}
                    onChange={() => toggleTagFilter(tag.id)}
                    className="h-3.5 w-3.5 accent-accent"
                  />
                  <span className="truncate">{tag.name}</span>
                </label>
              );
            })}
          </div>
        )}
      </fieldset>
    </div>
  );

  return (
    <div className="space-y-3 border-b border-border pb-4">
      {/* Search bar + Sort + Filter toggle */}
      <div className="flex flex-col gap-2.5 md:flex-row md:items-center">
        <form onSubmit={handleSearchSubmit} role="search" className="relative flex flex-1 gap-2">
          <label htmlFor="library-search" className="sr-only">
            Search saved links
          </label>
          <div className="relative min-w-0 flex-1">
            <IconSearch className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-muted" />
            <input
              id="library-search"
              type="search"
              autoComplete="off"
              maxLength={SEARCH_QUERY_MAX_CODE_POINTS + 1}
              placeholder="Search links, tags, or notes…"
              aria-invalid={qError ? "true" : undefined}
              aria-describedby={qError ? "library-search-error" : undefined}
              value={draftQ}
              onCompositionStart={() => {
                composingRef.current = true;
                cancelDebounce();
              }}
              onCompositionEnd={(e) => {
                composingRef.current = false;
                const finalized = e.currentTarget.value;
                setDraftQ(finalized);
                scheduleDebouncedSearch(finalized);
              }}
              onKeyDown={handleSearchKeyDown}
              onChange={(e) => {
                const value = e.target.value;
                setDraftQ(value);
                const nativeComposing =
                  "isComposing" in e.nativeEvent && Boolean(e.nativeEvent.isComposing);
                if (!composingRef.current && !nativeComposing) {
                  scheduleDebouncedSearch(value);
                }
              }}
              className="w-full rounded-xl border border-border-control bg-surface py-2 pr-9 pl-9 text-sm text-ink placeholder:text-ink-muted hover:border-border-control-hover focus:border-accent focus:outline-2 focus:outline-offset-0 focus:outline-accent"
            />
            {draftQ.length > 0 ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={handleClearSearch}
                className="absolute top-1/2 right-1.5 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-ink-muted hover:bg-surface-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
              >
                <IconClose className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
          <Button type="submit" variant="secondary" size="sm" className="shrink-0">
            Search
          </Button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <label htmlFor="library-sort" className="sr-only">
              Sort links
            </label>
            <Select
              id="library-sort"
              aria-label="Sort links"
              value={searchState.sort}
              disabled={disabled}
              onChange={(e) => commitFilterPatch({ sort: e.target.value as ResourceSort })}
              className="min-w-[155px] py-1.5 text-sm"
            >
              {RESOURCE_SORT_VALUES.map((val) => (
                <option key={val} value={val}>
                  {SORT_LABELS[val]}
                </option>
              ))}
            </Select>
          </div>

          {/* Desktop collapsible filter panel toggle */}
          <div className="hidden md:block">
            <Button
              type="button"
              variant={filtersOpen || filterCount > 0 ? "primary" : "secondary"}
              size="sm"
              aria-expanded={filtersOpen}
              aria-controls="desktop-filter-panel"
              onClick={() => setFiltersOpen((prev) => !prev)}
            >
              <IconFilter className="h-3.5 w-3.5" />
              <span>Filters{filterCount > 0 ? ` (${filterCount})` : ""}</span>
            </Button>
          </div>

          {/* Mobile filter modal trigger */}
          <div className="md:hidden">
            <Button
              type="button"
              variant={filterCount > 0 ? "primary" : "secondary"}
              size="sm"
              onClick={() => setMobileModalOpen(true)}
            >
              <IconFilter className="h-3.5 w-3.5" />
              <span>Filters{filterCount > 0 ? ` (${filterCount})` : ""}</span>
            </Button>
          </div>
        </div>
      </div>

      {qError ? (
        <p id="library-search-error" role="alert" className="text-xs font-medium text-danger">
          {qError}
        </p>
      ) : null}

      {/* Server-side lifecycle view shortcuts */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Filter library view"
        >
          {(
            [
              ["All", isAllView, { status: null, isFavourite: null }],
              ["Active", isActiveView, { status: "active" as const, isFavourite: null }],
              ["Favourites", isFavView, { status: null, isFavourite: true }],
              ["Archived", isArchivedView, { status: "archived" as const, isFavourite: null }],
            ] as const
          ).map(([label, active, patch]) => (
            <button
              key={label}
              type="button"
              aria-pressed={active}
              onClick={() => commitFilterPatch({ ...patch })}
              className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                active
                  ? "border border-ink bg-accent text-accent-ink shadow-[2px_2px_0_0_var(--color-ink)]"
                  : "border border-border-control bg-surface text-ink-secondary hover:border-ink hover:bg-surface-subtle hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {anyActive ? (
          <button
            type="button"
            onClick={handleClearAll}
            className="text-xs font-medium text-accent underline underline-offset-2 hover:text-accent-hover"
          >
            Clear all filters
          </button>
        ) : null}
      </div>

      {/* Desktop expandable filter panel */}
      {filtersOpen ? (
        <section
          id="desktop-filter-panel"
          aria-label="Search filters"
          className="hidden rounded-2xl border border-ink/20 bg-surface-subtle p-4 md:block"
        >
          {renderFilterFields("desktop-filter")}
        </section>
      ) : null}

      {/* Active filter summary pills */}
      {anyActive ? (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters">
          {searchState.q ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-0.5 text-xs text-ink-secondary">
              <span className="max-w-[200px] truncate">Query: “{searchState.q}”</span>
              <button
                type="button"
                aria-label="Remove search query filter"
                onClick={handleClearSearch}
                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-ink-muted hover:text-ink"
              >
                <IconClose className="h-3 w-3" />
              </button>
            </span>
          ) : null}
          {searchState.categoryId ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-0.5 text-xs text-ink-secondary">
              <span className="max-w-[180px] truncate">
                Category:{" "}
                {searchState.categoryId === UNCATEGORISED_FILTER_VALUE
                  ? "Uncategorised"
                  : (categoryNameById.get(searchState.categoryId) ?? "Selected")}
              </span>
              <button
                type="button"
                aria-label="Remove category filter"
                onClick={() => commitFilterPatch({ categoryId: null })}
                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-ink-muted hover:text-ink"
              >
                <IconClose className="h-3 w-3" />
              </button>
            </span>
          ) : null}
          {searchState.tagIds.map((tagId) => (
            <span
              key={tagId}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-0.5 text-xs text-ink-secondary"
            >
              <span className="max-w-[160px] truncate">
                Tag: {tagNameById.get(tagId) ?? "Selected"}
              </span>
              <button
                type="button"
                aria-label={`Remove tag filter ${tagNameById.get(tagId) ?? "Selected"}`}
                onClick={() => toggleTagFilter(tagId)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-ink-muted hover:text-ink"
              >
                <IconClose className="h-3 w-3" />
              </button>
            </span>
          ))}
          {searchState.savedFrom || searchState.savedTo ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-0.5 text-xs text-ink-secondary">
              <span>
                Saved: {searchState.savedFrom ?? "any"} → {searchState.savedTo ?? "any"}
              </span>
              <button
                type="button"
                aria-label="Remove date range filter"
                onClick={() => {
                  setDraftSavedFrom("");
                  setDraftSavedTo("");
                  setDateError(null);
                  commitFilterPatch({ savedFrom: null, savedTo: null });
                }}
                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-ink-muted hover:text-ink"
              >
                <IconClose className="h-3 w-3" />
              </button>
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Mobile filter dialog */}
      <Modal
        open={mobileModalOpen}
        onClose={() => setMobileModalOpen(false)}
        title="Filter links"
        description="Combine filters to narrow down your library — results match all selected filters."
        footer={
          <div className="flex flex-wrap justify-between gap-2">
            <Button variant="ghost" size="sm" onClick={handleClearAll} disabled={!anyActive}>
              Clear all
            </Button>
            <Button variant="primary" size="sm" onClick={() => setMobileModalOpen(false)}>
              Done
            </Button>
          </div>
        }
      >
        {renderFilterFields("mobile-filter")}
      </Modal>
    </div>
  );
}
