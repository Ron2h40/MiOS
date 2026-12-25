"use client";

import {
  collection,
  disableNetwork,
  doc,
  getDocs,
  enableNetwork,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  where,
  writeBatch,
  type Unsubscribe,
} from "firebase/firestore";
import type { ChunkHead, MonthChunk, MonthDetails } from "@/core";
import { firestore } from "./client";
import { docId, hashOf, idOfDoc } from "./reconcile";

/**
 * Firestore reads and writes for sync. Data lives at
 * users/{uid}/{collection}/{item}, one document per item, each holding the
 * item as JSON text in `v` (and the server time of the write in `t`).
 */

const MAX_BATCH = 400; // Firestore allows 500 writes per batch; keep headroom.
/** Checked writes read every item first, so they count twice against the same 500. */
const MAX_CHECKED = 150;

/**
 * The account holds something this device hasn't heard about yet, so the
 * write was refused rather than written over it. The live listener brings the
 * newer copy in a moment; the change is merged with it and sent again.
 */
export class ConflictError extends Error {
  readonly code = "conflict";
  constructor(readonly ids: readonly string[]) {
    super(`${ids.length} item(s) changed in the account since this device last heard.`);
  }
}

export const isConflict = (e: unknown): boolean => (e as { code?: string })?.code === "conflict";

const col = (uid: string, name: string) => collection(firestore(), "users", uid, name);

/** Everything in one collection, straight from the server. */
export const readAll = async (uid: string, name: string): Promise<Map<string, string>> => {
  const snap = await getDocsFromServer(col(uid, name));
  const out = new Map<string, string>();
  for (const d of snap.docs) {
    const v = d.get("v");
    if (typeof v === "string") out.set(idOfDoc(d.id), v);
  }
  return out;
};

/**
 * Write a set of changes: JSON to save, or null to delete.
 *
 * With `expected` (the hash of what this device last heard for each item, or
 * null for "wasn't there"), every item is read inside a transaction and the
 * write happens only if the account still holds that. This matters most when
 * the connection drops: a plain batch is queued by Firestore and sent on
 * reconnect, writing whole items over whatever another device changed
 * meanwhile. A transaction can't be queued — offline it fails, so the change
 * stays here, waiting to be merged with what the other device did.
 *
 * Costs one read per item written. Without `expected` the write is a plain
 * batch, for data nothing merges into (deleting an account).
 */
export const writeAll = async (
  uid: string,
  name: string,
  changes: ReadonlyMap<string, string | null>,
  expected?: ReadonlyMap<string, string | null>,
): Promise<void> => {
  const entries = [...changes];
  if (!expected) {
    for (let i = 0; i < entries.length; i += MAX_BATCH) {
      const batch = writeBatch(firestore());
      for (const [id, v] of entries.slice(i, i + MAX_BATCH)) {
        const ref = doc(col(uid, name), docId(id));
        if (v === null) batch.delete(ref);
        else batch.set(ref, { v, t: serverTimestamp() });
      }
      await batch.commit();
    }
    return;
  }
  for (let i = 0; i < entries.length; i += MAX_CHECKED) {
    const part = entries.slice(i, i + MAX_CHECKED);
    await runTransaction(firestore(), async (tx) => {
      const refs = part.map(([id]) => doc(col(uid, name), docId(id)));
      // Every read first: a transaction allows no read after its first write.
      const snaps = await Promise.all(refs.map((ref) => tx.get(ref)));
      const clashed: string[] = [];
      snaps.forEach((snap, j) => {
        const [id] = part[j];
        if (!expected.has(id)) return;
        const v = snap.get("v");
        if ((typeof v === "string" ? hashOf(v) : null) !== expected.get(id)) clashed.push(id);
      });
      if (clashed.length) throw new ConflictError(clashed);
      part.forEach(([, v], j) => {
        if (v === null) tx.delete(refs[j]);
        else tx.set(refs[j], { v, t: serverTimestamp() });
      });
    });
  }
};

/**
 * Drop and reopen the connection to the server. Live listeners pick up where
 * they left off (only what changed since is sent), and unsaved writes stay
 * queued. Used when the page comes back after the browser may have silently
 * cut the connection.
 */
let reconnecting: Promise<void> | null = null;
export const reconnect = (): Promise<void> =>
  (reconnecting ??= (async () => {
    try {
      await disableNetwork(firestore());
      await enableNetwork(firestore());
    } catch {
      // Already reconnecting or offline: Firestore retries on its own.
    } finally {
      reconnecting = null;
    }
  })());

export const isDenied = (e: unknown): boolean => (e as { code?: string })?.code === "permission-denied";

/**
 * Delete every item in the given collections (used when an account is
 * deleted). A collection the security rules don't cover can't hold anything
 * (writes there were refused too), so it's skipped, as long as the others
 * prove this account can read its own data. If every one is refused, nothing
 * is deleted and the error is thrown.
 */
