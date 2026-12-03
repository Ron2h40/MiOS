"use client";

import { useEffect } from "react";

/** The keyboard is open when it covers at least this much of the screen. */
const OPEN_PX = 120;

/**
 * Follows the on-screen keyboard on phones, so MiOS fits above it like an app
 * instead of the browser sliding the whole page up. Sets on <html>:
 * - `--vvh`: the height you can see (above the keyboard);
 * - `--keyboard`: how much of the page's bottom the keyboard covers;
 * - `data-keyboard`: present while the keyboard is open.
 * The phone layout uses them to shrink to the visible height, hide the tabs
 * and keep floating panels above the keyboard. Renders nothing.
 */
export function KeyboardInset() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    let frame = 0;

    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // Pinch-zoomed: the visible area is small for another reason; leave the page alone.
        const zoomed = vv.scale > 1.01;
        const open = !zoomed && window.innerHeight - vv.height > OPEN_PX;
        root.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
        root.style.setProperty("--keyboard", `${open ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0}px`);
        if (open !== root.hasAttribute("data-keyboard")) root.toggleAttribute("data-keyboard", open);
        // The browser slid the page up to show the field. The layout now fits above the keyboard, so slide it back.
        if (open && vv.offsetTop > 0) window.scrollTo(0, 0);
      });
    };

    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      root.removeAttribute("data-keyboard");
      root.style.removeProperty("--vvh");
      root.style.removeProperty("--keyboard");
    };
  }, []);

  return null;
}
