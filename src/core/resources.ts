import type { MiosEvent } from "./events";
import { runningSpans } from "./runningTime";
import type { ISODateTime } from "./types";

/**
 * Section C: resource charts (Focus, Energy, Hydration).
 *
 * Each logged item adds an effect that follows a curve over time: it rises to
 * a peak and fades out. A resource's level at any moment is the sum of every
 * active effect, plus the day's sleep baseline, minus what running tasks cost
 * (C5), clamped to 0–100. These are rough personal estimates, not
 * measurements, and never medical advice.
 */

export type ResourceKey = "focus" | "energy" | "hydration";
export const RESOURCE_KEYS: readonly ResourceKey[] = ["focus", "energy", "hydration"];

export type ItemKind = "drink" | "food" | "sleep" | "medicine" | "nicotine";

/** Where a number came from, shown to the user next to it. */
export interface SourceRef {
  title: string;
  url: string;
  /** Label revision or page date, as printed. */
  revised: string;
  section?: string;
  quote: string;
}

export interface CurveFact {
  /** Human wording, e.g. "about 2 hours". */
  value: string;
  /** "label" = FDA prescribing information; "reference" = drug reference; "estimate" = MiOS's own assumption. */
  basis: "label" | "reference" | "estimate";
  source?: SourceRef;
  note?: string;
}

export interface ResourceItem {
  id: string;
  name: string;
  icon: string;
  kind: ItemKind;
  /** What one tap means, e.g. "1 cup (about 95 mg caffeine)". */
  serving: string;
  /** Percentage points added at full effect. */
  effects: Partial<Record<ResourceKey, number>>;
  /** [hours after intake, fraction of full effect]. Starts at [0, 0], ends at fraction 0. */
  shape: readonly (readonly [number, number])[];
  /** Medicines: the published facts the shape is built from. */
  facts?: { peak?: CurveFact; duration?: CurveFact; halfLife?: CurveFact; onset?: CurveFact };
  /** Medicines: e.g. "Generic: methylphenidate HCl, immediate-release". */
  detail?: string;
  /** Caffeine: wears off faster for someone who smokes (see smokerCaffeineFactor). */
  caffeine?: boolean;
  /** Nicotine: how it's taken. A patch is a steady infusion, not a dose. */
  nicotine?: { form: "inhaled" | "oral" | "patch"; smoke?: boolean };
  /**
   * Nicotine, for people who use it most days: the dip below normal between
   * doses (withdrawal), as [hours, fraction] with fractions at or below 0.
   * Added to the shape until the next dose.
   */
  tail?: readonly (readonly [number, number])[];
  /** Logged with a count (vape puffs): `perServing` of them is one serving. */
  count?: { unit: string; perServing: number };
}

export interface ResourceEntry {
  id: string;
  itemId: string;
  at: ISODateTime;
  /** Sleep only: hours slept (the entry's time is when you woke up). */
  hours?: number;
  /** Items logged with a count (vape puffs): how many. */
  count?: number;
}

/** C4 personal tolerance: scale how strong and how long an item works for you. */
export interface Tolerance {
  strength: number;
  duration: number;
}
export const DEFAULT_TOLERANCE: Tolerance = { strength: 1, duration: 1 };
export const TOLERANCE_RANGE = { min: 0.25, max: 2 } as const;

const HOUR_MS = 3_600_000;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Fraction of full effect `hoursSince` hours after intake, by linear interpolation of the shape. */
export const curveAt = (shape: ResourceItem["shape"], hoursSince: number, durationScale = 1): number => {
  if (hoursSince < 0 || shape.length < 2) return 0;
  const h = hoursSince / durationScale;
  for (let i = 1; i < shape.length; i++) {
    const [h0, f0] = shape[i - 1];
    const [h1, f1] = shape[i];
    if (h <= h1) return h1 === h0 ? f1 : f0 + ((f1 - f0) * (h - h0)) / (h1 - h0);
  }
  return 0;
};

/** When an item's effect has fully worn off, in hours after intake. */
export const effectHours = (item: ResourceItem, tol: Tolerance = DEFAULT_TOLERANCE): number =>
  (item.shape.at(-1)?.[0] ?? 0) * tol.duration;


// ---------------------------------------------------------------------------
// Sleep baseline
// ---------------------------------------------------------------------------

