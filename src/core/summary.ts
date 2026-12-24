import { addLocalDays, startOfLocalDay } from "./activity";
import { isCountOnly, type MiosEvent } from "./events";
import type { DailyMed } from "./meds";
import { TASK_MODES } from "./modes";
import type { ResourceEntry, ResourceItem } from "./resources";
import { activeDays, dayKey, NO_STREAK, walkStreak, weekStart, type StreakCarry } from "./rewards";
import { runningSpans } from "./runningTime";
import type { Stage, Task, TaskModeId } from "./types";

/**
 * History in chunks: the summary of a sealed period (a month). Numbers that
 * add up exactly when periods are merged, the state that carries on into the
 * next period (streak, stage counts, bests, firsts), and the moments worth
 * looking back on. Pure, and nothing in it names a task or a medicine.
 */

export const SUMMARY_VERSION = 1;

const HOUR_MS = 3_600_000;
const MODE_IDS = TASK_MODES.map((m) => m.id);

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/** One day's numbers (or a period's, added up). Every field adds up across days. */
export interface DayNumbers {
  /** Minutes Running per mode. */
  running: Record<TaskModeId, number>;
  tasksDone: number;
  doneByMode: Record<TaskModeId, number>;
  /** Finished tasks with a deadline, and how many of them on time. */
  deadlineDone: number;
  onTime: number;
  decisions: number;
  ownDecisions: number;
  suggestions: number;
  overridden: number;
  popups: number;
  popupsAnswered: number;
  aiUses: number;
  ownWork: number;
  deadlocksBroken: number;
  /** Finished tasks with a guess, and how many landed within 20%. */
  guesses: number;
  closeGuesses: number;
  medOnTime: number;
  medLate: number;
  medDismissed: number;
  sleepHours: number;
  /** Anything logged at all (records need days with history behind them). */
  events: number;
}

const modes = (): Record<TaskModeId, number> => Object.fromEntries(MODE_IDS.map((m) => [m, 0])) as Record<TaskModeId, number>;

export const emptyDay = (): DayNumbers => ({
  running: modes(),
  tasksDone: 0,
  doneByMode: modes(),
  deadlineDone: 0,
  onTime: 0,
  decisions: 0,
  ownDecisions: 0,
  suggestions: 0,
  overridden: 0,
  popups: 0,
  popupsAnswered: 0,
  aiUses: 0,
  ownWork: 0,
  deadlocksBroken: 0,
  guesses: 0,
  closeGuesses: 0,
  medOnTime: 0,
  medLate: 0,
  medDismissed: 0,
  sleepHours: 0,
  events: 0,
});

/** `a` plus `b`, field by field. */
export const addNumbers = (a: DayNumbers, b: DayNumbers): DayNumbers => {
  const out = emptyDay();
  for (const k of Object.keys(out) as (keyof DayNumbers)[]) {
    if (k === "running" || k === "doneByMode") for (const m of MODE_IDS) out[k][m] = a[k][m] + b[k][m];
    else out[k] = (a[k] as number) + (b[k] as number);
  }
  return out;
};

/** A scheduled dose an hour or more after its time counts as late (as in the medicine habits). */
const LATE_MINUTES = 60;
/** A guess is close when the actual time is within 20% of it. */
const CLOSE_GUESS = 0.2;

// ---------------------------------------------------------------------------
// The summary
// ---------------------------------------------------------------------------

/** What the stage-up check counts at a stage, since the stage was last entered. */
export interface StageCount {
  /** When the stage was last entered; null when it's been the stage since the start. */
  enteredAt: string | null;
  tasksDone: number;
  suggestions: number;
  overridden: number;
  decisions: number;
  ownDecisions: number;
  /** Deadline tasks the person chose themselves, and how many on time. */
  ownDeadline: number;
  ownOnTime: number;
}

export type HabitId = "ownDecisions" | "thinkFirst" | "closeGuesses" | "onTime" | "dosesOnTime";
export type FirstKind = "ownDecision" | "override" | "thinkFirst" | "closeGuess" | "ownSummary" | "ownSteps" | "ownReview" | "perfectDoseWeek" | "deadlockBroken";
export type BestKind = "ownDecisionWeek" | "closeGuessWeek" | "streak" | "doseRun";

