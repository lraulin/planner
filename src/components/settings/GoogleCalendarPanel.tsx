"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { GoogleCalendarLink } from "@/db/schema";
import { linkSocial } from "@/lib/auth/client";
import { ConfirmDialog } from "@/components/detail/ConfirmDialog";
import {
  disconnectGoogleAction,
  refreshGoogleCalendarsAction,
  setCalendarSyncEnabledAction,
  syncGoogleContactsAction,
} from "@/app/settings/actions";

type Props = {
  configured: boolean;
  linked: boolean;
  calendars: GoogleCalendarLink[];
  contactSyncLastSyncedAt: string | null;
};

/**
 * Connect Google and choose which calendars appear in the schedule.
 *
 * Progressive disclosure per `components/ux-principles`: before linking this is a single
 * button and a sentence, and the calendar list only exists once there is an account to
 * list calendars for.
 */
export function GoogleCalendarPanel({
  configured,
  linked,
  calendars,
  contactSyncLastSyncedAt,
}: Props) {
  const headingId = useId();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [pending, startTransition] = useTransition();

  const connect = () => {
    setError(null);
    /**
     * `linkSocial`, not `signIn.social`. Signing in would authenticate you *as* the Google
     * account (and, before provider `disableSignUp`, could mint a new user with no invite).
     * Linking hangs this calendar off the account already signed in, including when the
     * Google email differs (`allowDifferentEmails`).
     *
     * It needs a real session, so `AUTH_DEV_BYPASS` is not enough — sign in at /login
     * first. That is a better failure than silently linking the wrong account.
     */
    startTransition(async () => {
      const result = await linkSocial({ provider: "google", callbackURL: "/settings" });
      if (result.error) {
        setError(
          result.error.message ??
            "Could not start the Google connection. Sign in at /login first if you are on the dev auth bypass.",
        );
      }
    });
  };

  const refresh = () => {
    setError(null);
    startTransition(async () => {
      const result = await refreshGoogleCalendarsAction();
      if (!result.ok) setError(result.error);
    });
  };

  const disconnect = () => {
    setError(null);
    setConfirmingDisconnect(false);
    startTransition(async () => {
      const result = await disconnectGoogleAction();
      if (!result.ok) setError(result.error);
    });
  };

  const toggle = (calendarId: string, enabled: boolean) => {
    setError(null);
    startTransition(async () => {
      const result = await setCalendarSyncEnabledAction(calendarId, enabled);
      if (!result.ok) setError(result.error);
    });
  };

  const syncContacts = () => {
    setError(null);
    startTransition(async () => {
      const result = await syncGoogleContactsAction();
      if (!result.ok) setError(result.error);
      else router.refresh();
    });
  };

  const primary = calendars.find((c) => c.isPrimary);

  return (
    <section aria-labelledby={headingId} className="rounded border border-rule">
      <div className="flex items-center justify-between gap-3 border-b border-rule bg-surface-raised px-4 py-2.5">
        <h2
          id={headingId}
          className="text-[0.75rem] font-semibold uppercase tracking-wider text-ink-muted"
        >
          Google
        </h2>
        {linked && (
          <button
            type="button"
            onClick={refresh}
            disabled={pending}
            className="rounded border border-rule px-2.5 py-1 text-[0.8125rem] text-ink transition-colors hover:border-rule-strong hover:bg-surface disabled:opacity-40"
          >
            {pending ? "Working…" : "Refresh calendars"}
          </button>
        )}
      </div>

      {error && (
        <p
          role="alert"
          className="border-b border-rule bg-priority-a/10 px-4 py-2 text-[0.8125rem] text-priority-a"
        >
          {error}
        </p>
      )}

      {!configured ? (
        <p className="px-4 py-6 text-[0.875rem] leading-relaxed text-ink-muted">
          Google sync is not configured on this server. Set{" "}
          <code className="font-mono text-[0.8125rem]">GOOGLE_CLIENT_ID</code> and{" "}
          <code className="font-mono text-[0.8125rem]">GOOGLE_CLIENT_SECRET</code> and
          restart — see <code className="font-mono text-[0.8125rem]">.env.example</code>
          .
        </p>
      ) : !linked ? (
        <div className="px-4 py-6">
          <p className="mb-3 text-[0.875rem] leading-relaxed text-ink-muted">
            Connect Google to sync Calendar and Contacts. Calendar appointments can be
            written back; Contacts uses read-only access and never changes Google.
          </p>
          <button
            type="button"
            onClick={connect}
            className="rounded border border-rule bg-surface-raised px-3 py-1.5 text-[0.875rem] font-medium text-ink transition-colors hover:border-rule-strong"
          >
            Connect Google
          </button>
        </div>
      ) : (
        <>
          <div className="border-b border-rule bg-surface-raised px-4 py-2 text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-faint">
            Calendar
          </div>
          <p className="border-b border-rule px-4 py-2.5 text-[0.8125rem] leading-relaxed text-ink-muted">
            Showing the calendars ticked below.{" "}
            {primary ? (
              <>
                New appointments are created in{" "}
                <span className="font-medium text-ink">
                  {primary.summary || "your primary calendar"}
                </span>
                .
              </>
            ) : (
              "Refresh the list to pick up your primary calendar."
            )}
          </p>

          {calendars.length === 0 ? (
            <p className="px-4 py-8 text-center text-[0.875rem] text-ink-faint">
              No calendars loaded yet. Use Refresh list.
            </p>
          ) : (
            <ul className="divide-y divide-rule">
              {calendars.map((calendar) => (
                <li
                  key={calendar.id}
                  className="flex items-center justify-between gap-4 px-4 py-2.5"
                >
                  <label className="flex min-w-0 items-center gap-3">
                    <input
                      type="checkbox"
                      checked={calendar.syncEnabled}
                      disabled={pending}
                      onChange={(event) =>
                        toggle(calendar.calendarId, event.target.checked)
                      }
                      className="size-4 flex-none accent-accent"
                    />
                    <span
                      aria-hidden
                      className="size-2.5 flex-none rounded-full border border-rule"
                      style={{
                        backgroundColor: calendar.backgroundColor || "transparent",
                      }}
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-[0.875rem] font-medium text-ink">
                        {calendar.summary || calendar.calendarId}
                      </span>
                      <span className="block truncate font-mono text-[0.6875rem] text-ink-faint">
                        {calendar.calendarId}
                      </span>
                    </span>
                  </label>
                  {calendar.isPrimary && (
                    <span className="flex-none rounded border border-rule px-1.5 py-0.5 text-[0.6875rem] uppercase tracking-wide text-ink-muted">
                      Primary
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="border-y border-rule bg-surface-raised px-4 py-2 text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-faint">
            Contacts
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <p className="max-w-lg text-[0.8125rem] leading-relaxed text-ink-muted">
              {contactSyncLastSyncedAt ? (
                <>
                  Google Contacts refresh automatically when you open Contacts. Last
                  synced{" "}
                  <time dateTime={contactSyncLastSyncedAt} suppressHydrationWarning>
                    {new Date(contactSyncLastSyncedAt).toLocaleString()}
                  </time>
                  .
                </>
              ) : (
                <>
                  Import Google Contacts and keep them refreshed. Planner has read-only
                  access and never changes or deletes contacts in Google.
                </>
              )}
            </p>
            <button
              type="button"
              onClick={syncContacts}
              disabled={pending}
              className="flex-none rounded border border-rule px-2.5 py-1 text-[0.8125rem] font-medium text-ink transition-colors hover:border-rule-strong hover:bg-surface-raised disabled:opacity-40"
            >
              {pending
                ? "Syncing…"
                : contactSyncLastSyncedAt
                  ? "Sync contacts now"
                  : "Enable contacts sync"}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule px-4 py-2.5">
            <p className="text-[0.8125rem] text-ink-muted">
              Need to grant the new Contacts permission? Reconnect Google. Disconnecting
              removes mirrored events and contacts from Planner; Google is not changed.
            </p>
            <div className="flex flex-none items-center gap-2">
              <button
                type="button"
                onClick={connect}
                disabled={pending}
                className="rounded border border-rule px-2.5 py-1 text-[0.8125rem] text-ink transition-colors hover:border-rule-strong disabled:opacity-40"
              >
                Reconnect Google
              </button>
              <button
                type="button"
                onClick={() => setConfirmingDisconnect(true)}
                disabled={pending}
                className="rounded border border-rule px-2.5 py-1 text-[0.8125rem] text-priority-a transition-colors hover:border-priority-a disabled:opacity-40"
              >
                Disconnect
              </button>
            </div>
          </div>
        </>
      )}

      <ConfirmDialog
        open={confirmingDisconnect}
        title="Disconnect Google?"
        message="Every event and contact mirrored from Google will be removed from Planner, along with the calendar list and Contacts sync cursor. Nothing in Google is deleted, and local-only Planner contacts remain."
        confirmLabel="Disconnect"
        destructive
        onConfirm={disconnect}
        onCancel={() => setConfirmingDisconnect(false)}
      />
    </section>
  );
}
