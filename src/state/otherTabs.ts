/**
 * Several MiOS tabs share one saved copy in the browser. When another tab
 * saves, load what it saved, so every tab shows the same tasks and no tab
 * writes its older copy over newer changes. The browser only signals other
 * tabs, and only when the saved text actually changed, so this can't loop.
 */
export const followOtherTabs = (key: string, reload: () => unknown): void => {
  if (typeof window === "undefined") return;
  window.addEventListener("storage", (e) => {
    if (e.key === key && e.storageArea === window.localStorage) void reload();
  });
};