/** A moment worth looking back on: a date and a few numbers, never a name. */
export type Moment =
  | { kind: "stage"; day: string; at: string; from: Stage; to: Stage; auto: boolean }
  | { kind: "streakBroke"; day: string; length: number }
  | { kind: "week"; which: "best" | "worst"; week: string; tasksDone: number; ownDecisionPct: number | null }
  | { kind: "med"; day: string; change: "added" | "paused" | "stopped" }
  | { kind: "longTask"; day: string; estimate: number; actual: number }
  | { kind: "first"; first: FirstKind; day: string }
  | { kind: "best"; best: BestKind; day: string; value: number; previous: number }
  | { kind: "turn"; habit: HabitId; week: string; before: number; after: number }
  | { kind: "away"; day: string; days: number }
  | { kind: "back"; day: string; daysToUsual: number };

export interface Patterns {
  /** Tasks finished by hour of the day (0–23). */
  doneByHour: number[];
  /** Tasks finished by weekday (0 = Monday). */
  doneByWeekday: number[];
  /** Bedtimes in minutes after noon: how many, their sum and sum of squares (for how regular they are). */
  bedtime: { n: number; sum: number; sumSq: number };
}

export interface PeriodSummary {
  version: typeof SUMMARY_VERSION;
  /** First and last day covered, "YYYY-MM-DD". */
  from: string;
  to: string;
  /** Each day with anything in it. */
  days: Record<string, DayNumbers>;
  totals: DayNumbers;
  /** Actual over guessed time for each finished task with a guess, in finishing order (3 decimals). */
  guessRatios: number[];
  /** Sum of |actual − guess| / guess, for the mean error. */
  guessErrorSum: number;
  patterns: Patterns;
  /** Carried on: where things stand at the end of `to`. */
  streak: StreakCarry;
  stages: Partial<Record<Stage, StageCount>>;
  firsts: Partial<Record<FirstKind, string>>;
  bests: Partial<Record<BestKind, { value: number; day: string }>>;
  /** On-time scheduled doses in a row, running into the next period. */
  doseRun: number;
  moments: Moment[];
  /**
   * One or two sentences on what the numbers alone don't say, written by the
   * AI from the numbers when the month was sealed, and only when it stood
   * out (see needsConclusion). For MiOS's own reading of history.
   */
  conclusion?: string;
}

export interface SummaryInput {
  /** Local midnight of the first day, and of the day after the last. */
  from: number;
  to: number;
  /** At least the period's events; earlier ones are fine (needed for a run that crossed into it). */
  events: readonly MiosEvent[];
  /** Tasks, current and finished; those finished in the period give guesses and long tasks. */
  tasks: readonly Task[];
  modeOf: (taskId: string) => TaskModeId | undefined;
  /** Sleep logs, when there still are some for the period. */
  entries?: readonly ResourceEntry[];
  items?: ReadonlyMap<string, ResourceItem>;
  meds?: readonly DailyMed[];
  /** When MiOS was first used: the stage-up check doesn't count anything earlier (imported data can be). */
  startedAt?: string;
  /** Earlier summaries, oldest first: the last carries the state on; their days give the weeks before. */
  before?: readonly PeriodSummary[];
}

const within = (t: number, from: number, to: number) => t >= from && t < to;
const round3 = (x: number) => Math.round(x * 1000) / 1000;
const pct = (hits: number, total: number) => (total ? Math.round((hits / total) * 100) : null);

/** Bedtime as minutes after noon (an early-morning bedtime counts as late night). */
const bedMinutes = (entry: ResourceEntry): number => {
  const bed = new Date(Date.parse(entry.at) - (entry.hours ?? 0) * HOUR_MS);
  const m = bed.getHours() * 60 + bed.getMinutes();
  return (m < 12 * 60 ? m + 24 * 60 : m) - 12 * 60;
};

const emptyStage = (enteredAt: string | null): StageCount => ({
  enteredAt,
  tasksDone: 0,
  suggestions: 0,
  overridden: 0,
  decisions: 0,
  ownDecisions: 0,
  ownDeadline: 0,
  ownOnTime: 0,
});

