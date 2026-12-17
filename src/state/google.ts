"use client";

import { appStorage } from "./demo";
import { create } from "zustand";
import { CALENDAR_WINDOW, MINUTE_MS, type CalendarEvent } from "@/core";
import {
  dropToken,
  GoogleApiError,
  GoogleAuthError,
  googleApi,
  GOOGLE_PROBLEM_KEY,
  googleClientId,
  hasValidToken,
  MISSING_SCOPES,
  requestCode,
  requestToken,
  revokeGoogle,
  saveToken,
  type AccessToken,
  type GCalendar,
  type GoogleApi,
  type ListResult,
} from "@/integrations/google/client";
import { connectWithCode, PassGoneError, renewSupported, renewWithPass, revokePass } from "@/integrations/google/renew";
import { hasAllGoogleScopes } from "@/integrations/google/scopes";
import {
  accountOfSource,
  calendarRefs,
  desiredEvents,
  fromGoogle,
  GOOGLE_SOURCE,
  googleSourceId,
  isMiosCalendar,
  keptMiosCalendar,
  planPull,
  planPush,
  type GoogleLink,
} from "@/integrations/google/mapping";
import { useAccount } from "./account";
import { googleAccounts, tasksTarget, useMios, type GoogleAccount } from "./store";

/**
 * E2: Google Calendar sync for every connected account, and its live status.
 * Per account, in order:
 *  1. the tasks account only: make sure the MiOS calendar exists, read the
 *     changes the user made to MiOS events in Google (moves, deletes), then
 *     write MiOS's tasks to it
 *  2. read the calendars the person ticked (read-only)
 * One account that needs a click doesn't stop the others.
 */

export type SyncPhase = "idle" | "connecting" | "syncing" | "needs-sign-in" | "error";

interface GoogleRuntime {
  phase: SyncPhase;
  message?: string;
  /** Short summary of the last run, e.g. "3 sent, 1 moved, 42 read". */
  lastResult?: string;
}

export const useGoogleRuntime = create<GoogleRuntime>(() => ({ phase: "idle" }));

export interface GoogleProblem {
  message: string;
  at: string;
}

/** The last thing that went wrong, kept in this browser until a sync works (a reload would lose it otherwise). */
export const lastGoogleProblem = (): GoogleProblem | null => {
  try {
    const p = JSON.parse(appStorage().getItem(GOOGLE_PROBLEM_KEY) ?? "null") as GoogleProblem | null;
    return p && typeof p.message === "string" ? p : null;
  } catch {
    return null;
  }
};

const keepProblem = (message: string | null) => {
  try {
    if (message) appStorage().setItem(GOOGLE_PROBLEM_KEY, JSON.stringify({ message, at: new Date().toISOString() }));
    else appStorage().removeItem(GOOGLE_PROBLEM_KEY);
  } catch {
    // Storage blocked: the message still shows until a reload.
  }
};

const setPhase = (phase: SyncPhase, message?: string) => {
  useGoogleRuntime.setState({ phase, message });
  if (message && (phase === "needs-sign-in" || phase === "error")) keepProblem(message);
};

const store = () => useMios.getState();
const accounts = () => googleAccounts(store().google);
const accountById = (id: string) => accounts().find((a) => a.id === id);

const patchAccount = (id: string, patch: Partial<GoogleAccount> | ((a: GoogleAccount) => Partial<GoogleAccount>)) =>
  store().updateGoogle((g) => ({
    accounts: googleAccounts(g).map((a) => (a.id === id ? { ...a, ...(typeof patch === "function" ? patch(a) : patch) } : a)),
  }));

/** Signed in with a verified email: the account's data (and so the passes) syncs. */
const signedIn = () => !!useAccount.getState().account?.verified;

/** Signed in, with the server set up: connections last (no hourly click). */
const lasting = () => signedIn() && renewSupported() === true;

/** Connected before several accounts: one click upgrades it (and asks for the calendar list). */
export const googleNeedsUpgrade = (): boolean => {
  const g = store().google;
  return g.enabled && accounts().length === 0;
};

