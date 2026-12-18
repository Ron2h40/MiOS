"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { usePhoneUi } from "@/features/phone/phoneUi";
import { demoLang, isDemo, leaveDemo } from "@/state/demo";
import { inLang, type DemoView, type Spot } from "./steps";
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

/** On screen: pages kept in the background (hidden) don't count. */
const shown = (el: Element) => el.getClientRects().length > 0;

const find = (spot: Spot): Element | null => {
  if ("css" in spot) {
    const el = [...document.querySelectorAll(spot.css)].find(shown);
    return spot.parent ? (el?.parentElement ?? null) : (el ?? null);
  }
  // The smallest element showing the text, then its closest wrapper.
  const text = inLang(spot.text, demoLang());
  const all = [...document.querySelectorAll("h2, h3, strong, span, button, a, p")].filter(
    (el) => !!el.textContent?.includes(text) && shown(el),
  );
  const el = all.sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0))[0];
  return el ? (spot.closest ? (el.closest(spot.closest) ?? el) : el) : null;
};

const clearSpot = () => document.querySelectorAll(`[${SPOT}]`).forEach((el) => el.removeAttribute(SPOT));

// One step at a time for the whole frame: a page that mounts after a move finishes the step.
let wanted: DemoView | null = null;
let tries: number | undefined;

const point = (view: DemoView) => {
  window.clearInterval(tries);
  clearSpot();
  const ui = usePhoneUi.getState();
  if (view.tab) usePhoneUi.setState({ window: null });
  if (view.filter) ui.showOnSchedule(view.filter);
  else if (view.tab) ui.setTab(view.tab);
  if (!view.spot) return;
  let n = 0;
  tries = window.setInterval(() => {
    const el = find(view.spot!);
    if (el || ++n >= SPOT_TRIES) window.clearInterval(tries);
    if (!el) return;
    el.setAttribute(SPOT, "");
    el.scrollIntoView({ block: "center" });
  }, SPOT_EVERY_MS);
};

/**
 * Mounted in every MiOS page; does nothing outside the demo. Inside the demo's
 * frame it moves the screen to each step and points at what to tap. Opened in
 * a tab of its own, it shows that this is the demo, with a way out.
 */
export function DemoBridge() {
  const router = useRouter();
  const pathname = usePathname();
  const [demo, setDemo] = useState<"no" | "framed" | "tab">("no");

  useEffect(() => {
    if (!isDemo()) return;
    const framed = window.parent !== window;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- known only in the browser
    setDemo(framed ? "framed" : "tab");
    if (!framed) return;
    const mine = {
      show(view: DemoView) {
        wanted = view;
        if (window.location.pathname !== view.path) router.push(view.path);
        else point(view);
      },
    };
    window.__miosDemo = mine;
    return () => {
      // A page going to the background mustn't take the bridge from the one now showing.
      if (window.__miosDemo === mine) delete window.__miosDemo;
    };
  }, [router]);

  // After moving to the step's page (or this page showing again), finish the step there.
  useEffect(() => {
    if (wanted && wanted.path === pathname && window.location.pathname === pathname) point(wanted);
  }, [pathname]);

  if (demo !== "tab") return null;
  const zh = demoLang() === "zh";
  return (
    <div className={s.banner} role="status" lang={zh ? "zh-CN" : "en"}>
      <span>{zh ? "MiOS 演示引擎 · 虚构数据" : "MiOS demo engine · made-up data"}</span>
      <a href="/demo">{zh ? "返回演示" : "Back to the demo"}</a>
      <button
        type="button"
        onClick={() => {
          leaveDemo();
          // A full load, so this tab starts again as the person's own MiOS.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.href = "/m/general";
        }}
      >
        {zh ? "退出" : "Leave"}
      </button>
    </div>
  );
}
