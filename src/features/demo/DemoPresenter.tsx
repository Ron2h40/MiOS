"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { PHONE_QUERY } from "@/features/phone/usePhone";
import { clearDemoData, isDemo, leaveDemo } from "@/state/demo";
import { DEMO_STEPS, type DemoDevice } from "./steps";
import s from "./demo.module.css";

/** The phone's screen, in CSS pixels; it grows or shrinks to fit, keeping its shape. */
const PHONE = { w: 390, h: 844 };
/** Narrower than this, the computer layout is drawn at this width and scaled down, so it stays the computer layout. */
const COMPUTER_MIN_W = 1024;
/** Space around the screen. */
const GAP = 16;
const stepKey = (d: DemoDevice) => `mios-demo:step:${d}`;
const START = "/m/general?demo=1";
const BRIDGE_WAIT_MS = 15_000;

const savedStep = (d: DemoDevice): number => {
  try {
    const n = Number(window.sessionStorage.getItem(stepKey(d)));
    return Number.isInteger(n) && n >= 0 && n < DEMO_STEPS[d].length ? n : 0;
  } catch {
    return 0;
  }
};

const leave = () => {
  leaveDemo();
  // A full load, so this tab starts again as the person's own MiOS.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.href = "/m/general";
};

/**
 * The demo, for presenting MiOS: the real app with made-up data, and a step
 * card that moves it through a fixed order. On a computer: the computer
 * layout (or the phone layout in a frame) beside the card. On a phone: MiOS
 * full screen, with a small step bar at the bottom. Everything stays clickable.
 */
export function DemoPresenter() {
  const [where, setWhere] = useState<"loading" | "phone" | "computer">("loading");

  useEffect(() => {
    // Opening /demo puts this tab in the demo; the frame shares it.
    isDemo();
    const mq = window.matchMedia(PHONE_QUERY);
    const set = () => setWhere(mq.matches ? "phone" : "computer");
    set();
    mq.addEventListener("change", set);
    return () => mq.removeEventListener("change", set);
  }, []);

  if (where === "loading") return <div className={s.page} />;
  return where === "phone" ? <PhoneDemo /> : <ComputerDemo />;
}

/** The step, the frame and Reset, shared by both versions. */
function useDemo(device: DemoDevice) {
  const steps = DEMO_STEPS[device];
  const [step, setStep] = useState(() => savedStep(device));
  const [load, setLoad] = useState(0);
  /** Off while resetting, so the old frame can't save over the fresh data. */
  const [frameOn, setFrameOn] = useState(true);
  const frame = useRef<HTMLIFrameElement>(null);

  // Each layout keeps its own place.
  useEffect(() => {
    setStep(savedStep(device));
  }, [device]);

  const at = Math.min(step, steps.length - 1);
  const current = steps[at];

  const go = useCallback(
    (i: number) => {
      const next = Math.max(0, Math.min(steps.length - 1, i));
      setStep(next);
      try {
        window.sessionStorage.setItem(stepKey(device), String(next));
      } catch {
        // ignore
      }
    },
    [device, steps.length],
  );

  // Move the frame to the step once MiOS has loaded in it.
  useEffect(() => {
    if (!frameOn) return;
    const until = Date.now() + BRIDGE_WAIT_MS;
    const timer = window.setInterval(() => {
      const bridge = frame.current?.contentWindow?.__miosDemo;
      if (bridge) bridge.show(current);
      if (bridge || Date.now() > until) window.clearInterval(timer);
    }, 200);
    return () => window.clearInterval(timer);
  }, [current, load, frameOn]);

  // Arrow keys move through the steps (while the frame isn't focused).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "ArrowRight") go(at + 1);
      if (e.key === "ArrowLeft") go(at - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, at]);

  const reset = () => {
    setFrameOn(false);
  };

  // Once the old frame is gone: drop the demo's data (and both layouts' places), and load it fresh at step 1.
  useEffect(() => {
    if (frameOn) return;
    clearDemoData();
    setStep(0);
    setLoad((n) => n + 1);
    setFrameOn(true);
  }, [frameOn]);

  const iframe = (style?: CSSProperties) =>
    frameOn && <iframe key={load} ref={frame} src={START} title="MiOS demo engine" className={s.frame} style={style} />;

  return { steps, step: at, current, go, reset, iframe };
}