/** Build the summary of one period from its data and the summaries before it. */
export const summarize = (input: SummaryInput): PeriodSummary => {
  const { from, to } = input;
  const prior = input.before?.at(-1);
  const days: Record<string, DayNumbers> = {};
  const day = (t: number) => (days[dayKey(t)] ??= emptyDay());
  const moments: Moment[] = [];
  const firsts: Partial<Record<FirstKind, string>> = { ...prior?.firsts };
  const first = (kind: FirstKind, t: number) => {
    if (firsts[kind]) return;
    firsts[kind] = dayKey(t);
    moments.push({ kind: "first", first: kind, day: dayKey(t) });
  };

  // Running time, per day and mode, clipped to the period.
  for (const s of runningSpans(input.events, to)) {
    const mode = input.modeOf(s.taskId);
    if (!mode) continue;
    for (let d = startOfLocalDay(Math.max(s.start, from)); d < Math.min(s.end, to); d = addLocalDays(d, 1)) {
      const overlap = Math.min(s.end, addLocalDays(d, 1), to) - Math.max(s.start, d, from);
      if (overlap > 0) day(d).running[mode] += overlap / 60_000;
    }
  }

  // Events: the day's numbers, stage counts, firsts, and on-time dose runs.
  const stages: Partial<Record<Stage, StageCount>> = Object.fromEntries(Object.entries(prior?.stages ?? {}).map(([k, v]) => [k, { ...v }]));
  const stageOf = (s: Stage) => (stages[s] ??= emptyStage(null));
  const patterns: Patterns = { doneByHour: Array(24).fill(0), doneByWeekday: Array(7).fill(0), bedtime: { n: 0, sum: 0, sumSq: 0 } };
  let doseRun = prior?.doseRun ?? 0;
  let bestDoseRun = prior?.bests.doseRun?.value ?? 0;
  let bestDoseRunDay: string | null = null;
  for (const e of input.events) {
    const t = Date.parse(e.at);
    if (!within(t, from, to) || isCountOnly(e)) continue;
    const n = day(t);
    n.events++;
    // Like the stage-up check: counts start when the stage was entered, or when MiOS was first used.
    const st = stageOf(e.stage);
    const sc = st.enteredAt === null && input.startedAt && e.at < input.startedAt ? emptyStage(null) : st;
    switch (e.type) {
      case "task_completed": {
        n.tasksDone++;
        sc.tasksDone++;
        const mode = input.modeOf(e.taskId);
        if (mode) n.doneByMode[mode]++;
        if (e.onTime !== null) {
          n.deadlineDone++;
          if (e.onTime) n.onTime++;
          if (e.ownChoice) {
            sc.ownDeadline++;
            if (e.onTime) sc.ownOnTime++;
          }
        }
        const d = new Date(t);
        patterns.doneByHour[d.getHours()]++;
        patterns.doneByWeekday[(d.getDay() + 6) % 7]++;
        break;
      }
      case "decision_made":
        n.decisions++;
        sc.decisions++;
        if (!e.usedAi) {
          n.ownDecisions++;
          sc.ownDecisions++;
          first("ownDecision", t);
        }
        break;
      case "ai_suggestion":
        n.suggestions++;
        sc.suggestions++;
        if (e.outcome === "overridden") {
          n.overridden++;
          sc.overridden++;
          first("override", t);
        }
        break;
      case "popup_question":
        n.popups++;
        if (e.outcome === "answered") {
          n.popupsAnswered++;
          first("thinkFirst", t);
        }
        break;
      case "ai_used":
        n.aiUses++;
        break;
      case "own_work":
        n.ownWork++;
        first(({ summary: "ownSummary", steps: "ownSteps", review: "ownReview" } as const)[e.kind], t);
        break;
      case "deadlock_broken":
        n.deadlocksBroken++;
        first("deadlockBroken", t);
        break;
      case "med_logged":
        if (!e.scheduled) break;
        if (e.lateMinutes !== null && e.lateMinutes >= LATE_MINUTES) {
          n.medLate++;
          doseRun = 0;
        } else {
          n.medOnTime++;
          doseRun++;
          if (doseRun > bestDoseRun) {
            bestDoseRun = doseRun;
            bestDoseRunDay = dayKey(t);
          }
        }
        break;
      case "med_dismissed":
        n.medDismissed++;
        doseRun = 0;
        break;
      case "stage_changed":
        // Progress at a stage starts fresh each time it's entered.
        stages[e.to] = emptyStage(e.at);
        moments.push({ kind: "stage", day: dayKey(t), at: e.at, from: e.from, to: e.to, auto: e.reason === "auto" });
        break;
    }
  }

  // Finished tasks: guesses, and unusually long ones.
  const guessRatios: number[] = [];
  let guessErrorSum = 0;
  const finished = input.tasks
    .filter((t) => t.state === "done" && t.completedAt && within(Date.parse(t.completedAt), from, to))
    .sort((a, b) => a.completedAt!.localeCompare(b.completedAt!));
  for (const t of finished) {
    if (!t.estimateMinutes || t.actualMinutes <= 0) continue;
    const at = Date.parse(t.completedAt!);
    const n = day(at);
    const ratio = t.actualMinutes / t.estimateMinutes;
    n.guesses++;
    guessRatios.push(round3(ratio));
    guessErrorSum += Math.abs(t.actualMinutes - t.estimateMinutes) / t.estimateMinutes;
    if (Math.abs(ratio - 1) <= CLOSE_GUESS) {
      n.closeGuesses++;
      first("closeGuess", at);
    }
    if (ratio >= LONG_TASK_RATIO) moments.push({ kind: "longTask", day: dayKey(at), estimate: t.estimateMinutes, actual: Math.round(t.actualMinutes) });
  }

  // Sleep, from the logs still kept.
  for (const e of input.entries ?? []) {
    if (input.items?.get(e.itemId)?.kind !== "sleep" || !e.hours) continue;
    const t = Date.parse(e.at);
    if (!within(t, from, to)) continue;
    day(t).sleepHours += e.hours;
    const b = bedMinutes(e);
    patterns.bedtime.n++;
    patterns.bedtime.sum += b;
    patterns.bedtime.sumSq += b * b;
  }

  // Medicines added, paused or stopped (which one is never kept).
  for (const m of input.meds ?? []) {
    for (const [at, change] of [
      [m.createdAt, "added"],
      [m.pausedAt, "paused"],
      [m.removedAt, "stopped"],
    ] as const) {
      if (at && within(Date.parse(at), from, to)) moments.push({ kind: "med", day: dayKey(Date.parse(at)), change });
    }
  }

  // Round minutes once, after adding up.
  for (const n of Object.values(days)) for (const m of MODE_IDS) n.running[m] = Math.round(n.running[m]);
  for (const k of Object.keys(days)) if (isEmptyDay(days[k])) delete days[k];

  // Streak: carried on from the period before.
  const walk = walkStreak(activeDays(input.events.filter((e) => within(Date.parse(e.at), from, to))), from, addLocalDays(to, -1), "", prior?.streak ?? NO_STREAK);
  for (const b of walk.broke) if (b.length >= MIN_BROKEN_STREAK) moments.push({ kind: "streakBroke", day: b.day, length: b.length });

  // Bests carried on, and beaten in this period.
  const bests: PeriodSummary["bests"] = { ...prior?.bests };
  const beat = (best: BestKind, value: number, dayOf: string | null, min = 1) => {
    const previous = bests[best]?.value ?? 0;
    if (dayOf && value > previous && value >= min) {
      bests[best] = { value, day: dayOf };
      moments.push({ kind: "best", best, day: dayOf, value, previous });
    }
  };
  // A streak is a best once it ends (one still going is the carried streak), on its last day.
  for (const b of walk.broke) beat("streak", b.length, dayKey(addLocalDays(parseDay(b.day), -1)), MIN_BROKEN_STREAK);
  beat("doseRun", bestDoseRun, bestDoseRunDay, MIN_ACTIVITY);

  const totals = Object.values(days).reduce(addNumbers, emptyDay());
  const summary: PeriodSummary = {
    version: SUMMARY_VERSION,
    from: dayKey(from),
    to: dayKey(addLocalDays(to, -1)),
    days,
    totals,
    guessRatios,
    guessErrorSum: round3(guessErrorSum),
    patterns,
    streak: walk.carry,
    stages,
    firsts,
    bests,
    doseRun,
    moments,
  };

  // Weeks: habits turning, best and worst week, first perfect dose week, days away and back.
  weekMoments(summary, input.before ?? [], beat, first);
  summary.moments.sort((a, b) => momentDay(a).localeCompare(momentDay(b)));
  return summary;
};

