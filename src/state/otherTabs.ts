import { savedAs } from "./demo";

/**
 * Several MiOS tabs share one saved copy in the browser. When another tab
 * saves, load what it saved, so every tab shows the same tasks and no tab
 * writes its older copy over newer changes. The browser only signals other
 * tabs, and only when the saved text actually changed, so this can't loop.
 * In the demo, the screens on the demo page share the tab's made-up data the
 * same way, so a change on one shows on the others.
 */
export const followOtherTabs = (key: string, reload: () => unknown): void => {
  if (typeof window === "undefined") return;
  let saved: { area: Storage; key: string };
  try {
    saved = savedAs(key);
  } catch {
    return;
  }
  window.addEventListener("storage", (e) => {
    if (e.key === saved.key && e.storageArea === saved.area) void reload();
  });
};
