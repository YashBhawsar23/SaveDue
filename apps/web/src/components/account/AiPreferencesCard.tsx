import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAuth } from "../../auth-hooks.js";
import { invalidateDashboard } from "../../lib/dashboard-invalidation.js";
import { enrichmentApi } from "../../lib/enrichment-api.js";
import { describeQueryError } from "../../lib/data-hooks.js";
import { ApiRequestError, unwrapApiResult, useAuthExpiryRedirect } from "../../lib/query-utils.js";
import { useTrackActiveOperation } from "../../lib/pwa-update-safety.js";
import { Alert } from "../ui/Alert.js";
import { Badge } from "../ui/Badge.js";
import { Button } from "../ui/Button.js";

const CARD_CLASS =
  "rounded-2xl border-2 border-ai-border bg-ai-subtle/60 p-5 shadow-[3px_3px_0_0_rgba(75,43,138,0.08)] sm:p-6";

/**
 * Transparent opt-in AI consent control rendered inside Account settings.
 * Clearly discloses what public extracted fields may be sent, what is never
 * sent, and that disabling cancels pending queued jobs while already-transmitted
 * requests cannot be recalled.
 */
export function AiPreferencesCard() {
  const { account, sessionGeneration, isCurrentSession } = useAuth();
  const userId = account?.user.id ?? "";
  const queryClient = useQueryClient();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const prefsQuery = useQuery({
    queryKey: ["ai-preferences", userId],
    enabled: Boolean(userId),
    queryFn: async ({ signal }) => {
      const capturedGen = sessionGeneration;
      const res = await enrichmentApi.getPreferences(signal);
      if (signal.aborted || res.aborted) {
        throw new DOMException(res.message || "Request was cancelled.", "AbortError");
      }
      if (!isCurrentSession(capturedGen)) {
        throw new DOMException("Session changed before response arrived.", "AbortError");
      }
      if (!res.ok || !res.data) {
        const apiError = new ApiRequestError(res, "Unable to load AI preferences.");
        handleAuthExpiry(apiError, capturedGen);
        throw apiError;
      }
      return res.data;
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (input: { enabled: boolean; capturedGen: number }) =>
      unwrapApiResult(
        await enrichmentApi.updatePreferences(input.enabled),
        "Unable to update AI preferences.",
      ),
    onMutate: () => {
      setNotice(null);
      setError(null);
    },
    onSuccess: (updated, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      queryClient.setQueryData(["ai-preferences", userId], updated);
      void queryClient.invalidateQueries({ queryKey: ["resource-enrichment", userId] });
      void invalidateDashboard(queryClient, userId);
      if (updated.aiEnrichmentEnabled) {
        setNotice("Optional AI enrichment enabled for your account.");
      } else {
        const cancelled = updated.cancelledJobs ?? 0;
        setNotice(
          cancelled > 0
            ? `Optional AI enrichment disabled and ${cancelled} queued request(s) cancelled.`
            : "Optional AI enrichment disabled. Pending work is stopped; already-sent requests cannot be recalled.",
        );
      }
    },
    onError: (err, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(err, vars.capturedGen)) return;
      setError(describeQueryError(err, "Unable to update AI preferences."));
    },
  });

  const data = prefsQuery.data;
  useTrackActiveOperation("ai-preferences-update", updateMutation.isPending);

  return (
    <section aria-labelledby="ai-prefs-heading" className={CARD_CLASS}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ai-prefs-heading" className="text-base font-semibold text-ink">
          Optional AI enrichment
        </h2>
        {data ? (
          <Badge
            tone={
              data.serverAiAvailable ? (data.aiEnrichmentEnabled ? "ai" : "neutral") : "neutral"
            }
          >
            {!data.serverAiAvailable
              ? "Currently unavailable"
              : data.aiEnrichmentEnabled
                ? "Enabled"
                : "Off (opt-in)"}
          </Badge>
        ) : null}
      </div>

      <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
        When enabled and available on the server, SaveDue automatically processes newly extracted
        links (and allows manual enrichment requests) by sending only extracted public webpage
        fields (hostname, title, description, site name, language, and a bounded text excerpt) to
        the configured AI provider to generate summaries, purpose labels, category/tag suggestions,
        next actions, and optional deadline candidates. Enabling this setting does not automatically
        backfill links that were already saved earlier.
      </p>
      <p className="mt-2 text-xs leading-relaxed text-ink-muted">
        Never sent: private notes, passwords, cookies, session tokens, email addresses, user IDs,
        raw query-bearing URLs, private category/tag lists, or full raw HTML. Automated screening
        cannot detect every sensitive value inside webpage text. Disabling stops future and queued
        requests, though a request already transmitted cannot be retroactively recalled.
      </p>

      {notice ? (
        <div className="mt-3">
          <Alert tone="success">
            <p>{notice}</p>
          </Alert>
        </div>
      ) : null}
      {prefsQuery.isError ? (
        <div className="mt-3">
          <Alert tone="error">
            <p>{describeQueryError(prefsQuery.error, "Unable to load AI preferences.")}</p>
          </Alert>
        </div>
      ) : null}
      {error ? (
        <div className="mt-3">
          <Alert tone="error">
            <p>{error}</p>
          </Alert>
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <Button
          variant={data?.aiEnrichmentEnabled ? "secondary" : "primary"}
          size="sm"
          loading={updateMutation.isPending}
          disabled={prefsQuery.isLoading || !data}
          onClick={() => {
            if (!data || updateMutation.isPending) return;
            updateMutation.mutate({
              enabled: !data.aiEnrichmentEnabled,
              capturedGen: sessionGeneration,
            });
          }}
        >
          {data?.aiEnrichmentEnabled ? "Disable AI enrichment" : "Enable AI enrichment"}
        </Button>
        {data && !data.serverAiAvailable ? (
          <span className="text-xs text-ink-muted">
            AI suggestions are currently unavailable. SaveDue continues working manually.
          </span>
        ) : null}
      </div>
    </section>
  );
}
