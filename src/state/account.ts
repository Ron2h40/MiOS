"use client";

import { create } from "zustand";
import { migrateModeIds } from "@/core";
import { confirmItsYou, deleteSignIn, watchAccount, type Account } from "@/integrations/firebase/auth";
import { firebaseConfigured } from "@/integrations/firebase/client";
import { forgetGoogleToken } from "@/integrations/google/client";
import { revokePass } from "@/integrations/google/renew";
import { hashOf, reconcile, type Base, type Merge } from "@/integrations/firebase/reconcile";
import { deleteAll, isDenied, listen, readAll, reconnect, writeAll, type RemoteChange } from "@/integrations/firebase/remote";
import { useAi } from "./ai";
import { googleAccounts, useMios, type MiosData } from "./store";
import { AI_COLLECTIONS, MIOS_COLLECTIONS, SYNCED_COLLECTIONS, type AiData, type Collection } from "./syncCollections";

/**
 * Accounts and sync. Guests keep everything in this browser, as before.
 * Signed in (with a verified email), the data also lives in Firestore and
 * follows the person to every device. Signing out clears this browser.
 */

/** "partial": syncing, but the server's rules refuse some kinds of data (see `message`). */
export type SyncPhase = "off" | "starting" | "choose" | "synced" | "partial" | "saving" | "error";

interface AccountState {
  /** "loading" until Firebase says who's signed in. */
  status: "loading" | "guest" | "signed-in";
  account: Account | null;
  phase: SyncPhase;
  message?: string;
  /** First sign-in on a browser that already has data, when the account has data too. */
  choice?: { localTasks: number; remoteTasks: number };
  lastSyncedAt?: string;
  /** Something sync did on its own that the person should know about (data put back). */
  notice?: string;
  /** Syncing this account on this browser for the first time: its data is on its way. */
  firstSync?: boolean;
}

export const useAccount = create<AccountState>()(() => ({ status: "loading", account: null, phase: "off" }));

const set = (patch: Partial<AccountState>) => useAccount.setState(patch);

// ---------------------------------------------------------------------------
// The sync base: what each item looked like at the last sync, per account
// ---------------------------------------------------------------------------

const BASE_KEY = "mios:sync:v1";

/**
 * Whose data this browser's saved copy is: the account being synced, or
 * nothing (a guest's). Every tab shares it. Signing out clears it before the
 * data, so another tab still syncing sees, before anything else, that the
 * copy it's about to read is no longer this account's, and stops instead of
 * sending an empty or guest copy to the account as if it were deletions.
 */
const OWNER_KEY = "mios:sync-owner";

const ownerOf = (): string | null => {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
};

const setOwner = (uid: string | null) => {
  try {
    if (uid) localStorage.setItem(OWNER_KEY, uid);
    else localStorage.removeItem(OWNER_KEY);
  } catch {
    // Storage blocked: the guards below still stop mass deletions.
  }
};

/**
 * Safety net for the person's own records. A sync that would delete at least
 * half of one kind (and at least MASS_MIN) in one go is almost always a
 * mistake (a copy that was cleared or replaced), not the person deleting
 * things one by one. Erase everything and Import JSON say so first
 * (allowMassDelete). Left out: calendars and their items, which removing or
 * disconnecting a calendar deletes in bulk on purpose, and AI notes, which
 * "Clear what MiOS has learned" deletes at once.
 */
const GUARDED = new Set(["tasks", "events", "archive", "repeats", "resources", "wraps", "meds", "medLogs"]);
/** Collections of single values (settings…): never deleted, but a cleared copy resets them to defaults. */
const SINGLES = new Set(["meta", "aiMeta"]);
const MASS_MIN = 5;
const isMass = (deleting: number, total: number) => deleting >= MASS_MIN && deleting >= total / 2;

/** The next save may delete a lot on purpose (Erase everything, Import JSON). */
let massDeleteAllowedUntil = 0;
export const allowMassDelete = () => {
  massDeleteAllowedUntil = Date.now() + 10_000;
};

