"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { PHONE_QUERY } from "@/features/phone/usePhone";
import { clearDemoData, isDemo, leaveDemo } from "@/state/demo";
import { DEMO_PLANS, DEMO_STEPS, SYNC_STEPS, type DemoDevice, type DemoPlan, type DemoView } from "./steps";
import s from "./demo.module.css";

/** The phone's screen, in CSS pixels; it grows or shrinks to fit, keeping its shape. */
const PHONE = { w: 390, h: 844 };
/** Narrower than this, the computer layout is drawn at this width and scaled down, so it stays the computer layout. */
const COMPUTER_MIN_W = 1024;
/** Space around the screens. */
const GAP = 16;
/** Room at the top for the plan menu. */
const TOP = 60;
/** Space between the two screens in Live sync. */
const BETWEEN = 24;
/** In Live sync, the phone takes at most this share of the width. */
const PHONE_SHARE = 0.36;

const START = "/m/general?demo=1";
const BRIDGE_WAIT_MS = 15_000;
const PLAN_KEY = "mios-demo:plan";
const stepKey = (name: string) => `mios-demo:step:${name}`;

const isPlan = (p: string | null): p is DemoPlan => DEMO_PLANS.some((x) => x.id === p);

const savedPlan = (): DemoPlan => {
  try {
    const asked = new URLSearchParams(window.location.search).get("plan");
    if (isPlan(asked)) return asked;
    const saved = window.sessionStorage.getItem(PLAN_KEY);
    return isPlan(saved) ? saved : "tour";
  } catch {
    return "tour";
  }
};

