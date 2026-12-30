import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAuth } from "../../auth-hooks.js";
import { describeQueryError } from "../../lib/data-hooks.js";
import { notificationsApi, type NotificationPreferencesDto } from "../../lib/notifications-api.js";
import { queryKeys } from "../../lib/query-keys.js";
import { ApiRequestError, unwrapApiResult, useAuthExpiryRedirect } from "../../lib/query-utils.js";
import { useTrackActiveOperation } from "../../lib/pwa-update-safety.js";
import { Alert } from "../ui/Alert.js";
import { Badge } from "../ui/Badge.js";
import { useToast } from "../ui/toast-hooks.js";

export function NotificationPreferencesCard() {
  const { account, sessionGeneration, isCurrentSession } = useAuth();
  const userId = account?.user.id ?? "";
  const queryClient = useQueryClient();
  const handleAuthExpiry = useAuthExpiryRedirect();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);

  const prefsQuery = useQuery({
    queryKey: queryKeys.notificationPreferences(userId),
    enabled: Boolean(userId),
    queryFn: async ({ signal }) => {
      const capturedGen = sessionGeneration;
      const res = await notificationsApi.getPreferences(signal);
      if (signal.aborted || res.aborted) {
        throw new DOMException(res.message || "Request was cancelled.", "AbortError");
      }
      if (!isCurrentSession(capturedGen)) {
        throw new DOMException("Session changed before response arrived.", "AbortError");
      }
      if (!res.ok || !res.data) {
        const apiError = new ApiRequestError(res, "Unable to load notification preferences.");
        handleAuthExpiry(apiError, capturedGen);
        throw apiError;
      }
      return res.data;
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (input: {
      patch: { inAppRemindersEnabled?: boolean; emailRemindersEnabled?: boolean };
      capturedGen: number;
    }) =>
      unwrapApiResult(
        await notificationsApi.updatePreferences(input.patch),
        "Unable to update notification preferences.",
      ),
    onMutate: () => setError(null),
    onSuccess: (updated: NotificationPreferencesDto, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      queryClient.setQueryData(queryKeys.notificationPreferences(userId), updated);
      toast.push("Notification preferences saved.", "success");
    },
    onError: (err, vars) => {
      if (!isCurrentSession(vars.capturedGen)) return;
      if (handleAuthExpiry(err, vars.capturedGen)) return;
      setError(describeQueryError(err, "Unable to update notification preferences."));
    },
  });

  const prefs = prefsQuery.data;
  useTrackActiveOperation("notification-preferences-update", updateMutation.isPending);

  return (
    <section
      aria-labelledby="notification-preferences-heading"
      className="space-y-4 rounded-2xl border border-ink/20 bg-surface p-5 shadow-[3px_3px_0_0_rgba(33,25,21,0.07)] sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="notification-preferences-heading" className="text-base font-semibold text-ink">
            Reminder notifications
          </h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Choose how SaveDue notifies you when a scheduled revisit reminder becomes due. Account
            verification, password reset, and security emails are always sent separately.
          </p>
        </div>
        {prefs && !prefs.reminderEmailConfigured ? (
          <Badge tone="neutral">Email delivery disabled</Badge>
        ) : null}
      </div>

      {error ? (
        <Alert tone="error">
          <p>{error}</p>
        </Alert>
      ) : null}

      {prefsQuery.isLoading ? (
        <p className="text-sm text-ink-muted">Loading notification preferences…</p>
      ) : prefsQuery.isError ? (
        <Alert tone="error">
          <p>{describeQueryError(prefsQuery.error, "Unable to load notification preferences.")}</p>
        </Alert>
      ) : prefs ? (
        <div className="space-y-4 border-t border-border pt-4">
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 rounded border-border-strong accent-accent"
              checked={prefs.inAppRemindersEnabled}
              disabled={updateMutation.isPending}
              onChange={(e) =>
                updateMutation.mutate({
                  patch: { inAppRemindersEnabled: e.target.checked },
                  capturedGen: sessionGeneration,
                })
              }
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-ink">
                In-app reminder notifications
              </span>
              <span className="block text-xs text-ink-secondary">
                Show due reminders in your SaveDue notification inbox (enabled by default).
              </span>
            </span>
          </label>

          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 rounded border-border-strong accent-accent"
              checked={prefs.emailRemindersEnabled}
              disabled={updateMutation.isPending}
              onChange={(e) =>
                updateMutation.mutate({
                  patch: { emailRemindersEnabled: e.target.checked },
                  capturedGen: sessionGeneration,
                })
              }
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-ink">
                Optional reminder emails (opt-in)
              </span>
              <span className="block text-xs text-ink-secondary">
                Send a reminder email when a scheduled reminder becomes due. Emails include the
                saved link&apos;s title, website name, a short description when available, and a
                link to open it in SaveDue. Private notes are never included.
              </span>
              {!prefs.emailVerified ? (
                <span className="mt-1 block text-xs text-ink-muted">
                  Verify your email address before reminder emails can be delivered.
                </span>
              ) : null}
              {!prefs.reminderEmailConfigured ? (
                <span className="mt-1 block text-xs text-ink-muted">
                  Reminder emails are currently unavailable. In-app reminder notifications still
                  work as normal.
                </span>
              ) : null}
            </span>
          </label>
        </div>
      ) : null}
    </section>
  );
}
