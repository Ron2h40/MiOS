"use client";

import { useEffect } from "react";

/** The keyboard is open when it covers at least this much of the screen. */
export const OPEN_PX = 120;

/**
 * Whether the on-screen keyboard is open: the visible area is well short of
 * the tallest it's been at this width. Measured against that, not against
 * the window, because some browsers shrink the window with the keyboard
 * (newer iPhone Safari) and some don't. Pinch-zoomed, the visible area is
 * small for another reason, so it doesn't count.
 */
export const keyboardOpen = (visible: number, tallest: number, scale: number): boolean =>
  scale <= 1.01 && tallest - visible > OPEN_PX;

/**
 * Follows the on-screen keyboard on phones, so MiOS fits above it like an app
 * instead of the browser sliding the whole page up. Sets on <html>:
 * - `--vvh`: the height you can see (above the keyboard);
 * - `--vv-top`: how far the visible area starts below the page's top (the browser's pan);
 * - `data-keyboard`: present while the keyboard is open.
 * The phone layout pins itself to the visible area with them (wherever the
 * browser slides the page, it follows), hides the tabs and keeps floating
 * panels and dialogs above the keyboard. Renders nothing.
 */
export function KeyboardInset() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    let frame = 0;
    // The tallest the visible area has been at this width (turning the phone starts again).
    let width = 0;
    let tallest = 0;

    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (window.innerWidth !== width) {
          width = window.innerWidth;
          tallest = 0;
        }
        const open = keyboardOpen(vv.height, tallest, vv.scale);
        if (!open && vv.scale <= 1.01) tallest = Math.max(tallest, vv.height, window.innerHeight);
        root.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
        root.style.setProperty("--vv-top", `${Math.round(vv.offsetTop)}px`);
        if (open === root.hasAttribute("data-keyboard")) return;
        root.toggleAttribute("data-keyboard", open);
        // Closed: undo any slide the browser left behind.
        if (!open && window.scrollY > 0) window.scrollTo(0, 0);
      });
    };

    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    window.addEventListener("orientationchange", update);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("orientationchange", update);
      root.removeAttribute("data-keyboard");
      root.style.removeProperty("--vvh");
      root.style.removeProperty("--vv-top");
    };
  }, []);

  return null;
}