/** This account can sync now, without a click. */
export const accountReady = (a: GoogleAccount): boolean => hasValidToken(a.id) || (!a.reconnect && !!a.pass && signedIn());

/** A background sync is worth running: some account can sync without a click. */
export const googleReady = (): boolean => accounts().some(accountReady);

/** The first account that needs a click (Google's window) before it can sync. */
export const accountNeedingClick = (): GoogleAccount | undefined => accounts().find((a) => !accountReady(a));

const renewing = new Map<string, Promise<boolean>>();

/** A live access token for one account, renewed quietly from its pass if needed. False: a click is needed. */
export const ensureToken = (account: GoogleAccount): Promise<boolean> => {
  if (hasValidToken(account.id)) return Promise.resolve(true);
  const pass = account.pass;
  if (account.reconnect || !pass || !signedIn()) return Promise.resolve(false);
  const running = renewing.get(account.id);
  if (running) return running;
  const job = renewWithPass(pass)
    .then((t) => {
      // A connection made before MiOS asked to see the calendar list: one click to approve the rest.
      if (t.scope && !hasAllGoogleScopes(t.scope)) {
        patchAccount(account.id, { reconnect: true });
        return false;
      }
      saveToken(account.id, t);
      return true;
    })
    .catch((e) => {
      if (e instanceof PassGoneError) {
        // Only forget the pass this attempt used: another device may have just saved a new one.
        patchAccount(account.id, (a) => (a.pass === pass ? { pass: undefined, reconnect: true } : {}));
        return false;
      }
      throw e;
    })
    .finally(() => renewing.delete(account.id));
  renewing.set(account.id, job);
  return job;
};

// ---------------------------------------------------------------------------
// One sync run
// ---------------------------------------------------------------------------

let running: Promise<void> | null = null;

const windowStart = () => new Date(Date.now() - CALENDAR_WINDOW.pastDays * 24 * 60 * MINUTE_MS).toISOString();

/** Incremental read; on 410 (token too old) start over with a full read. */
const readChanges = async (api: GoogleApi, calendarId: string, syncToken?: string): Promise<ListResult & { full: boolean }> => {
  if (syncToken) {
    try {
      return { ...(await api.listEvents(calendarId, { syncToken })), full: false };
    } catch (e) {
      if (!(e instanceof GoogleApiError && e.status === 410)) throw e;
    }
  }
  return { ...(await api.listEvents(calendarId, { timeMin: windowStart() })), full: true };
};

/** Write to this MiOS calendar from now on. A different calendar starts with a clean slate, so every task is written there. */
const adoptCalendar = (id: string): string => {
  if (store().google.calendarId !== id) {
    store().updateGoogle((s) => ({ calendarId: id, links: {}, syncTokens: { ...s.syncTokens, [GOOGLE_SOURCE.mios]: "" } }));
  }
  return id;
};

/**
 * Several MiOS calendars in one account (two devices made one at the same
 * moment, or an older version made extras): keep one, the same one on every
 * device, and delete the rest. They only hold copies of tasks, which are
 * written again to the one kept.
 */
const settleMiosCalendars = async (api: GoogleApi, listed: readonly GCalendar[]): Promise<string | undefined> => {
  const ids = listed.filter(isMiosCalendar).map((c) => c.id);
  const keep = keptMiosCalendar(ids);
  for (const id of ids) {
    if (id === keep) continue;
    try {
      await api.deleteCalendar(id);
    } catch (e) {
      if (!(e instanceof GoogleApiError)) throw e;
      // Already gone, or not MiOS's to delete: leave it.
    }
  }
  return keep;
};

/**
 * The tasks account's MiOS calendar: the one MiOS remembers, else one MiOS
 * made earlier (found by name and description), and only then a new one.
 * `listed`: the account's calendars, when this run fetched them anyway.
 */