const isEmptyDay = (n: DayNumbers): boolean =>
  Object.entries(n).every(([k, v]) => (k === "running" || k === "doneByMode" ? Object.values(v as Record<string, number>).every((x) => !x) : !v));

export const momentDay = (m: Moment): string => ("week" in m ? m.week : m.day);

// ---------------------------------------------------------------------------
// Habits, week by week
// ---------------------------------------------------------------------------

/** A habit counts as turning when a week is this many points off its 4-week average. */
export const TURN_POINTS = 20;
/** Weeks with less activity than this (decisions, guesses, doses…) don't count. */
export const MIN_ACTIVITY = 5;
/** An unusually long task: this many times its guess or more. */
export const LONG_TASK_RATIO = 5;
/** Days with nothing done before it counts as time away. */
export const AWAY_DAYS = 3;
/** Streaks shorter than this aren't worth a moment when they break. */
const MIN_BROKEN_STREAK = 3;

/** Each habit's hits and total from a day's (or week's) numbers. */
export const HABITS: Record<HabitId, (n: DayNumbers) => { hits: number; total: number }> = {
  ownDecisions: (n) => ({ hits: n.ownDecisions, total: n.decisions }),
  thinkFirst: (n) => ({ hits: n.popupsAnswered, total: n.popups }),
  closeGuesses: (n) => ({ hits: n.closeGuesses, total: n.guesses }),
  onTime: (n) => ({ hits: n.onTime, total: n.deadlineDone }),
  dosesOnTime: (n) => ({ hits: n.medOnTime, total: n.medOnTime + n.medLate + n.medDismissed }),
};

