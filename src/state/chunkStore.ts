"use client";

import { useEffect } from "react";
import { create } from "zustand";
import type { ChunkHead, MonthChunk, MonthDetails } from "@/core";
import { listChunks, readChunk, saveChunk } from "@/integrations/firebase/remote";
import { useAccount } from "./account";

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

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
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
  heads: async (): Promise<ChunkHead[]> => ((await run<ChunkHead[]>(["heads"], "readonly", (tx) => tx.objectStore("heads").getAll())) ?? []),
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

/** Forget this device's sealed months (with the rest of its local data). */
export const clearDeviceChunks = async (): Promise<void> => {
  if (typeof indexedDB === "undefined") return;
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(DB);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
  useChunks.setState({ owner: null, heads: null, details: {}, loading: {} });
};

// ---------------------------------------------------------------------------
// Where they are now, and what's loaded
// ---------------------------------------------------------------------------

/** The account's uid when it syncs; "device" otherwise; null while sign-in is still being checked. */
const ownerNow = (): string | null => {
  const a = useAccount.getState();
  if (a.status === "loading") return null;
  return a.status === "signed-in" && a.account?.verified ? a.account.uid : "device";
};

interface ChunkState {
  /** Whose sealed months these are. */
  owner: string | null;
  /** null until listed. */
  heads: ChunkHead[] | null;
  /** Loaded details, by chunk id. */
  details: Record<string, MonthDetails>;
  loading: Record<string, true>;
  error?: string;
}

export const useChunks = create<ChunkState>()(() => ({ owner: null, heads: null, details: {}, loading: {} }));

const reset = (owner: string) => useChunks.setState({ owner, heads: null, details: {}, loading: {}, error: undefined });

let listing: Promise<void> | null = null;

/** List the sealed months once per owner. */
export const loadHeads = (): Promise<void> => {
  const owner = ownerNow();
  if (!owner) return Promise.resolve();
  if (useChunks.getState().owner !== owner) {
    reset(owner);
    listing = null;
  }
  if (useChunks.getState().heads) return Promise.resolve();
  listing ??= (async () => {
    try {
      const heads = owner === "device" ? await device.heads() : await listChunks(owner);
      if (useChunks.getState().owner === owner) useChunks.setState({ heads: heads.sort((a, b) => a.id.localeCompare(b.id)) });
    } catch (e) {
      listing = null;
      if (useChunks.getState().owner === owner) useChunks.setState({ error: (e as Error).message });
    }
  })();
  return listing;
};

/** Read one sealed month's details (once). */
export const loadChunk = async (id: string): Promise<void> => {
  const { owner, details, loading } = useChunks.getState();
  if (!owner || details[id] || loading[id]) return;
  useChunks.setState({ loading: { ...loading, [id]: true } });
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

/** Save a sealed month where this person's data lives. Refused if that chunk exists already. */
export const saveSealedChunk = async (chunk: MonthChunk): Promise<void> => {
  const owner = ownerNow();
  if (!owner) throw new Error("Still checking who's signed in.");
  if (owner === "device") await device.save(chunk);
  else await saveChunk(owner, chunk);
  if (useChunks.getState().owner === owner) {
    const { details, ...head } = chunk;
    useChunks.setState((s) => ({ heads: s.heads ? [...s.heads, head].sort((a, b) => a.id.localeCompare(b.id)) : s.heads, details: { ...s.details, [chunk.id]: details } }));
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
