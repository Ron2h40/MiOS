import { describe, expect, it } from "vitest";
import type { MiosEvent } from "../events";
import { NICOTINE_PRESETS, PRESETS_BY_ID, RESOURCE_PRESETS } from "../resourcePresets";
import {
  activeEffects,
  chartTime,
  curveAt,
  daySeries,
  drainAt,
  levelsAt,
  nearBedtime,
  runningIntervals,
  smokerCaffeineFactor,
  usualBedtime,
  type ResourceEntry,
  type ResourceInputs,
} from "../resources";

const H = 3_600_000;
const T0 = new Date(2026, 10, 5, 8, 0).getTime(); // 8:00 local
const iso = (ms: number) => new Date(ms).toISOString();
const entry = (itemId: string, at: number, hours?: number): ResourceEntry => ({ id: `${itemId}@${at}`, itemId, at: iso(at), hours });
const input = (entries: ResourceEntry[], over: Partial<ResourceInputs> = {}): ResourceInputs => ({
  entries,
  items: PRESETS_BY_ID,
  tolerances: {},
  intervals: [],
  ...over,
});

describe("effect curves", () => {
  it("interpolates between shape points and is zero outside", () => {
    const shape = [[0, 0], [2, 1], [4, 0]] as const;
    expect(curveAt(shape, -1)).toBe(0);
    expect(curveAt(shape, 1)).toBe(0.5);
    expect(curveAt(shape, 2)).toBe(1);
    expect(curveAt(shape, 3)).toBe(0.5);
    expect(curveAt(shape, 5)).toBe(0);
  });

  it("stretches in time with the duration tolerance", () => {
    const shape = [[0, 0], [2, 1], [4, 0]] as const;
    expect(curveAt(shape, 4, 2)).toBe(1);
  });

  it("every preset starts at zero, ends at zero, and runs forward in time", () => {
    for (const p of RESOURCE_PRESETS.filter((x) => x.kind !== "sleep")) {
      expect(p.shape[0]).toEqual([0, 0]);
      expect(p.shape.at(-1)![1]).toBe(0);
      for (let i = 1; i < p.shape.length; i++) expect(p.shape[i][0]).toBeGreaterThan(p.shape[i - 1][0]);
    }
  });

  it("every medicine peaks where its label says, and cites a source for label facts", () => {
    for (const p of RESOURCE_PRESETS.filter((x) => x.kind === "medicine")) {
      const peakAt = p.shape.reduce((best, s) => (s[1] > best[1] ? s : best))[0];
      expect(curveAt(p.shape, peakAt)).toBe(1);
      for (const fact of Object.values(p.facts ?? {})) {
        if (fact.basis === "label") expect(fact.source?.url).toMatch(/^https:\/\/dailymed\.nlm\.nih\.gov\//);
        if (fact.basis === "estimate") expect(fact.note).toBeTruthy();
      }
    }
    // Spot-check: peaks match the labels' Tmax.
    expect(curveAt(PRESETS_BY_ID.get("methylphenidate-ir")!.shape, 2)).toBe(1);
    expect(curveAt(PRESETS_BY_ID.get("amphetamine-ir")!.shape, 3)).toBe(1);
    expect(curveAt(PRESETS_BY_ID.get("amphetamine-xr")!.shape, 7)).toBe(1);
  });
});

describe("resource levels", () => {
  it("adds up active items and applies personal tolerance", () => {
    const e = [entry("coffee", T0)];
    expect(levelsAt(input(e), T0 + 1 * H).focus).toBe(20);
    expect(levelsAt(input(e, { tolerances: { coffee: { strength: 0.5, duration: 1 } } }), T0 + 1 * H).focus).toBe(10);
  });

  it("caps at 100 and never goes below 0", () => {
    const e = Array.from({ length: 10 }, (_, i) => entry("water", T0 + i));
    expect(levelsAt(input(e), T0 + 0.25 * H).hydration).toBe(100);
    expect(levelsAt(input([]), T0).focus).toBe(0);
  });

  it("uses the latest sleep as the day's baseline, scaled by hours slept", () => {
    const full = levelsAt(input([entry("sleep", T0, 8)]), T0);
    const short = levelsAt(input([entry("sleep", T0, 4)]), T0);
    expect(full.energy).toBe(70);
    expect(short.energy).toBe(35);
    // Drains over the waking day.
    expect(levelsAt(input([entry("sleep", T0, 8)]), T0 + 8.5 * H).energy).toBe(35);
  });

  it("C5: running tasks drain focus and energy", () => {
    const e = [entry("sleep", T0, 8)];
    const intervals = [{ start: T0, end: T0 + 2 * H }];
    const rested = levelsAt(input(e), T0 + 2 * H);
    const worked = levelsAt(input(e, { intervals }), T0 + 2 * H);
    expect(rested.focus - worked.focus).toBe(16);
    expect(rested.energy - worked.energy).toBe(12);
  });

  it("Reset the drain: drain before the reset stops counting that day; work after it drains as usual", () => {
    const e = [entry("sleep", T0, 8)];
    // A task left running from 8:00; reset at 12:00; still running at 14:00.
    const intervals = [{ start: T0, end: T0 + 6 * H }];
    const rested = levelsAt(input(e), T0 + 6 * H);
    const forgotten = levelsAt(input(e, { intervals }), T0 + 6 * H);
    const reset = levelsAt(input(e, { intervals, drainResets: [T0 + 4 * H] }), T0 + 6 * H);
    expect(rested.focus - forgotten.focus).toBe(Math.min(48, rested.focus));
    expect(rested.focus - reset.focus).toBe(16);
    expect(drainAt(input(e, { intervals, drainResets: [T0 + 4 * H] }), T0 + 6 * H)).toEqual({ focus: 16, energy: 12 });
    // Before the reset, the chart still shows the drain as it was.
    expect(levelsAt(input(e, { intervals, drainResets: [T0 + 4 * H] }), T0 + 3 * H)).toEqual(levelsAt(input(e, { intervals }), T0 + 3 * H));
    // A reset from yesterday doesn't touch today.
    const tomorrow = T0 + 24 * H;
    const next = [{ start: tomorrow, end: tomorrow + 2 * H }];
    expect(drainAt(input([], { intervals: next, drainResets: [T0 + 4 * H] }), tomorrow + 2 * H)).toEqual({ focus: 16, energy: 12 });
  });

  it("rebuilds running intervals from task state events", () => {
    const ev = (to: string, from: string, at: number) =>
      ({ type: "task_state_changed", at: iso(at), stage: "child", taskId: "t", from, to }) as MiosEvent;
    const intervals = runningIntervals([ev("running", "ready", T0), ev("ready", "running", T0 + H), ev("running", "ready", T0 + 2 * H)], T0 + 3 * H);
    expect(intervals).toEqual([
      { start: T0, end: T0 + H },
      { start: T0 + 2 * H, end: T0 + 3 * H },
    ]);
  });

  it("lists what's still working, longest first", () => {
    const e = [entry("snack", T0), entry("coffee", T0)];
    const active = activeEffects(input(e), T0 + 1 * H);
    expect(active.map((a) => a.item.id)).toEqual(["coffee", "snack"]);
    expect(active[0].hoursLeft).toBe(12);
  });

  it("builds a full-day series", () => {
    const day = new Date(2026, 10, 5).getTime();
    const s = daySeries(input([entry("coffee", T0)]), day, 60);
    expect(s).toHaveLength(25);
    expect(s[9].focus).toBe(20); // 9:00, one hour after the coffee
  });
});

describe("chartTime", () => {
  const clock = Date.parse("2026-11-23T10:00:00.000Z");
  const at = (s: number) => new Date(clock + s * 1000).toISOString();
  const logged = (s: number): ResourceEntry => ({ id: `e${s}`, itemId: "coffee", at: at(s) });
  const started = (s: number): MiosEvent => ({ type: "task_state_changed", at: at(s), stage: "child", taskId: "t", from: "ready", to: "running" });

  it("uses the clock when nothing newer happened", () => {
    expect(chartTime(clock, [logged(-600)], [started(-300)])).toBe(clock);
  });

  it("moves to something logged after the clock last ticked", () => {
    expect(chartTime(clock, [logged(-600), logged(40)], [])).toBe(clock + 40_000);
  });

  it("moves to a task started after the clock last ticked", () => {
    expect(chartTime(clock, [], [started(25)])).toBe(clock + 25_000);
  });
});

describe("nicotine", () => {
  const rested = (at: number, over: Partial<ResourceInputs> = {}, extra: ResourceEntry[] = []) =>
    levelsAt(input([entry("sleep", T0 - 1 * H, 8), ...extra], over), at).focus;

  it("every preset's curve starts and ends at zero and runs forward; dips only go down", () => {
    for (const p of NICOTINE_PRESETS) {
      for (const shape of [p.shape, ...(p.tail ? [p.tail] : [])]) {
        expect(shape[0]).toEqual([0, 0]);
        expect(shape.at(-1)![1]).toBe(0);
        for (let i = 1; i < shape.length; i++) expect(shape[i][0]).toBeGreaterThan(shape[i - 1][0]);
      }
      for (const [, f] of p.tail ?? []) expect(f).toBeLessThanOrEqual(0);
      expect(p.effects.hydration ?? 0).toBe(0);
      if (p.nicotine?.form === "patch") expect(p.tail).toBeUndefined();
    }
  });

  it("a cigarette peaks within minutes at half a coffee's Focus", () => {
    expect(levelsAt(input([entry("cigarette", T0)]), T0 + 0.12 * H).focus).toBe(10);
    expect(levelsAt(input([entry("cigarette", T0)]), T0 + 4 * H).focus).toBe(0);
  });

  it("used most days: the dip below normal after a dose, until the next one", () => {
    const smoke = [entry("cigarette", T0)];
    const base = rested(T0 + 2 * H);
    expect(rested(T0 + 2 * H, {}, smoke)).toBeGreaterThan(base);
    expect(rested(T0 + 3 * H, { dailyNicotine: true }, smoke)).toBeLessThan(rested(T0 + 3 * H));
    // The next cigarette (3.5 h later, so it counts in full) ends the first one's dip.
    const next = entry("cigarette", T0 + 3.5 * H);
    const at = T0 + 3.6 * H;
    expect(rested(at, { dailyNicotine: true }, [...smoke, next])).toBeGreaterThanOrEqual(rested(at, { dailyNicotine: true }, [next]));
  });

  it("used most days: doses close together count for less", () => {
    const two = [entry("cigarette", T0), entry("cigarette", T0 + 1 * H)];
    const at = T0 + 1 * H + 0.12 * H;
    const plain = levelsAt(input(two), at).focus;
    const daily = levelsAt(input(two, { dailyNicotine: true }), at).focus;
    expect(plain).toBeGreaterThan(daily);
    // The second one alone counts at 1 / (1 + 0.5) = two thirds.
    expect(levelsAt(input([entry("cigarette", T0 - 5 * H), entry("cigarette", T0)], { dailyNicotine: true }), T0 + 0.12 * H).focus).toBe(10);
  });

  it("a vape session scales with its puffs", () => {
    const at = T0 + 0.12 * H;
    const puffs = (count: number) => levelsAt(input([{ ...entry("vape-session", T0), count }]), at).focus;
    expect(puffs(10)).toBe(6);
    expect(puffs(20)).toBe(12);
    expect(puffs(5)).toBe(3);
  });

  it("caffeine wears off faster after smoking, easing back over a week", () => {
    const coffee = entry("coffee", T0);
    const items = { entries: [coffee], items: PRESETS_BY_ID, tolerances: {}, intervals: [] };
    expect(smokerCaffeineFactor(items, T0)).toBe(1);
    const smoked = (daysBefore: number) => ({ ...items, entries: [entry("cigarette", T0 - daysBefore * 24 * H), coffee] });
    expect(smokerCaffeineFactor(smoked(0.5), T0)).toBe(0.65);
    expect(smokerCaffeineFactor(smoked(4.5), T0)).toBeCloseTo(0.825, 3);
    expect(smokerCaffeineFactor(smoked(9), T0)).toBe(1);
    // Patches and pouches don't count: smoke does it, not nicotine.
    expect(smokerCaffeineFactor({ ...items, entries: [entry("patch-24h", T0 - H), entry("pouch-6mg", T0 - H), coffee] }, T0)).toBe(1);
    // Nine hours after the coffee: less left for a smoker.
    expect(levelsAt(input(smoked(0.5).entries), T0 + 9 * H).focus).toBeLessThan(levelsAt(input([coffee]), T0 + 9 * H).focus);
  });

  it("the usual bedtime comes from sleep logs, and nicotine in the 4 hours before it is flagged", () => {
    const wake = (day: number, h: number, hours: number) => entry("sleep", new Date(2026, 10, day, h, 0).getTime(), hours);
    // Woke at 7:00 after 8 h (bed 23:00), at 8:00 after 7.5 h (0:30), at 7:00 after 7 h (0:00).
    const bed = usualBedtime([wake(5, 7, 8), wake(6, 8, 7.5), wake(7, 7, 7)], PRESETS_BY_ID);
    expect(bed).toBe(24 * 60);
    expect(nearBedtime(new Date(2026, 10, 7, 21, 0).getTime(), bed)).toBe(true);
    expect(nearBedtime(new Date(2026, 10, 7, 19, 30).getTime(), bed)).toBe(false);
    expect(nearBedtime(new Date(2026, 10, 8, 0, 45).getTime(), bed)).toBe(true);
    expect(nearBedtime(new Date(2026, 10, 7, 10, 0).getTime(), bed)).toBe(false);
    expect(nearBedtime(Date.now(), usualBedtime([], PRESETS_BY_ID))).toBe(false);
  });
});

describe("chart speed", () => {
  it("a month of heavy logging still draws a day quickly (no scan of every log per point)", () => {
    // 30 days (the most kept) of coffee, tea, meals, water, 10 cigarettes and 8 vape sessions a day.
    const perDay = ["coffee", "coffee", "tea", "meal", "meal", "water", "water", ...Array(10).fill("cigarette"), ...Array(8).fill("vape-session")];
    const entries: ResourceEntry[] = [];
    for (let d = 0; d < 30; d++) perDay.forEach((id, i) => entries.push({ id: `${d}-${i}`, itemId: id, at: new Date(T0 + d * 24 * H + (7 + i * 0.6) * H).toISOString() }));
    const started = performance.now();
    daySeries({ entries, items: PRESETS_BY_ID, tolerances: {}, intervals: [], dailyNicotine: true }, T0 + 29 * 24 * H, 10);
    // About 45 ms on a laptop; scanning every log per point took over 2 s.
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