interface Week {
  /** Monday, "YYYY-MM-DD". */
  start: string;
  /** Sunday, "YYYY-MM-DD". */
  end: string;
  numbers: DayNumbers;
  activeDays: number;
}

/** Monday-to-Sunday weeks over the given days, oldest first. */
const weeksOf = (days: Record<string, DayNumbers>, from: number, to: number): Week[] => {
  const out: Week[] = [];
  for (let w = weekStart(from); w < to; w = addLocalDays(w, 7)) {
    let numbers = emptyDay();
    let active = 0;
    for (let i = 0; i < 7; i++) {
      const n = days[dayKey(addLocalDays(w, i))];
      if (!n) continue;
      numbers = addNumbers(numbers, n);
      if (n.tasksDone + n.decisions > 0) active++;
    }
    out.push({ start: dayKey(w), end: dayKey(addLocalDays(w, 6)), numbers, activeDays: active });
  }
  return out;
};

const parseDay = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
};

/**
 * Moments that need whole weeks. A week belongs to the period its Sunday
 * falls in, and the four weeks before it (from earlier summaries too) are
 * what it's compared with.
 */
const weekMoments = (
  s: PeriodSummary,
  before: readonly PeriodSummary[],
  beat: (best: BestKind, value: number, day: string | null, min?: number) => void,
  first: (kind: FirstKind, t: number) => void,
) => {
  const all: Record<string, DayNumbers> = {};
  for (const b of before) Object.assign(all, b.days);
  Object.assign(all, s.days);
  const from = parseDay(s.from);
  const to = addLocalDays(parseDay(s.to), 1);
  const weeks = weeksOf(all, addLocalDays(from, -35), to);
  const mine = weeks.filter((w) => w.end >= s.from && w.end <= s.to);

  for (const w of mine) {
    const i = weeks.indexOf(w);
    const previous = weeks.slice(Math.max(0, i - 4), i);
    for (const habit of Object.keys(HABITS) as HabitId[]) {
      const now = HABITS[habit](w.numbers);
      if (now.total < MIN_ACTIVITY) continue;
      const counted = previous.map((p) => HABITS[habit](p.numbers)).filter((h) => h.total >= MIN_ACTIVITY);
      // Two counted weeks at least, so one odd week isn't the baseline.
      if (counted.length < 2) continue;
      const before = Math.round(counted.reduce((a, h) => a + (h.hits / h.total) * 100, 0) / counted.length);
      const after = pct(now.hits, now.total)!;
      if (Math.abs(after - before) >= TURN_POINTS) s.moments.push({ kind: "turn", habit, week: w.start, before, after });
    }
    const own = HABITS.ownDecisions(w.numbers);
    if (own.total >= MIN_ACTIVITY) beat("ownDecisionWeek", pct(own.hits, own.total)!, w.start, 1);
    const guesses = HABITS.closeGuesses(w.numbers);
    if (guesses.total >= MIN_ACTIVITY) beat("closeGuessWeek", pct(guesses.hits, guesses.total)!, w.start, 1);
    const doses = HABITS.dosesOnTime(w.numbers);
    if (doses.total > 0 && doses.hits === doses.total) first("perfectDoseWeek", parseDay(w.end));
  }

  // Best and worst week of the period, among weeks with something done.
  const done = mine.filter((w) => w.activeDays > 0);
  if (done.length >= 2) {
    const by = [...done].sort((a, b) => b.numbers.tasksDone - a.numbers.tasksDone || a.start.localeCompare(b.start));
    for (const [which, w] of [
      ["best", by[0]],
      ["worst", by.at(-1)!],
    ] as const) {
      if (which === "worst" && w === by[0]) continue;
      s.moments.push({ kind: "week", which, week: w.start, tasksDone: w.numbers.tasksDone, ownDecisionPct: pct(w.numbers.ownDecisions, w.numbers.decisions) });
    }
  }

  // Time away (AWAY_DAYS or more with nothing done), and how long getting back to the usual took.
  const active = (k: string) => {
    const n = all[k];
    return !!n && n.tasksDone + n.decisions > 0;
  };
  let gap = 0;
  for (let d = addLocalDays(from, -35); d < to; d = addLocalDays(d, 1)) {
    const key = dayKey(d);
    if (!active(key)) {
      gap++;
      continue;
    }
    const wasAway = gap >= AWAY_DAYS && hadActivityBefore(all, addLocalDays(d, -gap));
    gap = 0;
    if (!wasAway || key < s.from) continue;
    const awayFrom = dayKey(addLocalDays(d, -awayLength(all, d)));
    s.moments.push({ kind: "away", day: awayFrom, days: awayLength(all, d) });
    // The usual: active days per week in the 4 weeks before the time away.
    const start = parseDay(awayFrom);
    let usualDays = 0;
    for (let i = 1; i <= 28; i++) if (active(dayKey(addLocalDays(start, -i)))) usualDays++;
    const usual = Math.max(1, Math.floor(usualDays / 4));
    for (let e = d; e < to; e = addLocalDays(e, 1)) {
      let inWeek = 0;
      for (let i = 0; i < 7; i++) if (active(dayKey(addLocalDays(e, -i)))) inWeek++;
      if (inWeek >= usual) {
        s.moments.push({ kind: "back", day: key, daysToUsual: Math.round((e - d) / 86_400_000) + 1 });
        break;
      }
    }
  }
};

