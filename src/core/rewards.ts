import { isCountOnly, type MiosEvent } from "./events";
import { levelsAt, RESOURCE_KEYS, type ResourceInputs, type ResourceKey } from "./resources";
import type { SealedPart } from "./sealed";
import type { Stage } from "./types";

/**
 * Section D, rewards: streaks, period stats, personal records, and when a
 * stats drop is due. Everything is derived from the event log, so nothing
 * here can drift out of sync with what the user actually did.
 */

/** Local calendar day, "YYYY-MM-DD". */
export const dayKey = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Local midnight of a "YYYY-MM-DD" day. */
const parseDay = (key: string): number => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
};

const startOfLocalDay = (ms: number): number => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const addDays = (ms: number, n: number): number => {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
};

/** Monday 00:00 of the local week containing `ms`. */
export const weekStart = (ms: number): number => {
  const d = new Date(startOfLocalDay(ms));
  return addDays(d.getTime(), -((d.getDay() + 6) % 7));
};

export const monthStart = (ms: number): number => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
};

/** A day counts toward the streak with at least one finished task or one decision (D5). */
const countsForStreak = (e: MiosEvent) => e.type === "task_completed" || e.type === "decision_made";

export const activeDays = (events: readonly MiosEvent[]): Set<string> =>
  new Set(events.filter(countsForStreak).map((e) => dayKey(Date.parse(e.at))));

// ---------------------------------------------------------------------------
// Streak (D5) with freezes (D6)
// ---------------------------------------------------------------------------

export const STREAK_RULES = {
  /** Earn one freeze for every this many active days in a row. */
  freezeEvery: 7,
  maxFreezes: 2,
} as const;

export const STREAK_MARKS = [3, 7, 14, 30, 50, 100, 200, 365] as const;

export interface StreakState {
  current: number;
  longest: number;
  freezes: number;
  /** First day of the current run (for celebrating each mark once per run). */
  runStart: string | null;
  /** Days a freeze saved the streak. */
  frozenDays: string[];
  /** Today has activity already. */
  activeToday: boolean;
}

/** Where a streak stands after a day: enough to carry on from there later (a sealed month keeps it). */
export interface StreakCarry {
  current: number;
  longest: number;
  freezes: number;
  /** Active days in a row toward the next freeze. */
  earned: number;
  runStart: string | null;
}

export const NO_STREAK: StreakCarry = { current: 0, longest: 0, freezes: 0, earned: 0, runStart: null };

export interface StreakWalk {
  carry: StreakCarry;
  /** Days a freeze saved the streak. */
  frozenDays: string[];
  /** Days a streak ended, and how long it was. */
  broke: { day: string; length: number }[];
}

/**
 * Walk the days from `from` to `to` (both included), starting from `carry`.
 * `today` never breaks the streak (the day isn't over). A missed day uses a
 * freeze if one is held; otherwise the streak resets. The longest is kept.
 */
export const walkStreak = (
  days: ReadonlySet<string>,
  from: number,
  to: number,
  today: string,
  carry: StreakCarry = NO_STREAK,
  rules: { freezeEvery: number; maxFreezes: number } = STREAK_RULES,
): StreakWalk => {
  const c = { ...carry };
  const out: StreakWalk = { carry: c, frozenDays: [], broke: [] };
  const last = dayKey(to);
  for (let d = startOfLocalDay(from); dayKey(d) <= last; d = addDays(d, 1)) {
    const key = dayKey(d);
    if (days.has(key)) {
      if (c.current === 0) c.runStart = key;
      c.current++;
      c.earned++;
      if (c.earned === rules.freezeEvery) {
        c.freezes = Math.min(rules.maxFreezes, c.freezes + 1);
        c.earned = 0;
      }
      c.longest = Math.max(c.longest, c.current);
    } else if (key !== today && c.current > 0) {
      if (c.freezes > 0) {
        c.freezes--;
        out.frozenDays.push(key);
      } else {
        out.broke.push({ day: key, length: c.current });
        c.current = 0;
        c.runStart = null;
        c.earned = 0;
      }
    }
  }
  return out;
};

/**
 * Walk every day from the first active day to today (or from a sealed
 * month's `carry`, the day after `carriedTo`). See `walkStreak`.
 */
export const computeStreak = (
  events: readonly MiosEvent[],
  now: number,
  rules: { freezeEvery: number; maxFreezes: number } = STREAK_RULES,
  carried?: { carry: StreakCarry; through: number },
): StreakState => {
  const days = activeDays(events);
  const today = dayKey(now);
  const state: StreakState = { current: 0, longest: 0, freezes: 0, runStart: null, frozenDays: [], activeToday: days.has(today) };
  if (!days.size && !carried) return state;
  const first = carried
    ? addDays(startOfLocalDay(carried.through), 1)
    : startOfLocalDay(Date.parse([...events].filter(countsForStreak).sort((a, b) => a.at.localeCompare(b.at))[0].at));
  const { carry, frozenDays } = walkStreak(days, first, now, today, carried?.carry ?? NO_STREAK, rules);
  return { current: carry.current, longest: carry.longest, freezes: carry.freezes, runStart: carry.runStart, frozenDays, activeToday: state.activeToday };
};