/** Sleep sets the day's starting Energy and Focus, which drain over waking hours. */
export const SLEEP_MODEL = {
  fullNightHours: 8,
  energyAtWake: 70,
  focusAtWake: 50,
  /** The baseline drains to zero over this many waking hours. */
  wakingHours: 17,
} as const;

const sleepBaseline = (entry: ResourceEntry, t: number, tol: Tolerance): Partial<Record<ResourceKey, number>> => {
  const since = (t - Date.parse(entry.at)) / HOUR_MS;
  if (since < 0 || since > SLEEP_MODEL.wakingHours * tol.duration) return {};
  const rested = clamp((entry.hours ?? 0) / SLEEP_MODEL.fullNightHours, 0, 1.1);
  const left = 1 - since / (SLEEP_MODEL.wakingHours * tol.duration);
  return {
    energy: SLEEP_MODEL.energyAtWake * rested * left * tol.strength,
    focus: SLEEP_MODEL.focusAtWake * rested * left * tol.strength,
  };
};

// ---------------------------------------------------------------------------
// C5: task cost
// ---------------------------------------------------------------------------

/** Points drained per hour while a task is Running. */
export const TASK_COST_PER_HOUR: Partial<Record<ResourceKey, number>> = { focus: 8, energy: 6 };

export interface Interval {
  start: number;
  end: number;
}

/**
 * The time the charts should be drawn at. Screens refresh their clock once a
 * minute, so something logged a few seconds after the last refresh would sit
 * "in the future" and not show. Anything logged or started counts as now.
 */
export const chartTime = (clock: number, entries: readonly ResourceEntry[], events: readonly MiosEvent[]): number => {
  let t = clock;
  for (const e of entries) t = Math.max(t, Date.parse(e.at));
  const last = events[events.length - 1];
  if (last) t = Math.max(t, Date.parse(last.at));
  return t;
};

/** When tasks were Running, from the shared running-time log. Open intervals end at `now`. */
export const runningIntervals = (events: readonly MiosEvent[], now: number, isRunning?: (taskId: string) => boolean): Interval[] =>
  runningSpans(events, now, isRunning).map(({ start, end }) => ({ start, end }));

/** Hours of running-task time between `from` and `to`. Parallel tasks each count. */
const runningHours = (intervals: readonly Interval[], from: number, to: number): number =>
  intervals.reduce((sum, i) => sum + Math.max(0, Math.min(i.end, to) - Math.max(i.start, from)) / HOUR_MS, 0);

// ---------------------------------------------------------------------------
// Levels and day series
// ---------------------------------------------------------------------------

export interface ResourceInputs {
  entries: readonly ResourceEntry[];
  items: ReadonlyMap<string, ResourceItem>;
  tolerances: Readonly<Record<string, Tolerance>>;
  intervals: readonly Interval[];
  /** "Reset the drain" times (ms): running-task drain before one stops counting for the rest of that day. */
  drainResets?: readonly number[];
  /** "I use nicotine most days": the dip between doses, and repeat doses counting for less. */
  dailyNicotine?: boolean;
}

/** Start of the local day containing `t`. */
export const startOfDay = (t: number): number => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

// ---------------------------------------------------------------------------
// Nicotine (see the nicotine research, 2026-12-02)
// ---------------------------------------------------------------------------

/** A nicotine dose that counts as a dose (not a patch, which is a steady infusion). */
const isNicotineDose = (item: ResourceItem | undefined): boolean => !!item?.nicotine && item.nicotine.form !== "patch";

/**
 * Lookups built once per list of logs (the store replaces the list on every
 * change): each log's time, and the sorted times of cigarettes and nicotine
 * doses. Charts ask about these at every point, so scanning every log each
 * time made a day's chart take seconds with a month of logs.
 */
interface EntryIndex {
  at: Map<ResourceEntry, number>;
  smoke: number[];
  nicotine: number[];
}
const indexes = new WeakMap<readonly ResourceEntry[], { items: ReadonlyMap<string, ResourceItem>; index: EntryIndex }>();

const indexOf = (input: Pick<ResourceInputs, "entries" | "items">): EntryIndex => {
  const hit = indexes.get(input.entries);
  if (hit && hit.items === input.items) return hit.index;
  const index: EntryIndex = { at: new Map(), smoke: [], nicotine: [] };
  for (const e of input.entries) {
    const t = Date.parse(e.at);
    const item = input.items.get(e.itemId);
    index.at.set(e, t);
    if (item?.nicotine?.smoke) index.smoke.push(t);
    if (isNicotineDose(item)) index.nicotine.push(t);
  }
  index.smoke.sort((a, b) => a - b);
  index.nicotine.sort((a, b) => a - b);
  indexes.set(input.entries, { items: input.items, index });
  return index;
};