/** `base`: a fingerprint of every item. `text`: the full JSON, for collections that merge field by field. */
type BaseStore = { uid: string; base: Record<string, Record<string, string>>; text?: Record<string, Record<string, string>> };
type Maps = Map<string, Map<string, string>>;

const toMaps = (o: Record<string, Record<string, string>> = {}): Maps =>
  new Map(Object.entries(o).map(([name, ids]) => [name, new Map(Object.entries(ids))]));

const loadSaved = (uid: string): { base: Maps; text: Maps } | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(BASE_KEY) ?? "null") as BaseStore | null;
    if (!saved || saved.uid !== uid) return null;
    return { base: toMaps(saved.base), text: toMaps(saved.text) };
  } catch {
    return null;
  }
};

const loadBase = (uid: string): Maps | null => loadSaved(uid)?.base ?? null;

const saveBase = (uid: string, base: Maps, text: Maps = new Map()) => {
  const out: BaseStore = { uid, base: {}, text: {} };
  for (const [name, ids] of base) out.base[name] = Object.fromEntries(ids);
  for (const [name, ids] of text) out.text![name] = Object.fromEntries(ids);
  try {
    localStorage.setItem(BASE_KEY, JSON.stringify(out));
  } catch {
    // Storage full or blocked: the next start reconciles from scratch, which is safe.
  }
};

// ---------------------------------------------------------------------------
// The two stores, seen the same way
// ---------------------------------------------------------------------------

interface Side<S> {
  collections: readonly Collection<S>[];
  get(): S;
  set(patch: Partial<S>): void;
  subscribe(fn: () => void): () => void;
}

const MIOS: Side<MiosData> = {
  collections: MIOS_COLLECTIONS,
  get: () => useMios.getState(),
  // Items saved by an older version may still use a renamed mode id.
  set: (patch) => useMios.setState(migrateModeIds(patch)),
  subscribe: (fn) => useMios.subscribe(fn),
};

const AI: Side<AiData> = {
  collections: AI_COLLECTIONS,
  get: () => useAi.getState(),
  set: (patch) => useAi.setState(patch as Partial<ReturnType<typeof useAi.getState>>),
  subscribe: (fn) => useAi.subscribe(fn),
};

const SIDES = [MIOS, AI] as unknown as Side<unknown>[];

// ---------------------------------------------------------------------------
// The running session
// ---------------------------------------------------------------------------

interface Session {
  uid: string;
  base: Map<string, Map<string, string>>;
  /** Last-synced JSON per item, for collections that merge field by field. */
  text: Map<string, Map<string, string>>;
  stops: (() => void)[];
  timer?: ReturnType<typeof setTimeout>;
  /** Collections the security rules refuse: left alone, everything else keeps syncing. */
  blocked: Set<string>;
  flushing: boolean;
  again: boolean;
  stopped: boolean;
}

let session: Session | null = null;
let decide: ((keepLocal: boolean) => void) | null = null;

const SAVE_DELAY_MS = 800;
/** Hidden at least this long: reconnect when the page is shown again. */
const RECONNECT_AFTER_MS = 30_000;

const baseOf = (s: Session, name: string) => {
  let b = s.base.get(name);
  if (!b) s.base.set(name, (b = new Map()));
  return b;
};

const textOf = (s: Session, name: string) => {
  let t = s.text.get(name);
  if (!t) s.text.set(name, (t = new Map()));
  return t;
};

/** Record an item as synced (JSON) or gone (null). */
const markSynced = (s: Session, c: Collection<unknown>, id: string, v: string | null) => {
  const base = baseOf(s, c.name);
  const text = textOf(s, c.name);
  if (v === null) {
    base.delete(id);
    text.delete(id);
    return;
  }
  base.set(id, hashOf(v));
  if (c.keepsBase) text.set(id, v);
};

