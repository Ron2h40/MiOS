"use client";

import { useEffect, useState } from "react";
import { CALENDAR_COLORS } from "@/core";
import { googleClientId, preloadGoogle } from "@/integrations/google/client";
import { googleSourceId } from "@/integrations/google/mapping";
import { checkRenewSupport, renewSupported } from "@/integrations/google/renew";
import { useAccount } from "@/state/account";
import {
  accountReady,
  connectGoogle,
  disconnectGoogle,
  googleNeedsUpgrade,
  googleReady,
  lastGoogleProblem,
  removeGoogleAccount,
  setAccountHidden,
  setCalendarRead,
  setTasksDestination,
  syncGoogle,
  syncNow,
  useGoogleRuntime,
} from "@/state/google";
import { useCalendarLooks, useNow } from "@/state/hooks";
import { googleAccounts, tasksTarget, useMios, type GoogleAccount, type GoogleCalendarRef } from "@/state/store";
import { Button, Pill } from "@/ui/primitives";
import { Subsection } from "./Subsection";
import s from "./calendar.module.css";
import { calStyle, lookOf } from "./colors";

/**
 * Until Google verifies MiOS's calendar access, only the test users listed in
 * Google Cloud can connect. Set NEXT_PUBLIC_GOOGLE_CALENDAR_OPEN=1 (and
 * redeploy) once verification passes, to drop the label.
 */
const INVITE_ONLY = process.env.NEXT_PUBLIC_GOOGLE_CALENDAR_OPEN !== "1";

const AUTO_SYNC_MS = 5 * 60_000;
const AFTER_CHANGE_MS = 15_000;

const ago = (iso: string, now: string) => {
  const min = Math.round((Date.parse(now) - Date.parse(iso)) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

/** E2: connect Google accounts, pick their calendars, sync. The Google part of the Calendars card. */
export function GoogleSection() {
  const now = useNow(30_000);
  const google = useMios((st) => st.google);
  const accounts = googleAccounts(google);
  const { phase, message, lastResult } = useGoogleRuntime();
  const signedIn = useAccount((st) => !!st.account?.verified);
  const clientId = googleClientId();

  useEffect(() => {
    if (!clientId) return;
    preloadGoogle();
    void checkRenewSupport();
  }, [clientId]);

  if (!clientId) {
    return (
      <Subsection title="Google Calendar" hint="Two-way sync with your Google Calendar.">
        <p className={s.note}>
          Sync is off: add <code>NEXT_PUBLIC_GOOGLE_CLIENT_ID</code> to <code>.env.local</code> (see the README).
        </p>
      </Subsection>
    );
  }

  const busy = phase === "connecting" || phase === "syncing";
  const upgrade = googleNeedsUpgrade();
  // After a reload the live message is gone; show the last problem until a sync works.
  const problem = !message && !busy && google.enabled ? lastGoogleProblem() : null;
  const allReady = accounts.length > 0 && accounts.every(accountReady);
  // Several accounts: signed in only. Guests keep one.
  const canAddMore = signedIn && accounts.length > 0;

  return (
    <Subsection
      title={
        <>
          Google Calendar{" "}
          {INVITE_ONLY && (
            <span title="Only invited testers can connect while Google reviews MiOS">
              <Pill tone="tag">Invite-only beta</Pill>
            </span>
          )}
        </>
      }
      hint="Reads the calendars you tick. Writes only to a separate “MiOS” calendar it creates, never to your own events."
      action={
        google.enabled ? (
          <div className={s.actions}>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void syncNow()}>
              {phase === "syncing" ? "Syncing…" : phase === "connecting" ? "Signing in…" : upgrade ? "Reconnect" : "Sync now"}
            </Button>
            <Button
              size="sm"
              variant="plain"
              disabled={busy}
              onClick={() => {
                if (confirm("Disconnect every Google account? Their items leave MiOS. Your tasks, and the MiOS calendar in Google, stay.")) {
                  void disconnectGoogle();
                }
              }}
            >
              Disconnect all
            </Button>
          </div>
        ) : (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void connectGoogle()}>
            {busy ? "Connecting…" : "Connect"}
          </Button>
        )
      }
    >
      {upgrade ? (
        <p className={s.note}>
          MiOS can now read more than your main calendar, and more than one Google account. Press Reconnect once so Google can
          show MiOS your list of calendars.
        </p>
      ) : google.enabled ? (
        <>
          <TasksPicker accounts={accounts} target={tasksTarget(google)} busy={busy} />
          <ul className={s.accounts}>
            {accounts.map((a) => (
              <AccountRow key={a.id} account={a} tasksHere={tasksTarget(google) === a.id} only={accounts.length === 1} busy={busy} />
            ))}
          </ul>
          <p className={s.note}>
            {google.lastSyncAt ? `Last synced ${ago(google.lastSyncAt, now)}` : "Not synced yet"}
            {lastResult ? ` · ${lastResult}` : ""}.{" "}
            {allReady
              ? "Syncs every few minutes while MiOS is open."
              : signedIn && renewSupported()
                ? "An account is paused until you press Sync now."
                : "Paused until you press Sync now (Google asks MiOS to confirm about once an hour)."}
          </p>
          {canAddMore && (
            <div className={s.actions}>
              <Button size="sm" disabled={busy} onClick={() => void connectGoogle({ chooseAccount: true })}>
                Add another Google account
              </Button>
            </div>
          )}
          {!signedIn && <p className={s.note}>Sign in to MiOS to connect more than one Google account.</p>}
        </>
      ) : (
        <p className={s.note}>
          Your tasks with a planned start and your deadlines go to a “MiOS” calendar in Google. Move or delete one there and
          MiOS follows; deleting never deletes the task. Signed in, you can connect several Google accounts and pick which of
          their calendars MiOS reads.
          {INVITE_ONLY &&
            " Invite-only beta: Google is still reviewing MiOS's calendar access, so only invited testers can connect for now. Anyone else sees “Access blocked” from Google. Testers see an “unverified app” screen first and approve again every 7 days."}
        </p>
      )}
      {message && <p className={phase === "error" ? s.warn : s.note}>{message}</p>}
      {problem && (
        <p className={s.warn}>
          Last try ({ago(problem.at, now)}): {problem.message}
        </p>
      )}
      {INVITE_ONLY && phase === "needs-sign-in" && (
        <p className={s.note}>If Google said access is blocked, this Google account isn&apos;t an invited tester yet.</p>
      )}
    </Subsection>
  );
}