const ensureCalendar = async (api: GoogleApi, listed?: readonly GCalendar[]): Promise<string> => {
  if (listed) {
    const kept = await settleMiosCalendars(api, listed);
    if (kept) return adoptCalendar(kept);
  }
  const g = store().google;
  if (g.calendarId) {
    try {
      await api.getCalendar(g.calendarId);
      return g.calendarId;
    } catch (e) {
      // Deleted in Google: look for another before making one. Any other error isn't a reason for a new calendar.
      if (!(e instanceof GoogleApiError && (e.status === 404 || e.status === 410))) throw e;
    }
  }
  const found = await settleMiosCalendars(api, await api.listCalendars());
  if (found) return adoptCalendar(found);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { id } = await api.createCalendar(timeZone);
  // Another device may have made one at the same moment: settle on one.
  return adoptCalendar((await settleMiosCalendars(api, await api.listCalendars())) ?? id);
};

/** Apply what the MiOS calendar says changed. Returns how many tasks it moved or un-planned. */
const applyMiosChanges = (result: ListResult & { full: boolean }): number => {
  const pull = planPull(result.items, store().google.links, store().tasks);
  store().applyGoogleTaskChanges(pull.moves, pull.cleared);
  store().updateGoogle((g) => {
    const links: Record<string, GoogleLink> = { ...g.links, ...pull.adopt };
    for (const id of pull.dueDeleted) if (links[id]) links[id] = { ...links[id], deletedInGoogle: true };
    // Blocks deleted in Google are gone for good: the task's plan is cleared, so nothing is pushed back.
    for (const item of result.items) if (item.status === "cancelled" && links[item.id]?.kind === "block") delete links[item.id];
    return { links };
  });
  store().applyGoogleItems({
    sourceId: GOOGLE_SOURCE.mios,
    name: "MiOS calendar (Google)",
    mios: true,
    items: pull.others.map((g) => fromGoogle(g, GOOGLE_SOURCE.mios)).filter((e): e is CalendarEvent => !!e),
    removedIds: result.items.filter((g) => g.status === "cancelled").map((g) => g.id),
    full: result.full,
  });
  return pull.moves.length + pull.cleared.length;
};

/** The tasks account: MiOS's tasks out to its MiOS calendar, and changes made there back in. */
const syncMiosCalendar = async (api: GoogleApi, listed?: readonly GCalendar[]): Promise<{ sent: number; moved: number }> => {
  const calendarId = await ensureCalendar(api, listed);
  let moved = 0;
  let sent = 0;

  const mios = await readChanges(api, calendarId, store().google.syncTokens[GOOGLE_SOURCE.mios] || undefined);
  moved += applyMiosChanges(mios);

  const { tasks, settings, archive } = store();
  const push = planPush(desiredEvents(tasks, settings), store().google.links, tasks, new Set(archive.map((a) => a.task.id)));
  const links: Record<string, GoogleLink> = { ...store().google.links };
  for (const d of push.upserts) {
    const body = { ...d.body };
    try {
      if (links[d.id]) await api.updateEvent(calendarId, d.id, body);
      else await api.insertEvent(calendarId, { id: d.id, ...body });
    } catch (e) {
      if (!(e instanceof GoogleApiError)) throw e;
      // 409: the id already exists (written before this browser forgot it) → update it instead.
      // 404/410 on update: it was removed for good → create it again.
      if (e.status === 409) await api.updateEvent(calendarId, d.id, body);
      else if (e.status === 404 || e.status === 410) await api.insertEvent(calendarId, { id: d.id, ...body });
      else throw e;
    }
    links[d.id] = { taskId: d.taskId, kind: d.kind, hash: d.hash };
    sent++;
  }
  for (const id of push.deletes) {
    try {
      await api.deleteEvent(calendarId, id);
    } catch (e) {
      if (!(e instanceof GoogleApiError && (e.status === 404 || e.status === 410))) throw e;
    }
    delete links[id];
    sent++;
  }
  for (const id of push.forget) delete links[id];
  store().updateGoogle({ links });

  // Read once more: our own writes come back here (and change nothing), and the
  // token we keep then starts after them.
  const after = await readChanges(api, calendarId, mios.nextSyncToken);
  moved += applyMiosChanges(after);
  if (after.nextSyncToken) store().updateGoogle((g) => ({ syncTokens: { ...g.syncTokens, [GOOGLE_SOURCE.mios]: after.nextSyncToken! } }));
  return { sent, moved };
};

