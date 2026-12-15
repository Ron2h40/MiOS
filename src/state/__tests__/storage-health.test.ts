import { afterEach, describe, expect, it } from "vitest";
import { isQuotaError, safeStorage, useStorageHealth } from "../storageHealth";

/** A browser storage that can be made full. */
const fakeStorage = () => {
  const data = new Map<string, string>();
  const state = { full: false };
  const store = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (state.full) throw Object.assign(new Error("The quota has been exceeded."), { name: "QuotaExceededError" });
      data.set(k, v);
    },
    removeItem: (k: string) => void data.delete(k),
  } as unknown as Storage;
  return { store, data, state };
};

afterEach(() => useStorageHealth.setState({ full: false }));

describe("saving when the browser's storage is full", () => {
  it("skips the save instead of throwing, says so, and clears once a save works again", () => {
    const { store, data, state } = fakeStorage();
    const storage = safeStorage(store);
    storage.setItem("mios", "1");
    state.full = true;
    expect(() => storage.setItem("mios", "2")).not.toThrow();
    expect(useStorageHealth.getState().full).toBe(true);
    expect(data.get("mios")).toBe("1");
    state.full = false;
    storage.setItem("mios", "3");
    expect(useStorageHealth.getState().full).toBe(false);
    expect(data.get("mios")).toBe("3");
  });

  it("other errors still throw", () => {
    const broken = { setItem: () => { throw new Error("SecurityError"); } } as unknown as Storage;
    expect(() => safeStorage(broken).setItem("mios", "1")).toThrow("SecurityError");
  });

  it("knows the full-storage errors by name", () => {
    expect(isQuotaError({ name: "QuotaExceededError" })).toBe(true);
    expect(isQuotaError({ name: "NS_ERROR_DOM_QUOTA_REACHED" })).toBe(true);
    expect(isQuotaError(new Error("x"))).toBe(false);
    expect(isQuotaError(null)).toBe(false);
  });
});