export const deleteAll = async (uid: string, names: readonly string[]): Promise<string[]> => {
  const skipped: string[] = [];
  for (const name of names) {
    try {
      const snap = await getDocsFromServer(col(uid, name));
      const ids = snap.docs.map((d) => idOfDoc(d.id));
      if (ids.length) await writeAll(uid, name, new Map(ids.map((id) => [id, null])));
    } catch (e) {
      if (!isDenied(e)) throw e;
      skipped.push(name);
    }
  }
  if (names.length && skipped.length === names.length) {
    throw Object.assign(new Error("Every collection was refused."), { code: "permission-denied" });
  }
  return skipped;
};

export interface RemoteChange {
  id: string;
  /** New JSON, or null when the item was deleted. */
  v: string | null;
}

/** One synced collection, read and then followed live by a single query. */
export interface LiveCollection {
  /** Everything in it, once the server has answered (rejected when offline or refused). */
  first: Promise<Map<string, string>>;
  /** Pass on changes from here on; any that arrived after `first` are passed on right away. */
  follow(onChanges: (changes: RemoteChange[]) => void): void;
  stop: Unsubscribe;
}

const offline = () =>
  Object.assign(new Error("Failed to get documents from server: the client is offline."), { code: "unavailable" });

/**
 * Read a collection and follow it live with one query, so opening the app
 * reads the account once (a separate read and then a listener read it twice:
 * Firestore charges a listener's first answer in full). This browser's own
 * writes are skipped: they're already applied here. Changes that arrive
 * before `follow` is called wait for it, so the first sync can finish first.
 */
export const openCollection = (uid: string, name: string, onError: (e: Error) => void): LiveCollection => {
  let settle!: { resolve: (items: Map<string, string>) => void; reject: (e: unknown) => void };
  const first = new Promise<Map<string, string>>((resolve, reject) => (settle = { resolve, reject }));
  let answered = false;
  let deliver: ((changes: RemoteChange[]) => void) | null = null;
  const waiting: RemoteChange[] = [];
  const unsubscribe = onSnapshot(
    col(uid, name),
    // Metadata changes too, to see the server's first answer apart from a cached one.
    { includeMetadataChanges: true },
    (snap) => {
      if (!answered) {
        if (snap.metadata.fromCache) {
          // No answer from the server. Nothing cached, or the browser is offline: fail, as a server read would.
          if (snap.empty || (typeof navigator !== "undefined" && navigator.onLine === false)) {
            answered = true;
            unsubscribe();
            settle.reject(offline());
          }
          return;
        }
        answered = true;
        const items = new Map<string, string>();
        for (const d of snap.docs) {
          const v = d.get("v");
          if (typeof v === "string") items.set(idOfDoc(d.id), v);
        }
        settle.resolve(items);
        return;
      }
      // A document with pending writes is this browser's own change, not news.
      const changes = snap
        .docChanges()
        .filter((c) => !c.doc.metadata.hasPendingWrites)
        .map((c) => {
          const v = c.doc.get("v");
          return { id: idOfDoc(c.doc.id), v: c.type === "removed" || typeof v !== "string" ? null : v };
        });
      if (!changes.length) return;
      if (deliver) deliver(changes);
      else waiting.push(...changes);
    },
    (e) => {
      if (answered) return onError(e);
      answered = true;
      settle.reject(e);
    },
  );
  return {
    first,
    follow(onChanges) {
      deliver = onChanges;
      if (waiting.length) onChanges(waiting.splice(0));
    },
    stop: unsubscribe,
  };
};

// ---------------------------------------------------------------------------
// Backups: users/{uid}/backups/{id}, its JSON split over parts/{0,1,…}
// ---------------------------------------------------------------------------

/** Every collection's items (id → JSON), as saved in a backup. */
export type BackupData = Record<string, Record<string, string>>;

export interface BackupInfo {
  id: string;
  /** When it was saved (ms). */
  at: number;
  reason: string;
  /** How many items of each kind it holds. */
  counts: Record<string, number>;
}

/** How long a backup is kept. The security rules use the same number. */
export const BACKUP_KEEP_DAYS = 14;

/** Characters per part: a document holds at most 1 MiB, and a character takes up to 3 bytes. */
const PART_CHARS = 300_000;

const backups = (uid: string) => collection(firestore(), "users", uid, "backups");

/** Split text into parts, never between the two halves of an emoji. */
const split = (text: string): string[] => {
  const parts: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(i + PART_CHARS, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    parts.push(text.slice(i, end));
    i = end;
  }
  return parts.length ? parts : [""];
};

/** Save a backup, all of it or nothing. It can't be changed afterwards. */
export const saveBackup = async (uid: string, data: BackupData, reason: string): Promise<void> => {
  const parts = split(JSON.stringify(data));
  const counts = Object.fromEntries(Object.entries(data).map(([name, items]) => [name, Object.keys(items).length]));
  const ref = doc(backups(uid));
  const batch = writeBatch(firestore());
  batch.set(ref, { at: serverTimestamp(), reason, parts: parts.length, counts });
  parts.forEach((d, i) => batch.set(doc(ref, "parts", String(i)), { at: serverTimestamp(), d }));
  await batch.commit();
};