/** Read one ticked calendar into MiOS. Returns how many changes it read. */
const readCalendar = async (api: GoogleApi, account: string, cal: { id: string; name: string; primary?: boolean }): Promise<number> => {
  const sourceId = googleSourceId(account, cal.id);
  const result = await readChanges(api, cal.id, store().google.syncTokens[sourceId] || undefined);
  // The old single account's main calendar keeps its colour.
  const legacy = cal.primary ? store().calendarSources.find((c) => c.id === GOOGLE_SOURCE.primary) : undefined;
  store().applyGoogleItems({
    sourceId,
    name: cal.name,
    ...(legacy?.color ? { color: legacy.color } : {}),
    items: result.items.map((g) => fromGoogle(g, sourceId)).filter((e): e is CalendarEvent => !!e),
    removedIds: result.items.filter((g) => g.status === "cancelled").map((g) => g.id),
    full: result.full,
  });
  if (result.nextSyncToken) store().updateGoogle((g) => ({ syncTokens: { ...g.syncTokens, [sourceId]: result.nextSyncToken! } }));
  return result.items.length;
};

const NEEDS_CLICK = "press Sync now to let Google confirm";

const run = async (refreshLists: boolean): Promise<void> => {
  setPhase("syncing");
  let sent = 0;
  let moved = 0;
  let read = 0;
  const problems: string[] = [];
  // Calendars still wanted in MiOS; anything else from Google leaves.
  const wanted = new Set<string>();
  if (tasksTarget(store().google)) wanted.add(GOOGLE_SOURCE.mios);

  for (const start of accounts()) {
    for (const c of start.calendars) if (c.read) wanted.add(googleSourceId(start.id, c.id));
    try {
      if (!(await ensureToken(start))) {
        problems.push(`${start.id}: ${accountById(start.id)?.reconnect ? "Google needs you to approve MiOS again" : NEEDS_CLICK}`);
        continue;
      }
      const api = googleApi(start.id);
      let listed: GCalendar[] | undefined;
      if (refreshLists) {
        listed = await api.listCalendars();
        const fetched = listed;
        patchAccount(start.id, (a) => ({ calendars: calendarRefs(a.calendars, fetched, store().google.calendarId) }));
      }
      if (start.id === tasksTarget(store().google)) {
        const r = await syncMiosCalendar(api, listed);
        sent += r.sent;
        moved += r.moved;
      }
      const account = accountById(start.id);
      for (const cal of account?.calendars ?? []) {
        if (!cal.read || cal.id === store().google.calendarId) continue;
        wanted.add(googleSourceId(start.id, cal.id));
        read += await readCalendar(api, start.id, cal);
      }
    } catch (e) {
      if (e instanceof GoogleAuthError) {
        dropToken(start.id);
        if (e.message === MISSING_SCOPES) patchAccount(start.id, { reconnect: true });
        problems.push(`${start.id}: ${e.message === MISSING_SCOPES ? "Google needs you to approve MiOS again" : NEEDS_CLICK}`);
      } else problems.push(`${start.id}: ${e instanceof Error ? e.message : "sync failed"}`);
    }
  }

  // Unticked calendars, removed accounts, and the old single account's calendar leave MiOS.
  store().dropGoogleSources(store().calendarSources.filter((c) => c.kind === "google" && !wanted.has(c.id)).map((c) => c.id));
  store().updateGoogle({ enabled: true, lastSyncAt: new Date().toISOString() });
  const summary = [sent && `${sent} sent`, moved && `${moved} changed in Google`, `${read} read`].filter(Boolean).join(", ");
  if (problems.length) {
    useGoogleRuntime.setState({ lastResult: problems.length < accounts().length ? summary : undefined });
    setPhase(problems.length < accounts().length ? "error" : "needs-sign-in", problems.join(" · "));
  } else {
    keepProblem(null);
    useGoogleRuntime.setState({ phase: "idle", message: undefined, lastResult: summary });
  }
};