const savedStep = (name: string, count: number): number => {
  try {
    const n = Number(window.sessionStorage.getItem(stepKey(name)));
    return Number.isInteger(n) && n >= 0 && n < count ? n : 0;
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
 * The MiOS demo engine: the real app with made-up data, and a step card that
 * moves it through a demo plan. The plan menu at the top left switches plans.
 * On a computer the screens fill the space beside the card; on a phone, MiOS
 * fills the screen with a small step bar at the bottom. Everything stays clickable.
 */
export function DemoPresenter() {
  const [where, setWhere] = useState<"loading" | "phone" | "computer">("loading");
  const [plan, setPlan] = useState<DemoPlan>("tour");

  useEffect(() => {
    // Opening /demo puts this tab in the demo; the frames share it.
    isDemo();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- known only in the browser
    setPlan(savedPlan());
    const mq = window.matchMedia(PHONE_QUERY);
    const set = () => setWhere(mq.matches ? "phone" : "computer");
    set();
    mq.addEventListener("change", set);
    return () => mq.removeEventListener("change", set);
  }, []);

  const choose = (p: DemoPlan) => {
    setPlan(p);
    try {
      window.sessionStorage.setItem(PLAN_KEY, p);
      window.history.replaceState(null, "", p === "tour" ? "/demo" : `/demo?plan=${p}`);
    } catch {
      // ignore
    }
  };

  if (where === "loading") return <div className={s.page} />;
  const menu = <PlanMenu plan={plan} choose={choose} />;
  if (plan === "sync") return where === "phone" ? <SyncPhone menu={menu} /> : <SyncComputer menu={menu} />;
  return where === "phone" ? <PhoneDemo menu={menu} /> : <ComputerDemo menu={menu} />;
}

/** The plan menu, floating at the top left, like a document's page indicator. */
function PlanMenu({ plan, choose }: { plan: DemoPlan; choose: (p: DemoPlan) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const at = DEMO_PLANS.findIndex((p) => p.id === plan);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <div className={s.plan} ref={box}>
      <button type="button" className={s.planButton} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu">
        <span className={s.planCount}>
          {at + 1} / {DEMO_PLANS.length}
        </span>
        <strong>{DEMO_PLANS[at].name}</strong>
        <span aria-hidden>▾</span>
      </button>
      {open && (
        <div className={s.planList} role="menu" aria-label="Demo plans">
          {DEMO_PLANS.map((p, i) => (
            <button
              key={p.id}
              type="button"
              role="menuitemradio"
              aria-checked={p.id === plan}
              onClick={() => {
                setOpen(false);
                if (p.id !== plan) choose(p.id);
              }}
            >
              <span className={s.planCount}>{i + 1}</span>
              <span>
                <strong>{p.name}</strong>
                <small>{p.blurb}</small>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Where the plan is, saved per plan; arrow keys move it (while no frame has focus). */
function useStep(name: string, count: number) {
  // Each plan and layout keeps its own place in this tab (gone on Reset), read fresh on each render.
  const [, moved] = useState(0);
  const at = savedStep(name, count);

  const go = useCallback(
    (i: number) => {
      const next = Math.max(0, Math.min(count - 1, i));
      try {
        window.sessionStorage.setItem(stepKey(name), String(next));
      } catch {
        // ignore
      }
      moved((n) => n + 1);
    },
    [name, count],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "ArrowRight") go(at + 1);
      if (e.key === "ArrowLeft") go(at - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, at]);

  return { step: at, go };
}

/** Reset: the frames go, the demo's data goes, and they load fresh at step 1. */
function useReset(go: (i: number) => void) {
  const [load, setLoad] = useState(0);
  /** Off while resetting, so an old frame can't save over the fresh data. */
  const [on, setOn] = useState(true);

  useEffect(() => {
    if (on) return;
    clearDemoData();
    go(0);
    /* eslint-disable react-hooks/set-state-in-effect -- after the old frames have unmounted */
    setLoad((n) => n + 1);
    setOn(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [on, go]);

  return { load, on, reset: () => setOn(false) };
}

/** MiOS in a frame, moved to `view` once it has loaded. */
function Frame({ view, style }: { view: DemoView; style?: CSSProperties }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const until = Date.now() + BRIDGE_WAIT_MS;
    const timer = window.setInterval(() => {
      const bridge = frame.current?.contentWindow?.__miosDemo;
      if (bridge) bridge.show(view);
      if (bridge || Date.now() > until) window.clearInterval(timer);
    }, 200);
    return () => window.clearInterval(timer);
  }, [view]);
  return <iframe ref={frame} src={START} title="MiOS demo engine" className={s.frame} style={style} />;
}

interface Walk {
  steps: { title: string; say: string }[];
  step: number;
  go: (i: number) => void;
  reset: () => void;
}

/** The step card, the step list, Reset and Leave, beside the screens on a computer. */
function Panel({ walk, head, onReset }: { walk: Walk; head?: ReactNode; onReset: () => void }) {
  const { steps, step, go } = walk;
  const current = steps[step];
  return (
    <>
      <header className={s.panelHead}>
        <strong>MiOS demo engine</strong>
        {head}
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
        <button type="button" className={s.reset} onClick={onReset}>
          ↺ Reset demo
        </button>
        <button type="button" className={s.leave} onClick={leave}>
          Leave the demo
        </button>
        <p className={s.note}>Made-up data, kept in this tab only. Nothing is saved to an account. AI gives demo answers.</p>
      </footer>
    </>
  );
}

/** A computer page: the screens on the left, the panel on the right. */
function ComputerPage({ menu, stage, screens, walk, head }: { menu: ReactNode; stage: RefObject<HTMLDivElement | null>; screens: ReactNode; walk: Walk; head?: ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  return (
    <div className={s.page}>
      <div className={s.stage} ref={stage}>
        {menu}
        <div className={s.screens}>{screens}</div>
      </div>
      <aside className={s.panel} aria-label="Demo steps" ref={panel}>
        <Panel
          walk={walk}
          head={head}
          onReset={() => {
            panel.current?.scrollTo({ top: 0 });
            walk.reset();
          }}
        />
      </aside>
    </div>
  );
}

function ComputerDemo({ menu }: { menu: ReactNode }) {
  const [device, setDevice] = useState<DemoDevice>("computer");
  const steps = DEMO_STEPS[device];
  const { step, go } = useStep(`tour:${device}`, steps.length);
  const { load, on, reset } = useReset(go);
  const stage = useRef<HTMLDivElement>(null);
  const fit = useFit(stage);
  const { w, h, scale } = device === "phone" ? phoneFit(fit.W, fit.H) : computerFit(fit.W, fit.H);

  return (
    <ComputerPage
      menu={menu}
      stage={stage}
      walk={{ steps, step, go, reset }}
      head={
        <div className={s.switch} role="group" aria-label="Layout">
          {(["computer", "phone"] as const).map((d) => (
            <button key={d} type="button" aria-pressed={device === d} onClick={() => setDevice(d)}>
              {d === "phone" ? "Phone" : "Computer"}
            </button>
          ))}
        </div>
      }
      screens={
        <div className={s.device} data-device={device} style={{ width: w * scale, height: h * scale }}>
          {on && <Frame key={load} view={steps[step]} style={{ width: w, height: h, transform: `scale(${scale})` }} />}
        </div>
      }
    />
  );
}

function SyncComputer({ menu }: { menu: ReactNode }) {
  const { step, go } = useStep("sync:computer", SYNC_STEPS.length);
  const { load, on, reset } = useReset(go);
  const stage = useRef<HTMLDivElement>(null);
  const { W, H } = useFit(stage);
  const phone = phoneFit(Math.max(1, W * PHONE_SHARE), H);
  const computer = computerFit(Math.max(1, W - phone.w * phone.scale - BETWEEN), H);
  const current = SYNC_STEPS[step];

  return (
    <ComputerPage
      menu={menu}
      stage={stage}
      walk={{ steps: SYNC_STEPS, step, go, reset }}
      head={<span className={s.live}>● Live</span>}
      screens={
        <>
          <div className={s.device} data-device="computer" style={{ width: computer.w * computer.scale, height: computer.h * computer.scale }}>
            {on && (
              <Frame
                key={`c${load}`}
                view={current.computer}
                style={{ width: computer.w, height: computer.h, transform: `scale(${computer.scale})` }}
              />
            )}
          </div>
          <div className={s.device} data-device="phone" style={{ width: phone.w * phone.scale, height: phone.h * phone.scale }}>
            {on && (
              <Frame key={`p${load}`} view={current.phone} style={{ width: phone.w, height: phone.h, transform: `scale(${phone.scale})` }} />
            )}
          </div>
        </>
      }
    />
  );
}

/** A phone page: the screens fill the phone, with the step bar and its notes sheet under them. */
function PhonePage({ menu, walk, children }: { menu: ReactNode; walk: Walk; children: ReactNode }) {
  const { steps, step, go, reset } = walk;
  const current = steps[step];
  const [open, setOpen] = useState(false);

  return (
    <div className={s.phonePage}>
      {menu}
      <div className={s.phoneScreens}>{children}</div>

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

function PhoneDemo({ menu }: { menu: ReactNode }) {
  const steps = DEMO_STEPS.phone;
  const { step, go } = useStep("tour:phone", steps.length);
  const { load, on, reset } = useReset(go);
  return (
    <PhonePage menu={menu} walk={{ steps, step, go, reset }}>
      <div className={s.fill}>{on && <Frame key={load} view={steps[step]} />}</div>
    </PhonePage>
  );
}

/** On a phone, Live sync stacks the two screens: the computer above, the phone below. */
function SyncPhone({ menu }: { menu: ReactNode }) {
  const { step, go } = useStep("sync:phone", SYNC_STEPS.length);
  const { load, on, reset } = useReset(go);
  const top = useRef<HTMLDivElement>(null);
  const { W, H } = useFit(top, 0, 0);
  const computer = computerFit(W, H);
  const current = SYNC_STEPS[step];
  return (
    <PhonePage menu={menu} walk={{ steps: SYNC_STEPS, step, go, reset }}>
      <div className={s.syncTop} ref={top}>
        {on && (
          <Frame
            key={`c${load}`}
            view={current.computer}
            style={{ width: computer.w, height: computer.h, transform: `scale(${computer.scale})` }}
          />
        )}
      </div>
      <div className={s.fill}>{on && <Frame key={`p${load}`} view={current.phone} />}</div>
    </PhonePage>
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

/** The phone keeps its shape and grows or shrinks to fit. */
const phoneFit = (W: number, H: number) => ({ ...PHONE, scale: Math.min(W / PHONE.w, H / PHONE.h) });

/** The computer layout fills the space, drawn wider and scaled down only when the space is narrow. */
const computerFit = (W: number, H: number) => {
  const w = Math.max(W, COMPUTER_MIN_W);
  const scale = W / w;
  return { w, h: H / scale, scale };
};

/** The space for the screens, less the gap around them and the room for the plan menu. */
function useFit(stage: RefObject<HTMLDivElement | null>, gap = GAP, top = TOP): { W: number; H: number } {
  const [size, setSize] = useState({ W: PHONE.w, H: PHONE.h });
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize({ W: Math.max(1, r.width - 2 * gap), H: Math.max(1, r.height - gap - top) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stage, gap, top]);
  return size;
}