/** The streak from recent events, carried on from sealed months when there are some. */
export const streakWith = (events: readonly MiosEvent[], now: number, sealed?: SealedPart | null): StreakState =>
  sealed ? computeStreak(events, now, STREAK_RULES, { carry: sealed.all.streak, through: addDays(sealed.through, -1) }) : computeStreak(events, now);

// ---------------------------------------------------------------------------
// Period stats (D4)
// ---------------------------------------------------------------------------

export interface PeriodStats {
  from: number;
  to: number;
  tasksDone: number;
  /** Deadline tasks only; no-deadline tasks are their own type. */
  onTime: { hits: number; total: number };
  noDeadlineDone: number;
  decisions: number;
  decisionsNoAi: number;
  deadlocksBroken: number;
  activeDays: number;
}

/** Numbers for a period, from events, plus whole days in sealed months (before `sealed.through`). */
export const periodStats = (events: readonly MiosEvent[], from: number, to: number, sealed?: SealedPart | null): PeriodStats => {
  const s: PeriodStats = {
    from,
    to,
    tasksDone: 0,
    onTime: { hits: 0, total: 0 },
    noDeadlineDone: 0,
    decisions: 0,
    decisionsNoAi: 0,
    deadlocksBroken: 0,
    activeDays: 0,
  };
  const days = new Set<string>();
  for (const e of events) {
    const t = Date.parse(e.at);
    if (t < from || t >= to || (sealed && t < sealed.through)) continue;
    if (countsForStreak(e)) days.add(dayKey(t));
    if (e.type === "task_completed") {
      s.tasksDone++;
      if (e.onTime === null) s.noDeadlineDone++;
      else {
        s.onTime.total++;
        if (e.onTime) s.onTime.hits++;
      }
    } else if (e.type === "decision_made") {
      s.decisions++;
      if (!e.usedAi) s.decisionsNoAi++;
    } else if (e.type === "deadlock_broken") s.deadlocksBroken++;
  }
  if (sealed && from < sealed.through) {
    const first = dayKey(from);
    const end = Math.min(to, sealed.through);
    for (const [k, n] of Object.entries(sealed.all.days)) {
      if (k < first || parseDay(k) >= end) continue;
      if (n.tasksDone + n.decisions > 0) days.add(k);
      s.tasksDone += n.tasksDone;
      s.onTime.hits += n.onTime;
      s.onTime.total += n.deadlineDone;
      s.noDeadlineDone += n.tasksDone - n.deadlineDone;
      s.decisions += n.decisions;
      s.decisionsNoAi += n.ownDecisions;
      s.deadlocksBroken += n.deadlocksBroken;
    }
  }
  s.activeDays = days.size;
  return s;
};

/** Average resource levels during waking hours (8:00–22:00) on days with logged items, and how many such days. */
export const averageLevels = (
  input: ResourceInputs,
  from: number,
  to: number,
): { levels: Record<ResourceKey, number>; days: number } | null => {
  const sum: Record<ResourceKey, number> = { focus: 0, energy: 0, hydration: 0 };
  let n = 0;
  let days = 0;
  for (let day = startOfLocalDay(from); day < to; day = addDays(day, 1)) {
    const logged = input.entries.some((e) => {
      const t = Date.parse(e.at);
      return t >= day && t < addDays(day, 1);
    });
    if (!logged) continue;
    days++;
    for (let h = 8; h <= 22; h++) {
      const t = day + h * 3_600_000;
      if (t >= to) break;
      const l = levelsAt(input, t);
      for (const k of RESOURCE_KEYS) sum[k] += l[k];
      n++;
    }
  }
  if (!n) return null;
  return {
    levels: { focus: Math.round(sum.focus / n), energy: Math.round(sum.energy / n), hydration: Math.round(sum.hydration / n) },
    days,
  };
};

// ---------------------------------------------------------------------------
// Personal records
// ---------------------------------------------------------------------------

export type RecordKind = "tasksInDay" | "noAiInDay";

export interface PersonalRecord {
  kind: RecordKind;
  day: string;
  value: number;
  previousBest: number;
}

/** Records need a real history behind them, and a value worth celebrating. */
export const RECORD_RULES = { minValue: 3, minPriorDays: 3 } as const;