/** Run one sync; overlapping calls share the run in progress. `refreshLists`: ask Google for each account's calendars again. */
export const syncGoogle = async ({ refreshLists = false }: { refreshLists?: boolean } = {}): Promise<void> => {
  if (!googleClientId() || !accounts().length) return;
  running ??= run(refreshLists)
    .catch((e) => setPhase("error", e instanceof Error ? e.message : "Sync failed."))
    .finally(() => {
      running = null;
    });
  return running;
};

// ---------------------------------------------------------------------------
// Connecting and managing accounts (from clicks)
// ---------------------------------------------------------------------------

/**
 * From a click: Google's window opens, then the account is added (or
 * reconnected) and synced. `hint`: the account to reconnect; `chooseAccount`:
 * let the person pick (adding an account).
 */
export const connectGoogle = async ({ chooseAccount = true, hint }: { chooseAccount?: boolean; hint?: string } = {}): Promise<void> => {
  const clientId = googleClientId();
  if (!clientId) return;
  setPhase("connecting");
  try {
    let token: AccessToken;
    let pass: string | undefined;
    if (lasting()) {
      // Signed in: connect once, and the server keeps it going.
      const r = await connectWithCode(await requestCode(clientId, { chooseAccount, hint }));
      token = r;
      pass = r.pass;
    } else {
      // Guests: Google asks again about once an hour.
      token = await requestToken(clientId, { chooseAccount, hint });
    }

    // Which account is it? Its main calendar's id is its email.
    const probe = "__connecting";
    saveToken(probe, token);
    let listed;
    try {
      listed = await googleApi(probe).listCalendars();
    } finally {
      dropToken(probe);
    }
    const id = listed.find((c) => c.primary)?.id;
    if (!id) throw new Error("Google didn't say which account this is.");
    saveToken(id, token);

    // Guests keep one account: a different one replaces it.
    if (!signedIn()) for (const other of accounts()) if (other.id !== id) await removeGoogleAccount(other.id, { quiet: true });

    const g = store().google;
    const existing = accountById(id);
    const calendars = calendarRefs(existing?.calendars ?? [], listed, g.calendarId);
    const account: GoogleAccount = {
      ...(existing ?? {}),
      id,
      calendars,
      ...(pass ? { pass } : existing?.pass ? { pass: existing.pass } : {}),
    };
    delete account.reconnect;
    store().updateGoogle((s) => ({
      enabled: true,
      accounts: existing ? googleAccounts(s).map((a) => (a.id === id ? account : a)) : [...googleAccounts(s), account],
      tasksAccount: s.tasksAccount && googleAccounts(s).some((a) => a.id === s.tasksAccount) ? s.tasksAccount : id,
      // The old single account's pass is replaced by the account's own.
      pass: undefined,
    }));
  } catch (e) {
    setPhase("needs-sign-in", e instanceof Error ? e.message : "Google sign-in failed.");
    return;
  }
  await syncGoogle();
};

/** Sync now, from a click: an account that needs Google's window gets it first. */
export const syncNow = async (): Promise<void> => {
  if (googleNeedsUpgrade()) return connectGoogle({ chooseAccount: false });
  const waiting = accountNeedingClick();
  if (waiting) return connectGoogle({ chooseAccount: false, hint: waiting.id });
  return syncGoogle({ refreshLists: true });
};

/** Read (or stop reading) one of an account's calendars. */
export const setCalendarRead = (account: string, calendarId: string, read: boolean) => {
  patchAccount(account, (a) => ({ calendars: a.calendars.map((c) => (c.id === calendarId ? { ...c, read } : c)) }));
  if (!read) store().dropGoogleSources([googleSourceId(account, calendarId)]);
  else void syncGoogle();
};