/** The saved backups, newest first. */
export const listBackups = async (uid: string, max = 30): Promise<BackupInfo[]> => {
  const snap = await getDocsFromServer(query(backups(uid), orderBy("at", "desc"), limit(max)));
  return snap.docs.map((d) => ({
    id: d.id,
    at: (d.get("at") as Timestamp | null)?.toMillis() ?? 0,
    reason: String(d.get("reason") ?? ""),
    counts: (d.get("counts") as Record<string, number> | undefined) ?? {},
  }));
};

/** One backup's data. */
export const readBackup = async (uid: string, id: string): Promise<BackupData> => {
  const snap = await getDocsFromServer(collection(doc(backups(uid), id), "parts"));
  const parts = snap.docs.sort((a, b) => Number(a.id) - Number(b.id)).map((d) => String(d.get("d") ?? ""));
  return JSON.parse(parts.join("")) as BackupData;
};

/** Delete one backup and its parts (the rules allow it once it's old enough, or right after signing in again). */
const deleteBackup = async (uid: string, id: string) => {
  const ref = doc(backups(uid), id);
  const parts = await getDocsFromServer(collection(ref, "parts"));
  const batch = writeBatch(firestore());
  for (const p of parts.docs) batch.delete(p.ref);
  batch.delete(ref);
  await batch.commit();
};

/** Delete backups past their 14 days (with an hour's margin, so a slow clock isn't refused). */
export const deleteOldBackups = async (uid: string): Promise<void> => {
  const cutoff = Timestamp.fromMillis(Date.now() - BACKUP_KEEP_DAYS * 86_400_000 - 3_600_000);
  const snap = await getDocsFromServer(query(backups(uid), where("at", "<", cutoff)));
  for (const d of snap.docs) await deleteBackup(uid, d.id);
};

/** Delete every backup (deleting the account, right after confirming it's really them). */
export const deleteAllBackups = async (uid: string): Promise<void> => {
  const snap = await getDocsFromServer(backups(uid));
  for (const d of snap.docs) await deleteBackup(uid, d.id);
};

// ---------------------------------------------------------------------------
// Sealed months: users/{uid}/history/{id}, the details' JSON split over parts/{0,1,…}
// ---------------------------------------------------------------------------

const history = (uid: string) => collection(firestore(), "users", uid, "history");

/** Save a sealed month, all of it or nothing. The rules refuse it if it exists already: it never changes. */
export const saveChunk = async (uid: string, chunk: MonthChunk): Promise<void> => {
  const parts = split(JSON.stringify(chunk.details));
  const ref = doc(history(uid), chunk.id);
  const batch = writeBatch(firestore());
  batch.set(ref, { at: serverTimestamp(), month: chunk.month, seq: chunk.seq, s: JSON.stringify(chunk.summary), parts: parts.length, counts: chunk.counts });
  parts.forEach((d, i) => batch.set(doc(ref, "parts", String(i)), { at: serverTimestamp(), d }));
  await batch.commit();
};

/** Every sealed month's head (its summary), oldest first: one small read each. */
export const listChunks = async (uid: string, fromServer = false): Promise<ChunkHead[]> => {
  const snap = await (fromServer ? getDocsFromServer(history(uid)) : getDocs(history(uid)));
  return snap.docs
    .map((d) => ({
      id: d.id,
      month: String(d.get("month")),
      seq: Number(d.get("seq")),
      summary: JSON.parse(String(d.get("s"))),
      counts: d.get("counts") as ChunkHead["counts"],
    }))
    .sort((a, b) => a.month.localeCompare(b.month) || a.seq - b.seq);
};

/** One sealed month's details. They never change, so a copy cached on this device is as good as the server's. */
export const readChunk = async (uid: string, id: string, fromServer = false): Promise<MonthDetails> => {
  const parts = collection(doc(history(uid), id), "parts");
  const snap = await (fromServer ? getDocsFromServer(parts) : getDocs(parts));
  const text = snap.docs.sort((a, b) => Number(a.id) - Number(b.id)).map((d) => String(d.get("d") ?? ""));
  return JSON.parse(text.join("")) as MonthDetails;
};

/** Delete every sealed month (deleting the account, right after confirming it's really them). */
export const deleteAllChunks = async (uid: string): Promise<void> => {
  const snap = await getDocsFromServer(history(uid));
  for (const d of snap.docs) {
    const parts = await getDocsFromServer(collection(d.ref, "parts"));
    const batch = writeBatch(firestore());
    for (const p of parts.docs) batch.delete(p.ref);
    batch.delete(d.ref);
    await batch.commit();
  }
};