/** Where MiOS's tasks go in Google: one account's "MiOS" calendar, or nowhere. */
function TasksPicker({ accounts, target, busy }: { accounts: GoogleAccount[]; target?: string; busy: boolean }) {
  return (
    <label className={s.inline}>
      MiOS tasks in Google
      <select
        value={target ?? ""}
        disabled={busy}
        onChange={(e) => {
          const next = e.target.value || null;
          const ok = next
            ? confirm(
                target
                  ? `Move your tasks to ${next}? MiOS makes a “MiOS” calendar there and removes the one in ${target}.`
                  : `Add your tasks to a “MiOS” calendar in ${next}?`,
              )
            : confirm(`Stop adding tasks to Google? The “MiOS” calendar in ${target} is removed. Your tasks stay in MiOS.`);
          if (ok) void setTasksDestination(next);
        }}
      >
        <option value="">Don&apos;t add tasks to Google</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.id}
          </option>
        ))}
      </select>
    </label>
  );
}

/** One connected account: which calendars to read (with colour and Hide), hide it all, reconnect, remove. */
function AccountRow({ account: a, tasksHere, only, busy }: { account: GoogleAccount; tasksHere: boolean; only: boolean; busy: boolean }) {
  const ready = accountReady(a);
  return (
    <li className={`${s.account} ${a.hidden ? s.accountHidden : ""}`}>
      <div className={s.accountHead}>
        <span className={s.accountName}>
          <strong>{a.id}</strong>
          {a.hidden && <span className={s.sourceMeta}>hidden</span>}
          {!ready && <span className={s.sourceMeta}>{a.reconnect ? "needs reconnecting" : "paused"}</span>}
        </span>
        <div className={s.actions}>
          {!ready && (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void connectGoogle({ chooseAccount: false, hint: a.id })}>
              Reconnect
            </Button>
          )}
          <Button
            size="sm"
            variant="plain"
            aria-pressed={!!a.hidden}
            title="Hidden calendars leave the calendar, the morning check-in and free time. Planning over them warns you."
            onClick={() => setAccountHidden(a.id, !a.hidden)}
          >
            {a.hidden ? "Show all" : "Hide all"}
          </Button>
          <Button
            size="sm"
            variant="plain"
            disabled={busy}
            onClick={() => {
              const tasksNote = tasksHere && !only ? " Your tasks move to your next account." : "";
              if (confirm(`Remove ${a.id}? Its calendars leave MiOS. Tasks you already made from them stay.${tasksNote}`)) {
                void removeGoogleAccount(a.id);
              }
            }}
          >
            Remove
          </Button>
        </div>
      </div>
      {a.calendars.length ? (
        <fieldset className={s.calendarPicks}>
          <legend className="visually-hidden">Calendars MiOS reads in {a.id}</legend>
          {a.calendars.map((c) => (
            <CalendarPick key={c.id} account={a.id} calendar={c} />
          ))}
        </fieldset>
      ) : (
        <p className={s.note}>No calendars listed yet. Press Sync now to fetch them.</p>
      )}
    </li>
  );
}

