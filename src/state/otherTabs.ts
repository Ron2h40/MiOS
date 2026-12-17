import { isDemo } from "./demo";

/**
 * Several MiOS tabs share one saved copy in the browser. When another tab
 * saves, load what it saved, so every tab shows the same tasks and no tab
 * writes its older copy over newer changes. The browser only signals other
 * tabs, and only when the saved text actually changed, so this can't loop.
 * The demo keeps its data in its own tab, so it follows no one.
 */
export const followOtherTabs = (key: string, reload: () => unknown): void => {
  if (typeof window === "undefined" || isDemo()) return;
  window.addEventListener("storage", (e) => {
    if (e.key === key && e.storageArea === window.localStorage) void reload();
  });
};