/** Hide or show a whole account's calendars. */
export const setAccountHidden = (account: string, hidden: boolean) =>
  patchAccount(account, (a) => {
    const next = { ...a, hidden: true };
    if (!hidden) delete (next as Partial<GoogleAccount>).hidden;
    return next;
  });

/** Delete the MiOS calendars MiOS made in one account. Returns a note for the person if it couldn't. */
const removeMiosCalendars = async (account: GoogleAccount, remembered?: string): Promise<string | undefined> => {
  const leftover = `The MiOS calendar in ${account.id} is still there; delete it in Google if you don't want it.`;
  try {
    if (!(await ensureToken(account))) return leftover;
    const api = googleApi(account.id);
    const ids = new Set((await api.listCalendars()).filter(isMiosCalendar).map((c) => c.id));
    if (remembered) ids.add(remembered);
    for (const id of ids) {
      try {
        await api.deleteCalendar(id);
      } catch (e) {
        if (!(e instanceof GoogleApiError && (e.status === 404 || e.status === 410))) throw e;
      }
    }
    return undefined;
  } catch {
    return leftover;
  }
};

/**
 * Where MiOS's tasks go in Google: one account's "MiOS" calendar, or nowhere
 * (null). The MiOS calendar in the account that had them is deleted, so tasks
 * never show twice. Tasks in MiOS stay either way.
 */
export const setTasksDestination = async (account: string | null): Promise<void> => {
  const g = store().google;
  const current = tasksTarget(g);
  if ((account ?? undefined) === current || (account && !accountById(account))) return;
  const old = current ? accountById(current) : undefined;
  const note = old ? await removeMiosCalendars(old, g.calendarId) : undefined;
  store().dropGoogleSources([GOOGLE_SOURCE.mios]);
  store().updateGoogle((s) => ({
    ...(account ? { tasksAccount: account, tasksOff: undefined } : { tasksOff: true }),
    calendarId: undefined,
    links: {},
    syncTokens: { ...s.syncTokens, [GOOGLE_SOURCE.mios]: "" },
  }));
  if (account) await syncGoogle();
  if (note) setPhase("error", note);
};

/** Remove one account: its access ends at Google and its calendars leave MiOS. Tasks stay. */
export const removeGoogleAccount = async (id: string, { quiet = false }: { quiet?: boolean } = {}): Promise<void> => {
  const a = accountById(id);
  if (!a) return;
  if (a.pass && signedIn()) await revokePass(a.pass);
  await revokeGoogle(id);
  const g = store().google;
  const sources = store().calendarSources.filter((c) => accountOfSource(c.id) === id).map((c) => c.id);
  const wasTasks = tasksTarget(g) === id;
  store().dropGoogleSources(wasTasks ? [...sources, GOOGLE_SOURCE.mios] : sources);
  const left = googleAccounts(g).filter((x) => x.id !== id);
  if (!left.length) {
    store().disconnectGoogle();
    keepProblem(null);
    useGoogleRuntime.setState({ phase: "idle", message: undefined, lastResult: undefined });
    return;
  }
  // Tasks move to the next account; the old MiOS calendar stays in the removed one.
  store().updateGoogle((s) => ({
    accounts: googleAccounts(s).filter((x) => x.id !== id),
    ...(wasTasks ? { tasksAccount: left[0].id, calendarId: undefined, links: {}, syncTokens: { ...s.syncTokens, [GOOGLE_SOURCE.mios]: "" } } : {}),
  }));
  if (!quiet) await syncGoogle();
};

/** Remove every account. Tasks, and the MiOS calendar in Google, stay. */
export const disconnectGoogle = async (): Promise<void> => {
  const g = store().google;
  for (const a of googleAccounts(g)) {
    if (a.pass && signedIn()) await revokePass(a.pass);
    await revokeGoogle(a.id);
  }
  if (g.pass && signedIn()) await revokePass(g.pass);
  store().disconnectGoogle();
  keepProblem(null);
  useGoogleRuntime.setState({ phase: "idle", message: undefined, lastResult: undefined });
};