/** One of an account's calendars: read it or not, and once read, its colour and Hide. */
function CalendarPick({ account, calendar: c }: { account: string; calendar: GoogleCalendarRef }) {
  const sourceId = googleSourceId(account, c.id);
  const source = useMios((st) => st.calendarSources.find((x) => x.id === sourceId));
  const setCalendarColor = useMios((st) => st.setCalendarColor);
  const setCalendarHidden = useMios((st) => st.setCalendarHidden);
  const look = lookOf(sourceId, useCalendarLooks());
  const [picking, setPicking] = useState(false);
  const name = c.primary ? `${c.name} (main)` : c.name;
  return (
    <div className={`${s.calendarPick} ${source?.hidden ? s.sourceHidden : ""}`} style={calStyle(look.color)}>
      <label className={s.pick}>
        <input type="checkbox" checked={c.read} onChange={(e) => setCalendarRead(account, c.id, e.target.checked)} />
        <span className={s.sourceName}>{name}</span>
      </label>
      {c.read && source && (
        <span className={s.calendarTools}>
          <button
            type="button"
            className={s.swatch}
            aria-label={`Color for ${name}`}
            aria-expanded={picking}
            onClick={() => setPicking((p) => !p)}
          />
          <Button
            size="sm"
            variant="plain"
            aria-pressed={!!source.hidden}
            title="Hidden calendars leave the calendar, the morning check-in and free time. Planning over them warns you."
            onClick={() => setCalendarHidden(sourceId, !source.hidden)}
          >
            {source.hidden ? "Show" : "Hide"}
          </Button>
        </span>
      )}
      {picking && (
        <div className={s.palette} role="radiogroup" aria-label={`Color for ${name}`}>
          {CALENDAR_COLORS.map((col) => (
            <button
              key={col}
              type="button"
              role="radio"
              aria-checked={look.color === col}
              aria-label={col}
              className={s.swatch}
              style={calStyle(col)}
              onClick={() => {
                setCalendarColor(sourceId, col);
                setPicking(false);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** Keeps sync going in the background while signed in: every few minutes, and soon after tasks change. */
export function GoogleRuntime() {
  const enabled = useMios((st) => st.google.enabled);
  const tasks = useMios((st) => st.tasks);

  useEffect(() => {
    if (!enabled || !googleClientId()) return;
    const id = setInterval(() => {
      if (googleReady() && document.visibilityState === "visible") void syncGoogle();
    }, AUTO_SYNC_MS);
    return () => clearInterval(id);
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !googleReady()) return;
    const id = setTimeout(() => void syncGoogle(), AFTER_CHANGE_MS);
    return () => clearTimeout(id);
  }, [enabled, tasks]);

  return null;
}