/** The last-synced JSON of an item, if kept and still current. */
const syncedText = (s: Session, name: string, id: string): string | undefined => {
  const t = s.text.get(name)?.get(id);
  return t !== undefined && s.base.get(name)?.get(id) === hashOf(t) ? t : undefined;
};

/** Send this browser's changes (since the last sync) to the account. */
const flush = async (s: Session): Promise<void> => {
  if (s.stopped) return;
  if (ownerOf() !== s.uid) return abandon(s);
  if (s.flushing) {
    s.again = true;
    return;
  }
  s.flushing = true;
  try {
    let wrote = false;
    for (const side of SIDES) {
      const state = side.get();
      for (const c of side.collections) {
        if (s.blocked.has(c.name)) continue;
        const local = c.read(state);
        const base = baseOf(s, c.name);
        const changes = new Map<string, string | null>();
        for (const [id, v] of local) if (base.get(id) !== hashOf(v)) changes.set(id, v);
        for (const id of base.keys()) if (!local.has(id)) changes.set(id, null);
        if (!changes.size) continue;
        // Checked again right before writing: another tab may have signed out meanwhile.
        if (ownerOf() !== s.uid) return abandon(s);
        const deleting = [...changes.values()].filter((v) => v === null).length;
        if (GUARDED.has(c.name) && isMass(deleting, base.size) && Date.now() > massDeleteAllowedUntil) {
          stop();
          set({
            phase: "error",
            message: `Sync paused: this browser was about to delete ${deleting} of your ${LABEL[c.name] ?? c.name} from your account at once, so MiOS stopped to keep them safe. Your account wasn't changed; Try again keeps everything from both.`,
          });
          return;
        }
        if (!wrote) set({ phase: "saving" });
        wrote = true;
        try {
          await writeAll(s.uid, c.name, changes);
        } catch (e) {
          if (!isDenied(e)) throw e;
          s.blocked.add(c.name);
          continue;
        }
        if (s.stopped) return;
        for (const [id, v] of changes) markSynced(s, c, id, v);
      }
    }
    if (wrote) saveBase(s.uid, s.base, s.text);
    syncedState(s);
  } catch (e) {
    set({ phase: "error", message: syncMessage(e) });
  } finally {
    s.flushing = false;
    if (s.again && !s.stopped) {
      s.again = false;
      void flush(s);
    }
  }
};

const schedule = (s: Session) => {
  clearTimeout(s.timer);
  s.timer = setTimeout(() => void flush(s), SAVE_DELAY_MS);
};

/** Another device changed something: take it, unless this browser has an unsaved change to the same item. */
const onRemote = (s: Session, side: Side<unknown>, c: Collection<unknown>, changes: RemoteChange[]) => {
  if (s.stopped) return;
  if (ownerOf() !== s.uid) return abandon(s);
  const local = c.read(side.get());
  const base = baseOf(s, c.name);
  // Most of this kind of data deleted elsewhere at once: keep this device's copy and put it back.
  const gone = changes.filter((ch) => ch.v === null && local.has(ch.id)).map((ch) => ch.id);
  if (GUARDED.has(c.name) && isMass(gone.length, local.size)) {
    for (const id of gone) {
      base.delete(id);
      s.text.get(c.name)?.delete(id);
    }
    changes = changes.filter((ch) => !(ch.v === null && local.has(ch.id)));
    restored(gone.length, c.name);
    schedule(s);
  }
  const toLocal = new Map<string, string | null>();
  let pending = false;
  for (const { id, v } of changes) {
    const l = local.get(id);
    const clean = l === undefined ? !base.has(id) || v === null : base.get(id) === hashOf(l);
    // How it was before either change, for settling it field by field.
    const before = syncedText(s, c.name, id);
    markSynced(s, c, id, v);
    if (clean) {
      if ((l ?? null) !== v) toLocal.set(id, v);
      continue;
    }
    // Changed here too, and not saved yet: settle it, and save the result.
    pending = true;
    if (l !== undefined && v !== null && c.merge) {
      const merged = c.merge(l, v, id, before);
      if (merged !== l) toLocal.set(id, merged);
    }
  }
  if (toLocal.size) side.set(c.apply(side.get(), toLocal));
  saveBase(s.uid, s.base, s.text);
  if (pending) schedule(s);
};