/** Whether anything was done before `t` (time away needs something to be away from). */
const hadActivityBefore = (days: Record<string, DayNumbers>, t: number): boolean => {
  const key = dayKey(t);
  return Object.entries(days).some(([k, n]) => k < key && n.tasksDone + n.decisions > 0);
};

/** Days with nothing done right before `t`. */
const awayLength = (days: Record<string, DayNumbers>, t: number): number => {
  let n = 0;
  for (let d = addLocalDays(t, -1); ; d = addLocalDays(d, -1)) {
    const day = days[dayKey(d)];
    if (day && day.tasksDone + day.decisions > 0) return n;
    n++;
    if (n > 366) return n;
  }
};

// ---------------------------------------------------------------------------
// Merging, and reading summaries back
// ---------------------------------------------------------------------------

/** Days of both, added up where both have the same day (a late addition to a sealed month). */
const mergeDays = (a: Record<string, DayNumbers>, b: Record<string, DayNumbers>): Record<string, DayNumbers> => {
  const out = { ...a };
  for (const [k, n] of Object.entries(b)) out[k] = out[k] ? addNumbers(out[k], n) : n;
  return out;
};

/**
 * Two summaries as one: `a` then `b`. Numbers add up; what's carried on
 * (streak, stage counts, firsts, bests) is `b`'s, since `b` was built on top
 * of `a`.
 */