function ComputerDemo() {
  const [device, setDevice] = useState<DemoDevice>("computer");
  const { steps, step, current, go, reset, iframe } = useDemo(device);
  const stage = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const { w, h, scale } = useFit(stage, device);

  return (
    <div className={s.page}>
      <div className={s.stage} ref={stage}>
        <div className={s.device} data-device={device} style={{ width: w * scale, height: h * scale }}>
          {iframe({ width: w, height: h, transform: `scale(${scale})` })}
        </div>
      </div>

      <aside className={s.panel} aria-label="Demo steps" ref={panel}>
        <header className={s.panelHead}>
          <strong>MiOS demo engine</strong>
          <div className={s.switch} role="group" aria-label="Layout">
            {(["computer", "phone"] as const).map((d) => (
              <button key={d} type="button" aria-pressed={device === d} onClick={() => setDevice(d)}>
                {d === "phone" ? "Phone" : "Computer"}
              </button>
            ))}
          </div>
        </header>

        <section className={s.card}>
          <p className={s.count}>
            Step {step + 1} of {steps.length}
          </p>
          <h1 className={s.title}>{current.title}</h1>
          <p className={s.say}>{current.say}</p>
          <div className={s.nav}>
            <button type="button" className={s.back} onClick={() => go(step - 1)} disabled={step === 0}>
              ← Back
            </button>
            <button type="button" className={s.next} onClick={() => go(step + 1)} disabled={step === steps.length - 1}>
              Next →
            </button>
          </div>
        </section>

        <StepList steps={steps} step={step} go={go} />

        <footer className={s.foot}>
          <button
            type="button"
            className={s.reset}
            onClick={() => {
              panel.current?.scrollTo({ top: 0 });
              reset();
            }}
          >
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

function PhoneDemo() {
  const { steps, step, current, go, reset, iframe } = useDemo("phone");
  const [open, setOpen] = useState(false);

  return (
    <div className={s.phonePage}>
      <div className={s.phoneFrame}>{iframe()}</div>

      {open && (
        <div className={s.sheet} role="dialog" aria-label="Demo steps">
          <div className={s.sheetHead}>
            <p className={s.count}>
              Step {step + 1} of {steps.length}
            </p>
            <button type="button" className={s.sheetClose} onClick={() => setOpen(false)} aria-label="Close">
              ✕
            </button>
          </div>
          <h1 className={s.title}>{current.title}</h1>
          <p className={s.say}>{current.say}</p>
          <StepList
            steps={steps}
            step={step}
            go={(i) => {
              go(i);
              setOpen(false);
            }}
          />
          <footer className={s.foot}>
            <button
              type="button"
              className={s.reset}
              onClick={() => {
                reset();
                setOpen(false);
              }}
            >
              ↺ Reset demo
            </button>
            <button type="button" className={s.leave} onClick={leave}>
              Leave the demo
            </button>
            <p className={s.note}>Made-up data, kept in this tab only. AI gives demo answers.</p>
          </footer>
        </div>
      )}

      <nav className={s.bar} aria-label="Demo">
        <button type="button" className={s.barStep} onClick={() => go(step - 1)} disabled={step === 0} aria-label="Back">
          ‹
        </button>
        <button type="button" className={s.barTitle} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <span>
            MiOS demo engine · {step + 1} of {steps.length}
          </span>
          <strong>{current.title}</strong>
        </button>
        <button
          type="button"
          className={`${s.barStep} ${s.barNext}`}
          onClick={() => go(step + 1)}
          disabled={step === steps.length - 1}
          aria-label="Next"
        >
          ›
        </button>
      </nav>
    </div>
  );
}

function StepList({ steps, step, go }: { steps: { title: string }[]; step: number; go: (i: number) => void }) {
  return (
    <ol className={s.list}>
      {steps.map((st, i) => (
        <li key={st.title}>
          <button type="button" aria-current={i === step ? "step" : undefined} onClick={() => go(i)}>
            <span>{i + 1}</span> {st.title}
          </button>
        </li>
      ))}
    </ol>
  );
}

/**
 * The screen's size and scale for the space there is. The computer layout
 * fills it (drawn wider and scaled down only when the space is narrow); the
 * phone keeps its shape and grows or shrinks to fit.
 */
function useFit(stage: RefObject<HTMLDivElement | null>, device: DemoDevice): { w: number; h: number; scale: number } {
  const [fit, setFit] = useState({ w: PHONE.w, h: PHONE.h, scale: 1 });
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const W = Math.max(1, r.width - 2 * GAP);
      const H = Math.max(1, r.height - 2 * GAP);
      if (device === "phone") {
        setFit({ ...PHONE, scale: Math.min(W / PHONE.w, H / PHONE.h) });
      } else {
        const w = Math.max(W, COMPUTER_MIN_W);
        const scale = W / w;
        setFit({ w, h: H / scale, scale });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stage, device]);
  return fit;
}
