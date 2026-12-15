import { create } from "zustand";
import type { StateStorage } from "zustand/middleware";

/**
 * Saving MiOS's data in this browser. When the browser's storage for the site
 * is full, saving throws; inside the store that would stop an action halfway
 * (a log half-done). Instead the save is skipped, the app keeps working, and
 * `full` says so until a save works again.
 */
export const useStorageHealth = create<{ full: boolean }>(() => ({ full: false }));

/** The error browsers throw when a site's storage is full (named differently in older Firefox). */
export const isQuotaError = (e: unknown): boolean => {
  const name = (e as { name?: string } | null)?.name;
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED";
};

/** Storage that never throws when full. `local` is read right away, so on the server this throws, which tells persist to skip storage there. */
export const safeStorage = (local: Storage): StateStorage => ({
  getItem: (name) => local.getItem(name),
  setItem: (name, value) => {
    try {
      local.setItem(name, value);
      if (useStorageHealth.getState().full) useStorageHealth.setState({ full: false });
    } catch (e) {
      if (!isQuotaError(e)) throw e;
      if (!useStorageHealth.getState().full) useStorageHealth.setState({ full: true });
    }
  },
  removeItem: (name) => local.removeItem(name),
});