export const mergeSummaries = (a: PeriodSummary, b: PeriodSummary): PeriodSummary => ({
  version: SUMMARY_VERSION,
  from: a.from < b.from ? a.from : b.from,
  to: a.to > b.to ? a.to : b.to,
  days: mergeDays(a.days, b.days),
  totals: addNumbers(a.totals, b.totals),
  guessRatios: [...a.guessRatios, ...b.guessRatios],
  guessErrorSum: round3(a.guessErrorSum + b.guessErrorSum),
  patterns: {
    doneByHour: a.patterns.doneByHour.map((v, i) => v + b.patterns.doneByHour[i]),
    doneByWeekday: a.patterns.doneByWeekday.map((v, i) => v + b.patterns.doneByWeekday[i]),
    bedtime: {
      n: a.patterns.bedtime.n + b.patterns.bedtime.n,
      sum: a.patterns.bedtime.sum + b.patterns.bedtime.sum,
      sumSq: a.patterns.bedtime.sumSq + b.patterns.bedtime.sumSq,
    },
  },
  streak: b.streak,
  stages: b.stages,
  firsts: b.firsts,
  bests: b.bests,
  doseRun: b.doseRun,
  moments: [...a.moments, ...b.moments],
});

/**
 * The summary of a late addition to a sealed month (seq 2, 3…): its numbers
 * add to the month's, while what's carried on (streak, stage counts, firsts,
 * bests) stays as the summaries before it left it, and it adds no moments.
 */
export const lateSummary = (numbers: PeriodSummary, carried: PeriodSummary): PeriodSummary => ({
  ...numbers,
  streak: carried.streak,
  stages: carried.stages,
  firsts: carried.firsts,
  bests: carried.bests,
  doseRun: carried.doseRun,
  moments: [],
});

/** How many weeks after a turn the habit stayed on its new side (at least halfway there), from the days known. */
export const weeksHeld = (turn: Extract<Moment, { kind: "turn" }>, days: Record<string, DayNumbers>): number => {
  const start = parseDay(turn.week);
  const up = turn.after > turn.before;
  const line = (turn.before + turn.after) / 2;
  let held = 0;
  for (let w = start; ; w = addLocalDays(w, 7)) {
    const [week] = weeksOf(days, w, addLocalDays(w, 1));
    const h = HABITS[turn.habit](week.numbers);
    if (h.total < MIN_ACTIVITY) return held;
    const v = (h.hits / h.total) * 100;
    if (up ? v < line : v > line) return held;
    held++;
    if (held > 520) return held;
  }
};

/** Pattern numbers for reading: guessing short or long, AI uses per task, how regular bedtime is. */
export const patternNumbers = (s: PeriodSummary) => {
  const ratios = [...s.guessRatios].sort((a, b) => a - b);
  const mid = Math.floor(ratios.length / 2);
  const { n, sum, sumSq } = s.patterns.bedtime;
  return {
    /** Median actual over guessed: above 1 means tasks take longer than guessed. */
    guessRatio: ratios.length ? (ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2) : null,
    meanGuessErrorPct: s.guessRatios.length ? Math.round((s.guessErrorSum / s.guessRatios.length) * 100) : null,
    aiUsesPerTask: s.totals.tasksDone ? round3(s.totals.aiUses / s.totals.tasksDone) : null,
    /** Typical distance of a bedtime from the average, in minutes. */
    bedtimeSpread: n >= 2 ? Math.round(Math.sqrt(Math.max(0, sumSq / n - (sum / n) ** 2))) : null,
  };
};

