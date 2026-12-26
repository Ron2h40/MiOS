"use client";

import { appStorage } from "./demo";
import { create } from "zustand";
import { migrateModeIds } from "@/core";
import { confirmItsYou, deleteSignIn, watchAccount, type Account } from "@/integrations/firebase/auth";
import { firebaseConfigured } from "@/integrations/firebase/client";
import { forgetGoogleToken } from "@/integrations/google/client";
import { revokePass } from "@/integrations/google/renew";
import { hashOf, reconcile, type Base, type Plan } from "@/integrations/firebase/reconcile";
import {
  deleteAll,
  deleteAllBackups,
  deleteAllChunks,
  deleteOldBackups,
  isConflict,
  isDenied,
  listBackups,
  openCollection,
  readAll,
  readBackup,
  reconnect,
  saveBackup,
  writeAll,
  type BackupData,
  type BackupInfo,
  type RemoteChange,
} from "@/integrations/firebase/remote";
import { useAi } from "./ai";
import { clearDeviceChunks, deleteDeviceStore, deviceHeads, forgetSealed } from "./chunkStore";
import { googleAccounts, useMios, type MiosData } from "./store";
import { AI_COLLECTIONS, isSealedRemoval, MIOS_COLLECTIONS, SYNCED_COLLECTIONS, type AiData, type Collection } from "./syncCollections";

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
  /** Something sync did on its own that the person should know about (a backup it saved). */
  notice?: string;
  /** Syncing this account on this browser for the first time: its data is on its way. */
  firstSync?: boolean;
}

export const useAccount = create<AccountState>()(() => ({ status: "loading", account: null, phase: "off" }));

/**
 * Whether this browser has heard from the account since it opened: a guest,
 * or signed in and past the first sync (or that sync failed, e.g. offline).
 * Things made automatically (today's repeat days) wait for this, so a day
 * finished or deleted on another device isn't made again here.
 */
export const heardFromAccount = (a: Pick<AccountState, "status" | "account" | "phase">): boolean =>
  a.status === "guest" || (a.status === "signed-in" && (!a.account?.verified || !["off", "starting", "choose"].includes(a.phase)));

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

/** Storage refused the record (blocked or full): then the check can't work, so it doesn't stop sync. */
let ownerUnknown = false;

const ownsCopy = (uid: string): boolean => {
  if (ownerUnknown) return true;
  try {
    return appStorage().getItem(OWNER_KEY) === uid;
  } catch {
    return true;
  }
};

const setOwner = (uid: string | null) => {
  try {
    if (uid) appStorage().setItem(OWNER_KEY, uid);
    else appStorage().removeItem(OWNER_KEY);
    ownerUnknown = false;
  } catch {
    ownerUnknown = uid !== null;
  }
};

/**
 * A sync that deletes at least half of one kind of the person's records (and
 * at least MASS_MIN) at once saves a backup first, so it can be undone from
 * Settings. Nothing is blocked: it may well be on purpose. Calendars and AI
 * notes are left out, since removing a calendar or clearing what MiOS learned
 * deletes them in bulk as a matter of course.
 */
const GUARDED = new Set(["tasks", "events", "archive", "repeats", "resources", "wraps", "meds", "medLogs"]);
const MASS_MIN = 5;
const isMass = (deleting: number, total: number) => deleting >= MASS_MIN && deleting >= total / 2;

/** `base`: a fingerprint of every item. `text`: the full JSON, for collections that merge field by field. */
type BaseStore = { uid: string; base: Record<string, Record<string, string>>; text?: Record<string, Record<string, string>> };
type Maps = Map<string, Map<string, string>>;

const toMaps = (o: Record<string, Record<string, string>> = {}): Maps =>
  new Map(Object.entries(o).map(([name, ids]) => [name, new Map(Object.entries(ids))]));