const counts = (data: MiosData) => data.tasks.length + data.archive.length;

/** What each collection holds, in words, for "can't sync" messages. */
const LABEL: Record<string, string> = {
  tasks: "tasks",
  events: "activity",
  archive: "deleted tasks",
  repeats: "repeating tasks",
  resources: "resource logs",
  wraps: "stats cards",
  calendarSources: "calendars",
  calendarEvents: "calendar items",
  meds: "daily medicines",
  medLogs: "medicine logs",
  meta: "settings",
  aiLog: "AI notes",
  aiMeta: "AI questions",
};

/** "a", "a and b", "a, b and c". */
const inWords = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** What the account menu says when the server's rules refuse some kinds of data. */
export const partialSyncMessage = (blocked: Iterable<string>): string => {
  const names = [...blocked].map((n) => LABEL[n] ?? n);
  const them = names.length === 1 && !names[0].endsWith("s") ? "it" : "them";
  return `Your ${inWords(names)} can't sync: the server's rules don't allow ${them} yet. They're kept in this browser; everything else syncs.`;
};

/** Synced, or synced except for what the server's rules refuse. */
const syncedState = (s: Session) => {
  const at = new Date().toISOString();
  if (!s.blocked.size) return set({ phase: "synced", message: undefined, lastSyncedAt: at });
  set({ phase: "partial", lastSyncedAt: at, message: partialSyncMessage(s.blocked) });
};