/** The habit rates of a period, in percent (null with too little activity). */
export const habitRates = (s: PeriodSummary): Record<HabitId, number | null> =>
  Object.fromEntries(
    (Object.keys(HABITS) as HabitId[]).map((h) => {
      const { hits, total } = HABITS[h](s.totals);
      return [h, total >= MIN_ACTIVITY ? pct(hits, total) : null];
    }),
  ) as Record<HabitId, number | null>;

/** Habits moving this many points from the period before count toward a written conclusion. */
export const CONCLUSION_POINTS = 10;

/**
 * Whether a sealed month gets a short AI-written conclusion: only when the
 * numbers alone don't tell the story (a turn, time away and back, a stage
 * change, or habits moving a lot or in opposite directions).
 */
export const needsConclusion = (s: PeriodSummary, previous?: PeriodSummary): boolean => {
  if (s.moments.some((m) => m.kind === "turn" || m.kind === "away" || m.kind === "back" || m.kind === "stage")) return true;
  if (!previous) return false;
  const now = habitRates(s);
  const then = habitRates(previous);
  const moves = (Object.keys(HABITS) as HabitId[])
    .map((h) => (now[h] === null || then[h] === null ? 0 : now[h]! - then[h]!))
    .filter((d) => Math.abs(d) >= CONCLUSION_POINTS);
  return moves.length >= 2 || (moves.some((d) => d > 0) && moves.some((d) => d < 0));
};

/** Moments sent with a month's numbers, at most. */
const CONCLUSION_MOMENTS = 30;

/**
 * What the AI is given to write a month's conclusion: numbers, dates and
 * moments only. Summaries never hold task text or medicine names, and this
 * passes on only counts, percentages and dates.
 */
export interface ConclusionNumbers {
  /** "YYYY-MM". */
  month: string;
  activeDays: number;
  totals: {
    tasksDone: number;
    runningMinutes: Record<TaskModeId, number>;
    decisions: number;
    ownDecisions: number;
    aiUses: number;
    aiSuggestions: number;
    aiOverridden: number;
    thinkFirstQuestions: number;
    thinkFirstAnswered: number;
    guesses: number;
    guessesWithin20Pct: number;
    deadlineTasks: number;
    onTime: number;
    dosesOnTime: number;
    dosesLate: number;
    dosesDismissed: number;
    sleepHours: number;
  };
  /** Percentages (null: too little to count). */
  habits: Record<HabitId, number | null>;
  /** The month before's, when there is one. */
  previousHabits: Record<HabitId, number | null> | null;
  /** Days in a row at the month's end, and the longest so far. */
  streak: { days: number; longest: number };
  moments: Moment[];
}

export const conclusionNumbers = (month: string, s: PeriodSummary, previous?: PeriodSummary): ConclusionNumbers => {
  const n = s.totals;
  return {
    month,
    activeDays: Object.values(s.days).filter((d) => d.events > 0).length,
    totals: {
      tasksDone: n.tasksDone,
      runningMinutes: Object.fromEntries(Object.entries(n.running).map(([m, v]) => [m, Math.round(v)])) as Record<TaskModeId, number>,
      decisions: n.decisions,
      ownDecisions: n.ownDecisions,
      aiUses: n.aiUses,
      aiSuggestions: n.suggestions,
      aiOverridden: n.overridden,
      thinkFirstQuestions: n.popups,
      thinkFirstAnswered: n.popupsAnswered,
      guesses: n.guesses,
      guessesWithin20Pct: n.closeGuesses,
      deadlineTasks: n.deadlineDone,
      onTime: n.onTime,
      dosesOnTime: n.medOnTime,
      dosesLate: n.medLate,
      dosesDismissed: n.medDismissed,
      sleepHours: Math.round(n.sleepHours * 10) / 10,
    },
    habits: habitRates(s),
    previousHabits: previous ? habitRates(previous) : null,
    streak: { days: s.streak.current, longest: s.streak.longest },
    moments: s.moments.slice(0, CONCLUSION_MOMENTS),
  };
};