/** Records set on `day` that beat every earlier day (in `events`, and in sealed months). */
export const recordsOn = (events: readonly MiosEvent[], day: string, sealed?: SealedPart | null): PersonalRecord[] => {
  const perDay = new Map<string, Record<RecordKind, number>>();
  for (const e of events) {
    if (isCountOnly(e)) continue;
    const k = dayKey(Date.parse(e.at));
    const c = perDay.get(k) ?? { tasksInDay: 0, noAiInDay: 0 };
    if (e.type === "task_completed") c.tasksInDay++;
    if (e.type === "decision_made" && !e.usedAi) c.noAiInDay++;
    perDay.set(k, c);
  }
  const today = perDay.get(day);
  const prior = [...perDay.entries()].filter(([k]) => k < day);
  const sealedDays = Object.entries(sealed?.all.days ?? {}).filter(([k, n]) => k < day && n.events > 0 && !perDay.has(k));
  if (!today || prior.length + sealedDays.length < RECORD_RULES.minPriorDays) return [];
  const sealedBest: Record<RecordKind, number> = {
    tasksInDay: Math.max(0, ...sealedDays.map(([, n]) => n.tasksDone)),
    noAiInDay: Math.max(0, ...sealedDays.map(([, n]) => n.ownDecisions)),
  };
  return (["noAiInDay", "tasksInDay"] as const).flatMap((kind) => {
    const previousBest = Math.max(sealedBest[kind], ...prior.map(([, c]) => c[kind]));
    const value = today[kind];
    return value >= RECORD_RULES.minValue && value > previousBest ? [{ kind, day, value, previousBest }] : [];
  });
};

// ---------------------------------------------------------------------------
// When is a stats drop due? (D2)
// ---------------------------------------------------------------------------

export type RewardKind = "milestone" | "weekly" | "monthly";

export interface DueReward {
  /** Stable id; once celebrated it never shows again. */
  key: string;
  kind: RewardKind;
  /** The fact being celebrated, e.g. "7 days in a row". */
  headline: string;
  from: number;
  to: number;
  milestone?: { type: "stage"; stage: Stage } | { type: "streak"; days: number } | { type: "record"; record: PersonalRecord };
}

/**
 * Milestones (stage-ups, streak marks, personal records), then the last
 * finished week and month. Never per task. A wrap is only offered for a
 * period with real activity, so there is always something true to say.
 */
export const dueRewards = (
  events: readonly MiosEvent[],
  now: number,
  celebrated: Readonly<Record<string, unknown>>,
  sealed?: SealedPart | null,
): DueReward[] => {
  const out: DueReward[] = [];
  const last7 = { from: addDays(startOfLocalDay(now), -6), to: now };

  const stageUps = [
    ...(sealed?.all.moments ?? []).flatMap((m) => (m.kind === "stage" && m.auto ? [{ at: m.at, to: m.to }] : [])),
    ...events.flatMap((e) => (e.type === "stage_changed" && e.reason === "auto" ? [{ at: e.at, to: e.to }] : [])),
  ];
  for (const e of stageUps) {
    const key = `stage:${e.at}`;
    if (!celebrated[key]) out.push({ key, kind: "milestone", headline: `You reached ${e.to} stage`, ...last7, milestone: { type: "stage", stage: e.to } });
  }

  const streak = streakWith(events, now, sealed);
  const mark = [...STREAK_MARKS].reverse().find((m) => streak.current >= m);
  if (mark && streak.runStart) {
    const key = `streak:${streak.runStart}:${mark}`;
    if (!celebrated[key]) out.push({ key, kind: "milestone", headline: `${mark} days in a row`, ...last7, milestone: { type: "streak", days: mark } });
  }

  for (const record of recordsOn(events, dayKey(now), sealed)) {
    const key = `record:${record.kind}:${record.day}`;
    if (!celebrated[key]) {
      const headline =
        record.kind === "noAiInDay"
          ? `New record: ${record.value} decisions without AI in one day`
          : `New record: ${record.value} tasks done in one day`;
      out.push({ key, kind: "milestone", headline, ...last7, milestone: { type: "record", record } });
    }
  }

  const thisWeek = weekStart(now);
  const lastWeek = addDays(thisWeek, -7);
  const weekKey = `week:${dayKey(lastWeek)}`;
  if (!celebrated[weekKey] && periodStats(events, lastWeek, thisWeek, sealed).activeDays > 0) {
    out.push({ key: weekKey, kind: "weekly", headline: "Your week", from: lastWeek, to: thisWeek });
  }

  const thisMonth = monthStart(now);
  const lastMonthDate = new Date(thisMonth);
  lastMonthDate.setMonth(lastMonthDate.getMonth() - 1);
  const lastMonth = lastMonthDate.getTime();
  const monthKey = `month:${dayKey(lastMonth).slice(0, 7)}`;
  if (!celebrated[monthKey] && periodStats(events, lastMonth, thisMonth, sealed).activeDays > 0) {
    out.push({ key: monthKey, kind: "monthly", headline: "Your month", from: lastMonth, to: thisMonth });
  }

  return out;
};
