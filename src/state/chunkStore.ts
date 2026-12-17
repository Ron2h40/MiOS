"use client";

import { appStorage, isDemo } from "./demo";
import { useEffect } from "react";
import { create } from "zustand";
import type { ChunkHead, MonthChunk, MonthDetails } from "@/core";
import { listChunks, readChunk, saveChunk } from "@/integrations/firebase/remote";
import { useAccount } from "./account";
import { setHeadsSource } from "./sealedSource";

/**
 * Sealed months (history in chunks). Signed in and syncing, they live in the
 * account (users/{uid}/history); otherwise on this device, in IndexedDB,
 * which holds far more than the browser's 5 MB local storage. Heads (one
 * small summary per month) are listed once; a month's details are read only
 * when a screen opens it. Chunks are never changed once saved.
 */

// ---------------------------------------------------------------------------
// On this device: IndexedDB
// ---------------------------------------------------------------------------

const DB = "mios-history";

/** The browser's IndexedDB, if MiOS may use it here. The demo keeps no sealed months, so it never opens the real store. */
const idb = (): IDBFactory | undefined => (typeof indexedDB === "undefined" || isDemo() ? undefined : indexedDB);

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const db = idb();
    if (!db) return reject(new Error("Sealed months aren't kept here."));
    const req = db.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("heads", { keyPath: "id" });
      req.result.createObjectStore("details", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const run = async <T>(stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> => {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      const req = work(tx);
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
};

const device = {
  heads: async (): Promise<ChunkHead[]> => (idb() ? ((await run<ChunkHead[]>(["heads"], "readonly", (tx) => tx.objectStore("heads").getAll())) ?? []) : []),
  details: async (id: string): Promise<MonthDetails> => {
    const row = await run<{ id: string; details: MonthDetails }>(["details"], "readonly", (tx) => tx.objectStore("details").get(id));
    if (!row) throw new Error(`This month's history isn't on this device (${id}).`);
    return row.details;
  },
  /** `add` refuses an id that's there already: a sealed month is saved once. */
  save: async (chunk: MonthChunk): Promise<void> => {
    const { details, ...head } = chunk;
    await run(["heads", "details"], "readwrite", (tx) => {
      tx.objectStore("details").add({ id: chunk.id, details });
      tx.objectStore("heads").add(head);
    });
  },
};

/** Sealed months kept on this device (a guest's, until they reach an account). */
export const deviceHeads = async (): Promise<ChunkHead[]> => (idb() ? device.heads() : []);

/** Delete this device's store of sealed months only (they're in the account now, or were let go). */
export const deleteDeviceStore = async (): Promise<void> => {
  const db = idb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const req = db.deleteDatabase(DB);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
};

/** Forget every sealed month this app knows about here (they were erased). */
export const forgetSealed = (owner: string | null) => {
  try {
    appStorage().removeItem(CACHE_KEY);
  } catch {
    // ignore
  }
  useChunks.setState({ owner, heads: owner ? [] : null, listed: !!owner, details: {}, loading: {}, error: undefined });
  if (owner) writeCache(owner, []);
};

/** Forget this device's sealed months (with the rest of its local data). */
export const clearDeviceChunks = async (): Promise<void> => {
  const db = idb();
  if (!db) return;
  try {
    appStorage().removeItem(CACHE_KEY);
  } catch {
    // ignore
  }
  await new Promise<void>((resolve) => {
    const req = db.deleteDatabase(DB);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
  useChunks.setState({ owner: null, heads: null, listed: false, details: {}, loading: {} });
};

// ---------------------------------------------------------------------------
// Where they are now, and what's loaded
// ---------------------------------------------------------------------------

/** The account's uid when it syncs; "device" otherwise; null while sign-in is still being checked. */
export const ownerNow = (): string | null => {
  const a = useAccount.getState();
  if (a.status === "loading") return null;
  return a.status === "signed-in" && a.account?.verified ? a.account.uid : "device";
};

interface ChunkState {
  /** Whose sealed months these are. */
  owner: string | null;
  /** null until known (listed, or this device's copy of the list). */
  heads: ChunkHead[] | null;
  /** Listed from where they're stored in this session (not only this device's copy). */
  listed: boolean;
  /** Loaded details, by chunk id. */
  details: Record<string, MonthDetails>;
  loading: Record<string, true>;
  error?: string;
}

// This device's copy of the list, so the streak and stats are right as soon as the app opens.
const CACHE_KEY = "mios:sealed-heads";
const OWNER_KEY = "mios:sync-owner";

const readCache = (): { owner: string; heads: ChunkHead[] } | null => {
  try {
    return JSON.parse(appStorage().getItem(CACHE_KEY) ?? "null");
  } catch {
    return null;
  }
};

const writeCache = (owner: string, heads: ChunkHead[]) => {
  try {
    appStorage().setItem(CACHE_KEY, JSON.stringify({ owner, heads }));
  } catch {
    // Storage full: the list is read again next time.
  }
};

const initial = (): ChunkState => {
  const empty: ChunkState = { owner: null, heads: null, listed: false, details: {}, loading: {} };
  if (typeof window === "undefined") return empty;
  const cache = readCache();
  let likely: string | null = null;
  try {
    likely = appStorage().getItem(OWNER_KEY) ?? "device";
  } catch {
    // ignore
  }
  return cache && cache.owner === likely ? { ...empty, owner: cache.owner, heads: cache.heads } : empty;
};

export const useChunks = create<ChunkState>()(initial);

setHeadsSource(() => {
  const { owner, heads } = useChunks.getState();
  const now = ownerNow();
  return now === null || owner === now ? heads : null;
});

const reset = (owner: string) => useChunks.setState({ owner, heads: null, listed: false, details: {}, loading: {}, error: undefined });

const sortHeads = (heads: ChunkHead[]) => heads.sort((a, b) => a.month.localeCompare(b.month) || a.seq - b.seq);

let listing: Promise<void> | null = null;

/** List the sealed months once per owner and session (this device's copy shows meanwhile). */
export const loadHeads = (): Promise<void> => {
  const owner = ownerNow();
  if (!owner) return Promise.resolve();
  if (useChunks.getState().owner !== owner) {
    reset(owner);
    listing = null;
  }
  if (useChunks.getState().listed) return Promise.resolve();
  listing ??= (async () => {
    try {
      const heads = sortHeads(owner === "device" ? await device.heads() : await listChunks(owner));
      if (useChunks.getState().owner !== owner) return;
      useChunks.setState({ heads, listed: true, error: undefined });
      writeCache(owner, heads);
    } catch (e) {
      if (useChunks.getState().owner === owner) useChunks.setState({ error: (e as Error).message });
    } finally {
      listing = null;
    }
  })();
  return listing;
};

/** List again (another device may have sealed a month since). */
export const reloadHeads = async (): Promise<void> => {
  await listing;
  useChunks.setState({ listed: false });
  await loadHeads();
};

/** The heads as stored right now (not this device's copy), kept as the list. */
export const listStoredHeads = async (owner: string): Promise<ChunkHead[]> => {
  const heads = sortHeads(owner === "device" ? await device.heads() : await listChunks(owner, true));
  // Whoever's data is here now: this is their list (even if no screen asked for it yet).
  if (useChunks.getState().owner !== owner && ownerNow() === owner) {
    reset(owner);
    listing = null;
  }
  if (useChunks.getState().owner === owner) {
    useChunks.setState({ heads, listed: true });
    writeCache(owner, heads);
  }
  return heads;
};

const reading = new Map<string, Promise<void>>();

/** Read one sealed month's details (once). */
export const loadChunk = (id: string): Promise<void> => {
  const { owner, details } = useChunks.getState();
  if (!owner || details[id]) return Promise.resolve();
  const key = `${owner}/${id}`;
  let p = reading.get(key);
  if (!p) {
    p = readOnce(owner, id).finally(() => reading.delete(key));
    reading.set(key, p);
  }
  return p;
};

/** The details of the sealed months `ids`, reading any not loaded yet (those that can't be read are left out). */
export const sealedDetails = async (ids: readonly string[]): Promise<MonthDetails[]> => {
  await Promise.all(ids.map(loadChunk));
  const { details } = useChunks.getState();
  return ids.flatMap((id) => (details[id] ? [details[id]] : []));
};

const readOnce = async (owner: string, id: string): Promise<void> => {
  useChunks.setState((s) => ({ loading: { ...s.loading, [id]: true } }));
  try {
    const d = owner === "device" ? await device.details(id) : await readChunk(owner, id);
    if (useChunks.getState().owner === owner) useChunks.setState((s) => ({ details: { ...s.details, [id]: d } }));
  } catch (e) {
    if (useChunks.getState().owner === owner) useChunks.setState({ error: (e as Error).message });
  } finally {
    useChunks.setState((s) => {
      const { [id]: _done, ...rest } = s.loading;
      void _done;
      return { loading: rest };
    });
  }
};

/** A month's details as stored right now, not from any copy kept in memory or cached (to check a save). */
export const readStoredChunk = async (owner: string, id: string): Promise<MonthDetails> =>
  owner === "device" ? device.details(id) : readChunk(owner, id, true);

/** Save a sealed month where `owner`'s data lives. Refused if that chunk exists already. */
export const saveSealedChunk = async (chunk: MonthChunk, owner = ownerNow()): Promise<void> => {
  if (!owner) throw new Error("Still checking who's signed in.");
  if (owner === "device") await device.save(chunk);
  else await saveChunk(owner, chunk);
  if (useChunks.getState().owner === owner) {
    const { details, ...head } = chunk;
    useChunks.setState((s) => {
      const heads = s.heads ? sortHeads([...s.heads.filter((h) => h.id !== head.id), head]) : s.heads;
      if (heads) writeCache(owner, heads);
      return { heads, details: { ...s.details, [chunk.id]: details } };
    });
  }
};

/** The sealed months' heads, listed when first asked for (and again for another account). */
export const useSealedHeads = (): ChunkHead[] | null => {
  const status = useAccount((a) => a.status);
  const uid = useAccount((a) => a.account?.uid);
  const heads = useChunks((s) => s.heads);
  useEffect(() => {
    void loadHeads();
  }, [status, uid]);
  return heads;
};

/** Details of the sealed months among `months` ("YYYY-MM"), loading any not read yet. */
export const useMonthDetails = (months: readonly string[]): { details: MonthDetails[]; loading: boolean } => {
  const heads = useSealedHeads();
  const all = useChunks((s) => s.details);
  const loading = useChunks((s) => s.loading);
  const ids = (heads ?? []).filter((h) => months.includes(h.month)).map((h) => h.id);
  const key = ids.join(",");
  useEffect(() => {
    for (const id of key ? key.split(",") : []) void loadChunk(id);
  }, [key]);
  const error = useChunks((s) => s.error);
  return { details: ids.flatMap((id) => (all[id] ? [all[id]] : [])), loading: !error && ids.some((id) => !all[id] || loading[id]) };
};