const loadSaved = (uid: string): { base: Maps; text: Maps } | null => {
  try {
    const saved = JSON.parse(appStorage().getItem(BASE_KEY) ?? "null") as BaseStore | null;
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
    appStorage().setItem(BASE_KEY, JSON.stringify(out));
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
  /** Collections holding an item too big for the account: that item waits here, the rest syncs. */
  big: Set<string>;
  flushing: boolean;
  again: boolean;
  stopped: boolean;
  /** Rounds in a row the account held something newer than this device had heard. */
  clashes: number;
}

let session: Session | null = null;
let decide: ((keepLocal: boolean) => void) | null = null;

const SAVE_DELAY_MS = 800;
/** Rounds of "changed elsewhere" in a row before MiOS stops retrying and says so. */
const MAX_CLASHES = 5;
/**
 * The most one item can be, as the account stores it: the security rules
 * refuse 1,000,000 characters or more, and Firestore refuses a document over
 * 1 MiB whatever it holds. Checked here, in bytes, so one outsized item waits
 * on this device instead of the write failing and taking everything else with
 * it.
 */
const MAX_ITEM_BYTES = 1_000_000;

/** Is this item too big for the account? Measured only when it could be. */
const tooBig = (v: string): boolean => v.length * 3 >= MAX_ITEM_BYTES && new TextEncoder().encode(v).length >= MAX_ITEM_BYTES;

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
  if (!ownsCopy(s.uid)) return abandon(s);
  if (s.flushing) {
    s.again = true;
    return;
  }
  s.flushing = true;
  try {
    let wrote = false;
    let clashed = false;
    // Worked out again every round, so it clears itself once the item is made smaller or deleted.
    s.big.clear();
    for (const side of SIDES) {
      const state = side.get();
      for (const c of side.collections) {
        if (s.blocked.has(c.name)) continue;
        const local = c.read(state);
        const base = baseOf(s, c.name);
        const changes = new Map<string, string | null>();
        for (const [id, v] of local) if (base.get(id) !== hashOf(v)) changes.set(id, v);
        for (const id of base.keys()) if (!local.has(id)) changes.set(id, null);
        // Too big for the account: left out, so the others in here still save.
        for (const [id, v] of changes) {
          if (v === null || !tooBig(v)) continue;
          changes.delete(id);
          s.big.add(c.name);
        }
        if (!changes.size) continue;
        // Checked again right before writing: another tab may have signed out meanwhile.
        if (!ownsCopy(s.uid)) return abandon(s);
        const deleting = [...changes.values()].filter((v) => v === null).length;
        // Old months moving into sealed chunks isn't a mass deletion: they're kept there.
        const notSealed = [...changes].filter(([id, v]) => v === null && !isSealedRemoval(c.name, id, s.text.get(c.name)?.get(id))).length;
        if (GUARDED.has(c.name) && isMass(notSealed, base.size) && !backedUpJustNow()) {
          const what = `${deleting} ${LABEL[c.name] ?? c.name}`;
          if (await backupAccount(s.uid, `Before deleting ${what}`)) {
            set({ notice: `MiOS saved a backup before deleting ${what}. Settings → Account → Restore a backup brings them back.` });
          }
          if (s.stopped) return;
        }
        if (!wrote) set({ phase: "saving" });
        wrote = true;
        try {
          // What the account should still hold for each of these, so a change
          // made elsewhere since isn't written over.
          await writeAll(s.uid, c.name, changes, new Map([...changes.keys()].map((id) => [id, base.get(id) ?? null])));
        } catch (e) {
          // Changed elsewhere: leave this one unsaved. The listener brings the
          // newer copy, onRemote merges, and the result is sent after.
          if (isConflict(e)) {
            clashed = true;
            continue;
          }
          if (!isDenied(e)) throw e;
          s.blocked.add(c.name);
          continue;
        }
        if (s.stopped) return;
        for (const [id, v] of changes) markSynced(s, c, id, v);
      }
    }
    if (wrote) saveBase(s.uid, s.base, s.text);
    if (!clashed) {
      s.clashes = 0;
      syncedState(s);
      return;
    }
    // Normally the newer copy is already on its way. If it never comes, stop
    // asking rather than reading the same items over and over.
    if (++s.clashes > MAX_CLASHES) {
      s.clashes = 0;
      set({ phase: "error", message: "Another device changed the same thing at the same time. Your changes are saved here. Press Try again." });
      return;
    }
    set({ phase: "saving" });
    schedule(s);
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
  if (!ownsCopy(s.uid)) return abandon(s);
  const local = c.read(side.get());
  const base = baseOf(s, c.name);
  // Most of this kind of data deleted elsewhere at once: keep a backup of this device's copy first.
  const gone = changes.filter((ch) => ch.v === null && local.has(ch.id) && !isSealedRemoval(c.name, ch.id, local.get(ch.id))).length;
  if (GUARDED.has(c.name) && isMass(gone, local.size) && !backedUpJustNow()) {
    void saveSafely(s.uid, localData(), `This device's copy, before another device deleted ${gone} ${LABEL[c.name] ?? c.name}`);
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
  if (pending) {
    // A newer copy arrived and was settled, so the next round has something new
    // to save: that isn't the standstill MAX_CLASHES is there to stop. Two
    // devices changing the same thing over and over keep retrying, and settle.
    s.clashes = 0;
    schedule(s);
  }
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

/** What the account menu says when one item is past the size the account takes. */
export const tooBigMessage = (big: Iterable<string>): string => {
  const names = [...big].map((n) => LABEL[n] ?? n);
  return `Something in your ${inWords(names)} is too big to sync (over 1 MB), so it's kept in this browser. Making it shorter, or deleting it, lets it save; everything else syncs.`;
};

/** Synced, or synced except for what the account won't take. */
const syncedState = (s: Session) => {
  const at = new Date().toISOString();
  if (!s.blocked.size && !s.big.size) return set({ phase: "synced", message: undefined, lastSyncedAt: at });
  const parts = [s.blocked.size ? partialSyncMessage(s.blocked) : "", s.big.size ? tooBigMessage(s.big) : ""].filter(Boolean);
  set({ phase: "partial", lastSyncedAt: at, message: parts.join(" ") });
};

/** Start syncing an account: reconcile with the account, then keep both in step. */
const start = async (uid: string): Promise<void> => {
  stop();
  const s: Session = { uid, base: new Map(), text: new Map(), stops: [], blocked: new Set(), big: new Set(), flushing: false, again: false, stopped: false, clashes: 0 };
  session = s;
  set({ phase: "starting", message: undefined, choice: undefined, firstSync: !loadSaved(uid) });
  setOwner(uid);
  try {
    const remote = new Map<string, Map<string, string>>();
    let firstRefusal: unknown;
    // Every collection at once: one after another took a round trip each, and a slow connection
    // (an iPad on Wi-Fi) left the old tasks on screen for a long time.
    const names = SIDES.flatMap((side) => side.collections.map((c) => c.name));
    // One live query per collection: its first answer is the read, and it then keeps this device up to date.
    const live = new Map(names.map((name) => [name, openCollection(uid, name, (e) => set({ phase: "error", message: syncMessage(e) }))]));
    for (const l of live.values()) s.stops.push(l.stop);
    const reads = await Promise.allSettled(names.map((name) => live.get(name)!.first));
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
        // This browser's sealed months go with the rest of its data.
        void deleteDeviceStore();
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

    // The day's backup, of the account as it was before this device changes anything.
    void dailyBackup(uid, remote);
    const plans = new Map<string, Plan>();
    for (const side of SIDES) {
      for (const c of side.collections) {
        if (s.blocked.has(c.name)) continue;
        plans.set(c.name, reconcile(c.read(side.get()), remote.get(c.name) ?? new Map(), (base.get(c.name) ?? new Map()) as Base, c.merge, text.get(c.name)));
      }
    }
    // Most of some kind of data about to be deleted on one side: back that side up first.
    const here = localData();
    // Old months moving into sealed chunks (on another device, or here before a reload) don't count: they're kept there.
    const lost = (name: string, toward: "toLocal" | "toRemote") =>
      [...(plans.get(name)?.[toward] ?? [])].filter(
        ([id, v]) => v === null && !isSealedRemoval(name, id, toward === "toLocal" ? here[name]?.[id] : remote.get(name)?.get(id)),
      ).length;
    const massLost = (toward: "toLocal" | "toRemote") =>
      [...plans.keys()].find((name) => {
        const size = toward === "toLocal" ? Object.keys(here[name] ?? {}).length : (remote.get(name)?.size ?? 0);
        return GUARDED.has(name) && isMass(lost(name, toward), size);
      });
    const fromAccount = massLost("toRemote");
    if (fromAccount && !replaceLocal) {
      await backupAccount(uid, `Before deleting ${lost(fromAccount, "toRemote")} ${LABEL[fromAccount] ?? fromAccount}`, remote);
    }
    const fromHere = massLost("toLocal");
    if (fromHere) {
      await saveSafely(uid, here, `This device's copy, before syncing the deletion of ${lost(fromHere, "toLocal")} ${LABEL[fromHere] ?? fromHere}`);
    }
    if (s.stopped) return;

    for (const side of SIDES) {
      for (const c of side.collections) {
        if (s.blocked.has(c.name)) continue;
        const plan = plans.get(c.name)!;
        if (plan.toLocal.size) side.set(c.apply(side.get(), plan.toLocal));
        // Too big for the account: left out of this write, and out of the base,
        // so it stays a pending change and the rest of the collection still saves.
        for (const [id, v] of plan.toRemote) {
          if (v === null || !tooBig(v)) continue;
          plan.toRemote.delete(id);
          plan.base.delete(id);
          s.big.add(c.name);
        }
        if (plan.toRemote.size) {
          try {
            // The account as this first read found it: anything written since is merged in instead.
            const was = remote.get(c.name);
            const v = (id: string) => was?.get(id);
            await writeAll(uid, c.name, plan.toRemote, new Map([...plan.toRemote.keys()].map((id) => [id, v(id) === undefined ? null : hashOf(v(id)!)])));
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
    syncedState(s);

    for (const side of SIDES) {
      s.stops.push(side.subscribe(() => schedule(s)));
      for (const c of side.collections) {
        if (s.blocked.has(c.name)) continue;
        live.get(c.name)?.follow((changes) => onRemote(s, side, c, changes));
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

// ---------------------------------------------------------------------------
// Backups (kept in the account for 14 days; see firestore.rules)
// ---------------------------------------------------------------------------

/** One big deletion often spans several saves (and kinds of data): one backup covers them. */
const BACKUP_GAP_MS = 2 * 60_000;
let lastBackupAt = 0;
const backedUpJustNow = () => Date.now() - lastBackupAt < BACKUP_GAP_MS;

const toData = (maps: Maps): BackupData => Object.fromEntries([...maps].map(([name, items]) => [name, Object.fromEntries(items)]));

/** This device's data, every kind. */
const localData = (): BackupData => {
  const out: BackupData = {};
  for (const side of SIDES) for (const c of side.collections) out[c.name] = Object.fromEntries(c.read(side.get()));
  return out;
};

/** Everything in the account right now, straight from the server (what the rules refuse is left out). */
const readAccount = async (uid: string): Promise<Maps> => {
  const reads = await Promise.allSettled(SYNCED_COLLECTIONS.map((name) => readAll(uid, name)));
  const out: Maps = new Map();
  reads.forEach((r, i) => {
    if (r.status === "fulfilled") out.set(SYNCED_COLLECTIONS[i], r.value);
    else if (!isDenied(r.reason)) throw r.reason;
  });
  return out;
};

/** Save a backup; false if it couldn't be (offline, or the rules for backups aren't published yet). */
const saveSafely = async (uid: string, data: BackupData, reason: string): Promise<boolean> => {
  lastBackupAt = Date.now();
  try {
    await saveBackup(uid, data, reason);
    return true;
  } catch (e) {
    console.warn("MiOS couldn't save a backup:", e);
    lastBackupAt = 0;
    return false;
  }
};

/** Back up the account as it is (read now, unless already read). */
const backupAccount = async (uid: string, reason: string, already?: Maps): Promise<boolean> => {
  try {
    return await saveSafely(uid, toData(already ?? (await readAccount(uid))), reason);
  } catch (e) {
    console.warn("MiOS couldn't read the account for a backup:", e);
    return false;
  }
};

const dayOf = (ms: number) => new Date(ms).toDateString();

/** The first sync of the day saves that day's backup, then drops backups past their 14 days. */
const dailyBackup = async (uid: string, remote: Maps): Promise<void> => {
  const data = toData(remote); // now, before this sync changes anything
  if (!Object.values(data).some((items) => Object.keys(items).length)) return;
  try {
    const [latest] = await listBackups(uid, 1);
    if (latest && dayOf(latest.at) === dayOf(Date.now())) return;
    if (await saveSafely(uid, data, "Daily backup")) await deleteOldBackups(uid);
  } catch (e) {
    console.warn("MiOS couldn't check the day's backup:", e);
  }
};

/** Before something deletes a lot on purpose (Erase everything, Import JSON). True if saved, or nothing to save. */
export const backupBeforeBigChange = async (reason: string): Promise<boolean> => {
  const s = session;
  if (!s || s.stopped) return true;
  return backupAccount(s.uid, reason);
};

export type { BackupInfo };

/** The account's saved backups, newest first. */
export const accountBackups = async (): Promise<BackupInfo[]> => {
  const s = session;
  if (!s) throw new Error("Sign in and let MiOS sync first.");
  return listBackups(s.uid);
};

/**
 * Put a backup back, in the account and on this device (other devices follow).
 * The data as it is now is backed up first, so a restore can be undone too.
 * Kinds of data the backup doesn't have (added to MiOS later) are left as they are.
 */
export const restoreBackup = async (id: string): Promise<void> => {
  const s = session;
  if (!s || s.stopped) throw new Error("Sign in and let MiOS sync first.");
  const uid = s.uid;
  const [data, now] = await Promise.all([readBackup(uid, id), readAccount(uid)]);
  if (!(await saveSafely(uid, toData(now), "Before restoring a backup"))) {
    throw new Error("MiOS couldn't save a backup of your data as it is now, so nothing was restored. Check your connection and try again.");
  }
  stop();
  const base: Maps = new Map();
  const text: Maps = new Map();
  for (const side of SIDES) {
    for (const c of side.collections) {
      const want = data[c.name];
      if (!want || !now.has(c.name)) continue;
      const wanted = new Map(Object.entries(want));
      const diff = (have: Map<string, string>) => {
        const changes = new Map<string, string | null>();
        for (const [k, v] of wanted) if (have.get(k) !== v) changes.set(k, v);
        for (const k of have.keys()) if (!wanted.has(k)) changes.set(k, null);
        return changes;
      };
      const toRemote = diff(now.get(c.name)!);
      // The account as it was read a moment ago: a change from another device since stops the restore rather than erasing it.
      const had = now.get(c.name)!;
      if (toRemote.size) {
        await writeAll(uid, c.name, toRemote, new Map([...toRemote.keys()].map((id) => [id, had.has(id) ? hashOf(had.get(id)!) : null])));
      }
      const toLocal = diff(c.read(side.get()));
      if (toLocal.size) side.set(c.apply(side.get(), toLocal));
      base.set(c.name, new Map([...wanted].map(([k, v]) => [k, hashOf(v)])));
      if (c.keepsBase) text.set(c.name, wanted);
    }
  }
  // Kinds of data left alone keep their last sync.
  const saved = loadSaved(uid);
  for (const [name, ids] of saved?.base ?? []) if (!base.has(name)) base.set(name, ids);
  for (const [name, ids] of saved?.text ?? []) if (!text.has(name)) text.set(name, ids);
  saveBase(uid, base, text);
  void start(uid);
};

const stop = () => {
  if (!session) return;
  session.stopped = true;
  // A backup covers the big change of the session it was made in.
  lastBackupAt = 0;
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
  // Sealed months from before signing in that haven't reached the account yet are only here.
  const notUploaded = (await deviceHeads().catch(() => [])).length;
  if (notUploaded) return { kind: "unsaved", items: notUploaded, reason: "Older months from before you signed in haven't reached your account yet." };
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
    appStorage().removeItem(BASE_KEY);
  } catch {
    // ignore
  }
  useMios.getState().reset();
  useAi.getState().reset();
  void clearDeviceChunks();
  // The next person on this browser shouldn't reach this person's Google Calendar.
  forgetGoogleToken();
  set({ phase: "off", message: undefined, choice: undefined, lastSyncedAt: undefined });
};

/**
 * Erase sealed months (Settings → Erase everything). In the account they're
 * protected, so it's allowed only right after confirming it's really them
 * (see firestore.rules); on this device, right away.
 */
export const eraseSealedMonths = async (password?: string): Promise<void> => {
  const { account } = useAccount.getState();
  if (account?.verified) {
    await confirmItsYou(password);
    await deleteAllChunks(account.uid);
    forgetSealed(account.uid);
  }
  await deleteDeviceStore();
  if (!account?.verified) forgetSealed("device");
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
  if (account.verified) {
    await deleteAll(account.uid, SYNCED_COLLECTIONS);
    // Allowed now because they just confirmed it's them (see firestore.rules).
    try {
      await deleteAllBackups(account.uid);
      await deleteAllChunks(account.uid);
    } catch (e) {
      if (!isDenied(e)) throw e;
    }
  }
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
  if (code === "conflict") return "Another device changed the same thing at the same time. Your changes are saved here. Press Try again.";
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