/** Start syncing an account: reconcile with the account, then keep both in step. */
const start = async (uid: string): Promise<void> => {
  stop();
  const s: Session = { uid, base: new Map(), text: new Map(), stops: [], blocked: new Set(), flushing: false, again: false, stopped: false };
  session = s;
  set({ phase: "starting", message: undefined, choice: undefined, firstSync: !loadSaved(uid) });
  setOwner(uid);
  try {
    const remote = new Map<string, Map<string, string>>();
    let firstRefusal: unknown;
    // Every collection at once: one after another took a round trip each, and a slow connection
    // (an iPad on Wi-Fi) left the old tasks on screen for a long time.
    const names = SIDES.flatMap((side) => side.collections.map((c) => c.name));
    const reads = await Promise.allSettled(names.map((name) => readAll(uid, name)));
    reads.forEach((r, i) => {
      if (r.status === "fulfilled") return void remote.set(names[i], r.value);
      if (!isDenied(r.reason)) throw r.reason;
      s.blocked.add(names[i]);
      firstRefusal ??= r.reason;
    });
    // Refused everywhere: the account itself isn't allowed (e.g. email not verified).
    if (!remote.size && firstRefusal) throw firstRefusal;
    if (s.stopped) return;

    const saved = loadSaved(uid);
    let base: Map<string, Map<string, string>> = saved?.base ?? new Map();
    let text: Map<string, Map<string, string>> = saved?.text ?? new Map();
    const firstTime = !saved;
    let replaceLocal = false;
    const remoteTasks = (remote.get("tasks")?.size ?? 0) + (remote.get("archive")?.size ?? 0);
    const localTasks = counts(useMios.getState());
    if (firstTime && remoteTasks > 0 && localTasks > 0) {
      // This browser and the account both have tasks: ask before mixing them.
      set({ phase: "choose", choice: { localTasks, remoteTasks } });
      const keepLocal = await new Promise<boolean>((resolve) => (decide = resolve));
      decide = null;
      if (s.stopped) return;
      set({ phase: "starting", choice: undefined });
      if (!keepLocal) {
        replaceLocal = true;
        // Treat this browser's data as already synced, so the account's copy replaces it.
        base = new Map();
        text = new Map();
        for (const side of SIDES) {
          for (const c of side.collections) {
            const items = c.read(side.get());
            base.set(c.name, new Map([...items].map(([id, v]) => [id, hashOf(v)])));
            if (c.keepsBase) text.set(c.name, new Map(items));
          }
        }
      }
    }

    const planFor = (side: Side<unknown>, c: Collection<unknown>) =>
      reconcile(c.read(side.get()), remote.get(c.name) ?? new Map(), (base.get(c.name) ?? new Map()) as Base, c.merge, text.get(c.name));

    // Was one side wiped since the last sync (most of some kind of data deleted at once: a copy that was
    // cleared or replaced)? Then nothing is deleted anywhere: every kind of data keeps everything from
    // both sides, and settings come from the side that wasn't wiped.
    let wiped: "account" | "browser" | null = null;
    if (!replaceLocal && Date.now() > massDeleteAllowedUntil) {
      for (const side of SIDES) {
        for (const c of side.collections) {
          if (wiped || s.blocked.has(c.name) || !GUARDED.has(c.name)) continue;
          const plan = planFor(side, c);
          const goneThere = [...plan.toLocal.values()].filter((v) => v === null).length;
          const goneHere = [...plan.toRemote.values()].filter((v) => v === null).length;
          if (isMass(goneThere, c.read(side.get()).size)) wiped = "account";
          else if (isMass(goneHere, remote.get(c.name)?.size ?? 0)) wiped = "browser";
        }
      }
    }
    const putBack: string[] = [];

    for (const side of SIDES) {
      for (const c of side.collections) {
        if (s.blocked.has(c.name)) continue;
        const local = c.read(side.get());
        let plan = planFor(side, c);
        if (wiped) {
          const lost = [...(wiped === "account" ? plan.toLocal : plan.toRemote).values()].some((v) => v === null);
          const survivor: Merge = wiped === "account" ? (l) => l : (_l, r) => r;
          if (SINGLES.has(c.name)) {
            plan = reconcile(local, remote.get(c.name) ?? new Map(), new Map(), survivor);
          } else if (lost) {
            plan = reconcile(local, remote.get(c.name) ?? new Map(), new Map(), c.merge);
            putBack.push(LABEL[c.name] ?? c.name);
          }
        }
        if (plan.toLocal.size) side.set(c.apply(side.get(), plan.toLocal));
        if (plan.toRemote.size) {
          try {
            await writeAll(uid, c.name, plan.toRemote);
          } catch (e) {
            if (!isDenied(e)) throw e;
            s.blocked.add(c.name);
            continue;
          }
        }
        if (s.stopped) return;
        s.base.set(c.name, plan.base);
        if (c.keepsBase) {
          // Both sides now hold the same JSON for every item: keep it for the next merge.
          const now = c.read(side.get());
          const kept = new Map<string, string>();
          for (const [id, h] of plan.base) {
            const v = now.get(id);
            if (v !== undefined && hashOf(v) === h) kept.set(id, v);
          }
          s.text.set(c.name, kept);
        }
      }
    }
    saveBase(uid, s.base, s.text);
    set({ firstSync: false });
    if (putBack.length) {
      set({
        notice:
          wiped === "account"
            ? `Your account was missing ${inWords(putBack)} that this device still had, so MiOS put them back.`
            : `This browser was missing ${inWords(putBack)} that your account still had, so MiOS brought them back.`,
      });
    }
    syncedState(s);

    for (const side of SIDES) {
      s.stops.push(side.subscribe(() => schedule(s)));
      for (const c of side.collections) {
        if (s.blocked.has(c.name)) continue;
        s.stops.push(
          listen(
            uid,
            c.name,
            (changes) => onRemote(s, side, c, changes),
            (e) => set({ phase: "error", message: syncMessage(e) }),
          ),
        );
      }
    }
    // Leaving: save now. Coming back after a while (a tablet that slept, a tab left in the background):
    // the browser may have dropped the live connection without saying so, so reconnect right away
    // and catch up on what changed elsewhere, instead of showing the old tasks until it notices.
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        void flush(s);
      } else if (hiddenAt && Date.now() - hiddenAt >= RECONNECT_AFTER_MS) {
        hiddenAt = 0;
        void reconnect();
      }
    };
    const onOnline = () => void reconnect();
    document.addEventListener("visibilitychange", onVisibility);
    if (typeof window !== "undefined") window.addEventListener("online", onOnline);
    s.stops.push(() => {
      document.removeEventListener("visibilitychange", onVisibility);
      if (typeof window !== "undefined") window.removeEventListener("online", onOnline);
    });
  } catch (e) {
    if (!s.stopped) set({ phase: "error", message: syncMessage(e) });
  }
};

