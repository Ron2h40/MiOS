"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { clearDemoData, isDemo, leaveDemo } from "@/state/demo";
import { DEMO_STEPS } from "./steps";
import s from "./demo.module.css";

type Device = "phone" | "computer";

const SIZE: Record<Device, { w: number; h: number }> = {
  phone: { w: 390, h: 844 },
  computer: { w: 1280, h: 800 },
};
const STEP_KEY = "mios-demo:step";
const START = "/m/general?demo=1";
const BRIDGE_WAIT_MS = 15_000;

const savedStep = (): number => {
  try {
    const n = Number(window.sessionStorage.getItem(STEP_KEY));
    return Number.isInteger(n) && n >= 0 && n < DEMO_STEPS.length ? n : 0;
  } catch {
    return 0;
  }
};

/** The device a step shows: its own, or the latest one set before it. */
const deviceAt = (i: number): Device => {
  for (let k = i; k >= 0; k--) {
    const d = DEMO_STEPS[k].device;
    if (d) return d;
  }
  return "phone";
};

/**
 * The demo, for presenting MiOS: the real app with made-up data in a phone
 * (or computer) frame, and a step card beside it. Everything in the frame
 * stays clickable; Next and Back move it to each step.
 */
export function DemoPresenter() {
  const [ready, setReady] = useState(false);
  const [step, setStep] = useState(0);
  const [device, setDevice] = useState<Device>("phone");
  const [load, setLoad] = useState(0);
  /** Off while resetting, so the old frame can't save over the fresh data. */
  const [frameOn, setFrameOn] = useState(true);
  const [scale, setScale] = useState(1);
  const frame = useRef<HTMLIFrameElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    // Opening /demo puts this tab in the demo; the frame shares it.
    isDemo();
    const i = savedStep();
    /* eslint-disable react-hooks/set-state-in-effect -- known only in the browser */
    setStep(i);
    setDevice(deviceAt(i));
    setReady(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  const go = useCallback((i: number) => {
    const next = Math.max(0, Math.min(DEMO_STEPS.length - 1, i));
    setStep(next);
    const d = DEMO_STEPS[next].device;
    if (d) setDevice(d);
    try {
      window.sessionStorage.setItem(STEP_KEY, String(next));
    } catch {
      // ignore
    }
  }, []);

  // Move the frame to the step once MiOS has loaded in it.
  useEffect(() => {
    if (!ready) return;
    const until = Date.now() + BRIDGE_WAIT_MS;
    const timer = window.setInterval(() => {
      const bridge = frame.current?.contentWindow?.__miosDemo;
      if (bridge) bridge.show(DEMO_STEPS[step]);
      if (bridge || Date.now() > until) window.clearInterval(timer);
    }, 200);
    return () => window.clearInterval(timer);
  }, [ready, step, device, load, frameOn]);

  // Fit the device in the space there is.
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const fit = () => {
      const { w, h } = SIZE[device];
      const r = el.getBoundingClientRect();
      setScale(Math.min(1, (r.width - 32) / w, (r.height - 32) / h));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [device, ready]);

  // Arrow keys move through the steps (while the frame isn't focused).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "ArrowRight") go(step + 1);
      if (e.key === "ArrowLeft") go(step - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, step]);

  const reset = () => {
    panel.current?.scrollTo({ top: 0 });
    setFrameOn(false);
    go(0);
    setDevice(deviceAt(0));
  };

  // Once the old frame is gone: drop the demo's data, and load it fresh.
  useEffect(() => {
    if (frameOn) return;
    clearDemoData();
    /* eslint-disable react-hooks/set-state-in-effect -- after the frame has unmounted */
    setLoad((n) => n + 1);
    setFrameOn(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [frameOn]);

  const leave = () => {
    leaveDemo();
    // A full load, so this tab starts again as the person's own MiOS.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/m/general";
  };

  if (!ready) return <div className={s.page} />;

  const current = DEMO_STEPS[step];
  const { w, h } = SIZE[device];

  return (
    <div className={s.page}>
      <div className={s.stage} ref={stage}>
        <div className={s.device} data-device={device} style={{ width: w * scale, height: h * scale }}>
          {frameOn && (
          <iframe
            key={load}
            ref={frame}
            src={START}
            title="MiOS demo"
            className={s.frame}
            style={{ width: w, height: h, transform: `scale(${scale})` }}
          />
          )}
        </div>
      </div>

      <aside className={s.panel} aria-label="Demo steps" ref={panel}>
        <header className={s.panelHead}>
          <strong>MiOS demo</strong>
          <div className={s.switch} role="group" aria-label="Layout">
            {(["phone", "computer"] as const).map((d) => (
              <button key={d} type="button" aria-pressed={device === d} onClick={() => setDevice(d)}>
                {d === "phone" ? "Phone" : "Computer"}
              </button>
            ))}
          </div>
        </header>

        <section className={s.card}>
          <p className={s.count}>
            Step {step + 1} of {DEMO_STEPS.length}
          </p>
          <h1 className={s.title}>{current.title}</h1>
          <p className={s.say}>{current.say}</p>
          <div className={s.nav}>
            <button type="button" className={s.back} onClick={() => go(step - 1)} disabled={step === 0}>
              ← Back
            </button>
            <button type="button" className={s.next} onClick={() => go(step + 1)} disabled={step === DEMO_STEPS.length - 1}>
              Next →
            </button>
          </div>
        </section>

        <ol className={s.list}>
          {DEMO_STEPS.map((st, i) => (
            <li key={st.title}>
              <button type="button" aria-current={i === step ? "step" : undefined} onClick={() => go(i)}>
                <span>{i + 1}</span> {st.title}
              </button>
            </li>
          ))}
        </ol>

        <footer className={s.foot}>
          <button type="button" className={s.reset} onClick={reset}>
            ↺ Reset demo
          </button>
          <button type="button" className={s.leave} onClick={leave}>
            Leave the demo
          </button>
          <p className={s.note}>Made-up data, kept in this tab only. Nothing is saved to an account. AI gives demo answers.</p>
        </footer>
      </aside>
    </div>
  );
}
