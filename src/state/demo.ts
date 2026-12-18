/**
 * Demo mode: the real MiOS with made-up data, for showing it to people.
 *
 * A browser tab is in the demo once it opens /demo (or an address with
 * ?demo=1, which the demo's frame uses). From then on, everything MiOS keeps
 * in the browser goes to this tab's session storage under the demo's own
 * names, so the person's own MiOS data in the same browser is never read or
 * changed. The demo never signs in, syncs, or reaches Google Calendar,
 * Firestore or sealed history; its AI gives the built-in demo answers.
 */

const FLAG = "mios:demo";
const PREFIX = "mios-demo:";
/** Kept apart from the demo's data, so Reset doesn't change the language. */
const LANG = "mios:demo:lang";

/** The demo's language: English, or Simplified Chinese. */
export type DemoLang = "en" | "zh";

let cached: boolean | undefined;

const openedAsDemo = (): boolean => {
  const { pathname, search } = window.location;
  return pathname === "/demo" || pathname.startsWith("/demo/") || new URLSearchParams(search).get("demo") === "1";
};

/** This tab is showing the demo. Decided once per page load. */
export const isDemo = (): boolean => {
  if (cached !== undefined) return cached;
  if (typeof window === "undefined") return false;
  try {
    const demo = openedAsDemo() || window.sessionStorage.getItem(FLAG) === "1";
    if (demo) window.sessionStorage.setItem(FLAG, "1");
    return (cached = demo);
  } catch {
    // No session storage (blocked): a demo can't be kept apart, so this is never one.
    return (cached = false);
  }
};

/** Tests only. */
export const setDemoForTests = (demo: boolean | undefined) => {
  cached = demo;
};

type Seeds = Record<string, () => string>;

/**
 * The demo's storage: this tab's session storage, every key under the demo's
 * prefix. A key with a seed starts as the seed's value the first time it's read.
 */
const demoStorage = (seeds: Seeds = {}): Storage => {
  const session = window.sessionStorage;
  const keys = () => Object.keys(session).filter((k) => k.startsWith(PREFIX));
  return {
    get length() {
      return keys().length;
    },
    key: (i: number) => keys()[i]?.slice(PREFIX.length) ?? null,
    getItem(key: string) {
      const saved = session.getItem(PREFIX + key);
      if (saved !== null || !seeds[key]) return saved;
      const seeded = seeds[key]();
      session.setItem(PREFIX + key, seeded);
      return seeded;
    },
    setItem: (key: string, value: string) => session.setItem(PREFIX + key, String(value)),
    removeItem: (key: string) => session.removeItem(PREFIX + key),
    clear: () => keys().forEach((k) => session.removeItem(k)),
  };
};

/**
 * Where MiOS keeps its data in this browser: local storage, or in the demo,
 * the demo's own storage in this tab (starting from `seeds`). Like `localStorage`
 * itself, this throws on the server.
 */
export const appStorage = (seeds?: Seeds): Storage => {
  if (isDemo()) return demoStorage(seeds);
  const local = (globalThis as { localStorage?: Storage }).localStorage;
  if (!local) throw new Error("No local storage here.");
  return local;
};

/** Where a key is saved in this browser, as the browser names it in a storage event. */
export const savedAs = (key: string): { area: Storage; key: string } =>
  isDemo() ? { area: window.sessionStorage, key: PREFIX + key } : { area: window.localStorage, key };

/** The demo's language in this tab (the demo page and its frames share it). */
export const demoLang = (): DemoLang => {
  try {
    return window.sessionStorage.getItem(LANG) === "zh" ? "zh" : "en";
  } catch {
    return "en";
  }
};

export const setDemoLang = (lang: DemoLang) => {
  try {
    window.sessionStorage.setItem(LANG, lang);
  } catch {
    // ignore
  }
};

/** Throw away the demo's data in this tab; the next load starts from the made-up data again. */
export const clearDemoData = () => {
  try {
    demoStorage().clear();
  } catch {
    // ignore
  }
};

/** Leave the demo in this tab: its data goes, and the next page load is the person's own MiOS. */
export const leaveDemo = () => {
  clearDemoData();
  try {
    window.sessionStorage.removeItem(FLAG);
    window.sessionStorage.removeItem(LANG);
  } catch {
    // ignore
  }
};