/** This browser's copy is no longer this account's (signed out in another tab): stop, without saving. */
const abandon = (s: Session) => {
  if (session !== s) return;
  stop();
  set({ phase: "off", message: undefined });
};

/** Say that MiOS kept data another device deleted all at once. */
const restored = (n: number, name: string) => {
  set({ notice: `Another device deleted ${n} of your ${LABEL[name] ?? name} at once, so MiOS kept this device's copy and put them back.` });
};

const stop = () => {
  if (!session) return;
  session.stopped = true;
  // A deliberate mass delete belongs to the session it was meant for.
  massDeleteAllowedUntil = 0;
  clearTimeout(session.timer);
  session.stops.forEach((f) => f());
  session = null;
  decide?.(true);
};

/** Save anything waiting right now (before signing out). */
export const flushNow = async (): Promise<void> => {
  const s = session;
  if (!s || useAccount.getState().phase === "choose") return;
  clearTimeout(s.timer);
  await flush(s);
};

/** What signing out right now would lose. */
export type SignOutRisk =
  | { kind: "safe" }
  /** Email not verified: nothing was ever copied to the account. */
  | { kind: "unverified"; tasks: number }
  /** Verified, but some changes haven't reached the account (offline, or sync failing). */
  | { kind: "unsaved"; items: number; reason?: string };

const SIGN_OUT_WAIT_MS = 8_000;

/** Items here that differ from what the account last confirmed. */
const unsavedCount = (base: ReadonlyMap<string, ReadonlyMap<string, string>>): number => {
  let n = 0;
  for (const side of SIDES) {
    const state = side.get();
    for (const c of side.collections) {
      const local = c.read(state);
      const b = base.get(c.name) ?? new Map<string, string>();
      for (const [id, v] of local) if (b.get(id) !== hashOf(v)) n++;
      for (const id of b.keys()) if (!local.has(id)) n++;
    }
  }
  return n;
};

const hasAnyData = (data: MiosData) =>
  data.tasks.length + data.archive.length + data.events.length + data.resourceEntries.length + data.calendarEvents.length > 0;

/**
 * Before signing out: save what's waiting (giving up after a few seconds, e.g.
 * offline), then say whether anything would be lost. Signing out clears this
 * browser, so anything not in the account is gone for good.
 */
export const checkBeforeSignOut = async (): Promise<SignOutRisk> => {
  const { account, phase, message } = useAccount.getState();
  if (!account) return { kind: "safe" };
  if (!account.verified) {
    const data = useMios.getState();
    return hasAnyData(data) ? { kind: "unverified", tasks: data.tasks.length + data.archive.length } : { kind: "safe" };
  }
  const s = session;
  if (!s || phase === "choose") {
    // Sync never finished starting here: compare with what was last synced on this browser.
    const items = unsavedCount(loadBase(account.uid) ?? new Map());
    return items ? { kind: "unsaved", items, reason: message } : { kind: "safe" };
  }
  clearTimeout(s.timer);
  const deadline = Date.now() + SIGN_OUT_WAIT_MS;
  const settled = (async () => {
    // A save already running finishes first; then one more pass picks up anything newer.
    while (s.flushing && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
    await flush(s);
  })();
  const timedOut = await Promise.race([settled.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), SIGN_OUT_WAIT_MS))]);
  const items = unsavedCount(s.base);
  if (!items) return { kind: "safe" };
  return {
    kind: "unsaved",
    items,
    reason: timedOut ? "MiOS can't reach your account right now." : useAccount.getState().message,
  };
};

