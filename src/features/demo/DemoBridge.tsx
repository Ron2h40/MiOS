"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { usePhoneUi } from "@/features/phone/phoneUi";
import { isDemo, leaveDemo } from "@/state/demo";
import type { DemoView, Spot } from "./steps";
import s from "./demo.module.css";

declare global {
  interface Window {
    /** In the demo's frame: lets the demo page move the screen to a step. */
    __miosDemo?: { show(view: DemoView): void };
  }
}

const SPOT = "data-demo-spot";
const SPOT_TRIES = 60;
const SPOT_EVERY_MS = 150;

const find = (spot: Spot): Element | null => {
  if ("css" in spot) {
    const el = document.querySelector(spot.css);
    return spot.parent ? (el?.parentElement ?? null) : el;
  }
  // The smallest element showing the text, then its closest wrapper.
  const all = [...document.querySelectorAll("h2, h3, strong, span, button, a, p")].filter(
    (el) => !!el.textContent?.includes(spot.text) && (el as HTMLElement).offsetParent !== null,
  );
  const el = all.sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0))[0];
  return el ? (spot.closest ? (el.closest(spot.closest) ?? el) : el) : null;
};

const clearSpot = () => document.querySelectorAll(`[${SPOT}]`).forEach((el) => el.removeAttribute(SPOT));

/**
 * Mounted in every MiOS page; does nothing outside the demo. Inside the demo's
 * frame it moves the screen to each step and points at what to tap. Opened in
 * a tab of its own, it shows that this is the demo, with a way out.
 */
export function DemoBridge() {
  const router = useRouter();
  const pathname = usePathname();
  const [demo, setDemo] = useState<"no" | "framed" | "tab">("no");
  const wanted = useRef<DemoView | null>(null);
  const tries = useRef<number | undefined>(undefined);

  const point = (view: DemoView) => {
    window.clearInterval(tries.current);
    clearSpot();
    const ui = usePhoneUi.getState();
    if (view.tab) usePhoneUi.setState({ window: null });
    if (view.filter) ui.showOnSchedule(view.filter);
    else if (view.tab) ui.setTab(view.tab);
    if (!view.spot) return;
    let n = 0;
    tries.current = window.setInterval(() => {
      const el = find(view.spot!);
      if (el || ++n >= SPOT_TRIES) window.clearInterval(tries.current);
      if (!el) return;
      el.setAttribute(SPOT, "");
      el.scrollIntoView({ block: "center" });
    }, SPOT_EVERY_MS);
  };

  useEffect(() => {
    if (!isDemo()) return;
    const framed = window.parent !== window;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- known only in the browser
    setDemo(framed ? "framed" : "tab");
    if (!framed) return;
    window.__miosDemo = {
      show(view) {
        wanted.current = view;
        if (window.location.pathname !== view.path) router.push(view.path);
        else point(view);
      },
    };
    return () => {
      delete window.__miosDemo;
      window.clearInterval(tries.current);
    };
  }, [router]);

  // After moving to the step's page, finish the step there.
  useEffect(() => {
    const view = wanted.current;
    if (view && view.path === pathname) point(view);
  }, [pathname]);

  if (demo !== "tab") return null;
  return (
    <div className={s.banner} role="status">
      <span>Demo · made-up data</span>
      <a href="/demo">Back to the demo</a>
      <button
        type="button"
        onClick={() => {
          leaveDemo();
          // A full load, so this tab starts again as the person's own MiOS.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.href = "/m/general";
        }}
      >
        Leave
      </button>
    </div>
  );
}