/** How many of the sorted `xs` are below `x` (or at most `x`, with `orEqual`). */
const countBelow = (xs: readonly number[], x: number, orEqual = false): number => {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < x || (orEqual && xs[mid] === x)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

const timeOf = (input: Pick<ResourceInputs, "entries" | "items">, e: ResourceEntry): number => indexOf(input).at.get(e) ?? Date.parse(e.at);

/** Items logged with a count: their share of one serving (12 puffs = 1.2). */
const countScale = (item: ResourceItem, e: ResourceEntry): number =>
  item.count && e.count !== undefined ? Math.max(0, e.count) / item.count.perServing : 1;

/** Repeat doses count for less: 1 / (1 + 0.5 × nicotine doses in the 3 hours before). */
export const REPEAT_DOSE = { drop: 0.5, windowHours: 3 } as const;

const repeatDoseFactor = (input: ResourceInputs, e: ResourceEntry): number => {
  if (!isNicotineDose(input.items.get(e.itemId))) return 1;
  const at = timeOf(input, e);
  const { nicotine } = indexOf(input);
  // Other doses strictly within the window before this one.
  const n = countBelow(nicotine, at) - countBelow(nicotine, at - REPEAT_DOSE.windowHours * HOUR_MS, true);
  return 1 / (1 + REPEAT_DOSE.drop * n);
};

/** When the next nicotine dose after this one was taken (its dip ends there). */
const nextNicotineDose = (input: ResourceInputs, e: ResourceEntry): number => {
  const { nicotine } = indexOf(input);
  return nicotine[countBelow(nicotine, timeOf(input, e), true)] ?? Infinity;
};

/**
 * Smoking speeds up caffeine's clearance (CYP1A2), so for someone who smoked
 * cigarettes within the last day caffeine's curve runs at 0.65x its length,
 * easing back to normal over the next 7 days. Smoke does this, not nicotine,
 * so only cigarettes count.
 */
export const SMOKER_CAFFEINE = { factor: 0.65, fullForDays: 1, recoverDays: 7 } as const;

export const smokerCaffeineFactor = (input: ResourceInputs, at: number): number => {
  const { smoke } = indexOf(input);
  const last = smoke[countBelow(smoke, at, true) - 1] ?? -Infinity;
  const days = (at - last) / (24 * HOUR_MS);
  const { factor, fullForDays, recoverDays } = SMOKER_CAFFEINE;
  if (days <= fullForDays) return factor;
  if (days >= fullForDays + recoverDays) return 1;
  return factor + ((1 - factor) * (days - fullForDays)) / recoverDays;
};

/**
 * The person's usual bedtime, as minutes after midnight (can pass 24 h, e.g.
 * 1:30 = 25.5 h), from their recent sleep logs (woke at − hours slept).
 * Undefined without any.
 */
export const usualBedtime = (entries: readonly ResourceEntry[], items: ReadonlyMap<string, ResourceItem>): number | undefined => {
  const beds = entries
    .filter((e) => items.get(e.itemId)?.kind === "sleep" && e.hours)
    .slice(-7)
    .map((e) => {
      const bed = new Date(Date.parse(e.at) - e.hours! * HOUR_MS);
      const minutes = bed.getHours() * 60 + bed.getMinutes();
      // Count early-morning bedtimes as late night (1:30 → 25:30), so they sort after 23:00.
      return minutes < 12 * 60 ? minutes + 24 * 60 : minutes;
    })
    .sort((a, b) => a - b);
  return beds.length ? beds[Math.floor(beds.length / 2)] : undefined;
};

/** Nicotine within this many hours before bed is linked to more time awake at night. */
export const LATE_NICOTINE_HOURS = 4;

/** Whether `at` falls in the hours before (or soon after) the usual bedtime. */
export const nearBedtime = (at: number, bedtime: number | undefined): boolean => {
  if (bedtime === undefined) return false;
  const d = new Date(at);
  let minutes = d.getHours() * 60 + d.getMinutes();
  if (minutes < 12 * 60) minutes += 24 * 60;
  return minutes >= bedtime - LATE_NICOTINE_HOURS * 60 && minutes <= bedtime + 120;
};

/** When running-task drain starts counting for the day of `t`: its start, or the latest reset that day before `t`. */
const drainFrom = (input: ResourceInputs, t: number): number => {
  let from = startOfDay(t);
  for (const r of input.drainResets ?? []) if (r <= t && r > from) from = r;
  return from;
};

/** Points running tasks have drained by `t` (Focus and Energy). */
export const drainAt = (input: ResourceInputs, t: number): Partial<Record<ResourceKey, number>> => {
  const worked = runningHours(input.intervals, drainFrom(input, t), t);
  const out: Partial<Record<ResourceKey, number>> = {};
  for (const k of RESOURCE_KEYS) if (TASK_COST_PER_HOUR[k]) out[k] = TASK_COST_PER_HOUR[k]! * worked;
  return out;
};

/** Resource levels (0–100) at time `t`. */
export const levelsAt = (input: ResourceInputs, t: number): Record<ResourceKey, number> => {
  const sum: Record<ResourceKey, number> = { focus: 0, energy: 0, hydration: 0 };

  // Only the latest sleep before `t` sets the baseline.
  let sleep: ResourceEntry | undefined;
  for (const e of input.entries) {
    const item = input.items.get(e.itemId);
    if (!item || timeOf(input, e) > t) continue;
    const tol = input.tolerances[e.itemId] ?? DEFAULT_TOLERANCE;
    if (item.kind === "sleep") {
      if (!sleep || e.at > sleep.at) sleep = e;
      continue;
    }
    const at = timeOf(input, e);
    const hours = (t - at) / HOUR_MS;
    const duration = tol.duration * (item.caffeine ? smokerCaffeineFactor(input, at) : 1);
    let f = curveAt(item.shape, hours, duration);
    if (item.tail && input.dailyNicotine && t < nextNicotineDose(input, e)) f += curveAt(item.tail, hours, duration);
    if (!f) continue;
    const scale = tol.strength * countScale(item, e) * (input.dailyNicotine ? repeatDoseFactor(input, e) : 1);
    for (const k of RESOURCE_KEYS) sum[k] += (item.effects[k] ?? 0) * f * scale;
  }
  if (sleep) {
    const base = sleepBaseline(sleep, t, input.tolerances[sleep.itemId] ?? DEFAULT_TOLERANCE);
    for (const k of RESOURCE_KEYS) sum[k] += base[k] ?? 0;
  }

  // Task cost accumulates from the start of the day, or from the latest reset that day.
  const drain = drainAt(input, t);
  for (const k of RESOURCE_KEYS) sum[k] -= drain[k] ?? 0;

  return {
    focus: Math.round(clamp(sum.focus, 0, 100)),
    energy: Math.round(clamp(sum.energy, 0, 100)),
    hydration: Math.round(clamp(sum.hydration, 0, 100)),
  };
};

export interface SeriesPoint extends Record<ResourceKey, number> {
  t: number;
}

/** Levels across one local day, every `stepMinutes`. */
export const daySeries = (input: ResourceInputs, dayStart: number, stepMinutes = 10): SeriesPoint[] => {
  const points: SeriesPoint[] = [];
  const end = dayStart + 24 * HOUR_MS;
  for (let t = dayStart; t <= end; t += stepMinutes * 60_000) points.push({ t, ...levelsAt(input, t) });
  return points;
};

export interface ActiveEffect {
  entry: ResourceEntry;
  item: ResourceItem;
  /** Hours until it has fully worn off. */
  hoursLeft: number;
}

/** Items still working at `t`, longest-lasting first (e.g. "Coffee · 2 h left"). */
export const activeEffects = (input: ResourceInputs, t: number): ActiveEffect[] =>
  input.entries
    .flatMap((entry) => {
      const item = input.items.get(entry.itemId);
      if (!item || item.kind === "sleep") return [];
      const since = (t - Date.parse(entry.at)) / HOUR_MS;
      const left = effectHours(item, input.tolerances[item.id] ?? DEFAULT_TOLERANCE) - since;
      return since >= 0 && left > 0 ? [{ entry, item, hoursLeft: left }] : [];
    })
    .sort((a, b) => b.hoursLeft - a.hoursLeft);

/** Drop entries older than `days` (keeps storage small). Sleep and meds older than a day no longer matter. */
export const pruneEntries = (entries: readonly ResourceEntry[], now: number, days = 30): ResourceEntry[] =>
  entries.filter((e) => now - Date.parse(e.at) <= days * 24 * HOUR_MS);