/** The answer to the first-sign-in question. */
export const chooseFirstSync = (keepLocal: boolean) => decide?.(keepLocal);

/** Try again after an error. */
export const retrySync = () => {
  const a = useAccount.getState().account;
  if (a?.verified) void start(a.uid);
};

/** Signing out: stop syncing and clear this browser, so the next person sees nothing. */
export const forgetLocalData = () => {
  // First, so a tab still syncing this account stops before it sees the cleared copy.
  setOwner(null);
  stop();
  try {
    localStorage.removeItem(BASE_KEY);
  } catch {
    // ignore
  }
  useMios.getState().reset();
  useAi.getState().reset();
  // The next person on this browser shouldn't reach this person's Google Calendar.
  forgetGoogleToken();
  set({ phase: "off", message: undefined, choice: undefined, lastSyncedAt: undefined });
};

/**
 * Delete the account for good: confirm it's really them, stop syncing,
 * delete everything synced, delete the sign-in, then clear this browser.
 * Throws (with nothing deleted) if the confirmation fails.
 */
export const deleteAccount = async (password?: string): Promise<void> => {
  const account = useAccount.getState().account;
  if (!account) return;
  await confirmItsYou(password);
  stop();
  set({ phase: "starting", message: undefined });
  // Unverified email accounts never synced (the rules don't allow it), so there's nothing stored.
  // End Google Calendar's lasting approvals while this sign-in still works (best effort).
  if (account.verified) {
    const g = useMios.getState().google;
    for (const pass of [g.pass, ...googleAccounts(g).map((a) => a.pass)]) if (pass) await revokePass(pass);
  }
  if (account.verified) await deleteAll(account.uid, SYNCED_COLLECTIONS);
  await deleteSignIn();
  forgetLocalData();
};

const syncMessage = (e: unknown): string => {
  const code = (e as { code?: string })?.code ?? "";
  if (code === "permission-denied") {
    return useAccount.getState().account?.verified
      ? "The server refused to sync this account. Its security rules may be out of date."
      : "Your account isn't allowed to sync yet. Verify your email, then try again.";
  }
  if (code === "unavailable") return "No connection. Changes are saved here and sync when you're back online.";
  if (code === "resource-exhausted") return "The sync limit for today is used up. Changes are saved here and sync later.";
  return "Sync stopped. Your changes are saved in this browser.";
};

/** Mounted once in the app shell: follows sign-in and starts or stops sync. */
export const startAccountWatch = (): (() => void) => {
  if (!firebaseConfigured()) {
    set({ status: "guest", account: null });
    return () => {};
  }
  let uid: string | null = null;
  const onStorage = (e: StorageEvent) => {
    if (e.key === OWNER_KEY && session && e.newValue !== session.uid) abandon(session);
  };
  const win = typeof window === "undefined" ? undefined : window;
  win?.addEventListener("storage", onStorage);
  const unsub = watchAccount((account) => {
    set({ status: account ? "signed-in" : "guest", account });
    const next = account?.verified ? account.uid : null;
    if (next === uid) return;
    uid = next;
    if (next) void start(next);
    else stop();
  });
  return () => {
    win?.removeEventListener("storage", onStorage);
    unsub();
    stop();
  };
};

/** After verifying the email in another tab. */
export const accountRefreshed = (account: Account) => {
  set({ account });
  if (account.verified && session?.uid !== account.uid) void start(account.uid);
};
