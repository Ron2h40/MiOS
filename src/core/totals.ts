import type { MiosEvent } from "./events";
import { runningSpans } from "./runningTime";

/**
 * Weekly totals over everyone, for the success metrics. Pure: it takes each
 * person's sign-up time and activity log, and gives back one row of numbers
 * per week, with nothing in it that says who they came from.
 *
 * Any number based on fewer than MIN_PEOPLE people is hidden, since a total
 * over one or two people is still about them.
 */

export const MIN_PEOPLE = 5;
export const HIDDEN = "<5 people";
/** One time zone for everyone's days and weeks. Weeks start on Monday. */
export const TOTALS_ZONE = "America/Los_Angeles";
/** A guess is close when the actual time is within 20% of it. */
const CLOSE_GUESS = 0.2;

export interface Person {
  /** When the account was made, in ms. */
  createdAt: number;
  /** Their activity log, oldest first. */
  events: readonly MiosEvent[];
}

const dateIn = new Intl.DateTimeFormat("en-CA", { timeZone: TOTALS_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** Days since 1970-01-01, by the date in TOTALS_ZONE. */
export const dayNumber = (ms: number): number => Date.parse(`${dateIn.format(ms)}T00:00:00Z`) / 86_400_000;
/** Weeks since the one 1970-01-01 (a Thursday) was in. */
export const weekOfDay = (day: number): number => Math.floor((day + 3) / 7);
export const weekNumber = (ms: number): number => weekOfDay(dayNumber(ms));
const mondayOf = (week: number): number => week * 7 - 3;
/** The Monday a week starts on, "YYYY-MM-DD". */
export const weekLabel = (week: number): string => new Date(mondayOf(week) * 86_400_000).toISOString().slice(0, 10);

/** Logged by MiOS on its own when it opens (a repeat's or calendar's daily copy, an automatic stage-up): not something the person did. */
const isAutomatic = (e: MiosEvent): boolean =>
  e.type === "repeat_replaced" ||
  (e.type === "stage_changed" && e.reason === "auto") ||
  (e.type === "task_created" && /^(repeat|calendar)-/.test(e.taskId));

const COUNTS = [
  "added", "started", "finished", "deadline", "onTime", "byHand", "withAi",
  "food", "drink", "sleep", "other", "aiUses", "decisions", "own", "guesses", "close", "stageUps",
] as const;
type Count = (typeof COUNTS)[number];
type Week = Record<Count, number> & { days: Set<number> };

const emptyWeek = (): Week => ({ ...(Object.fromEntries(COUNTS.map((c) => [c, 0])) as Record<Count, number>), days: new Set() });

/** One person's weeks, by week number. */
const weeksOf = (p: Person): Map<number, Week> => {
  const weeks = new Map<number, Week>();
  const at = (ms: number) => {
    const w = weekNumber(ms);
    let week = weeks.get(w);
    if (!week) weeks.set(w, (week = emptyWeek()));
    return week;
  };
  const guess = new Map<string, number>();
  const done = new Map<string, { at: number; guess?: number }>();
  for (const e of p.events) {
    const t = Date.parse(e.at);
    const w = at(t);
    if (e.type === "stage_changed" && e.reason === "auto") w.stageUps++;
    if (isAutomatic(e)) continue;
    w.days.add(dayNumber(t));
    switch (e.type) {
      case "task_created":
        w.added++;
        break;
      case "task_state_changed":
        if (e.to === "running") w.started++;
        break;
      case "task_completed":
        w.finished++;
        if (e.onTime !== null) {
          w.deadline++;
          if (e.onTime) w.onTime++;
        }
        done.set(e.taskId, { at: t, guess: guess.get(e.taskId) });
        break;
      case "time_guess":
        guess.set(e.taskId, e.minutes);
        break;
      case "task_scheduled":
        w.byHand++;
        break;
      case "ai_suggestion":
        if (e.feature === "schedule") w.withAi++;
        break;
      case "resource_logged":
        w[e.kind]++;
        break;
      case "ai_used":
        w.aiUses++;
        break;
      case "decision_made":
        w.decisions++;
        if (!e.usedAi) w.own++;
        break;
    }
  }
  // Close guesses: the time a finished task spent Running, against its last guess.
  const ran = new Map<string, number>();
  for (const s of runningSpans(p.events, 0)) {
    const d = done.get(s.taskId);
    if (d && s.start < d.at) ran.set(s.taskId, (ran.get(s.taskId) ?? 0) + (s.end - s.start) / 60_000);
  }
  for (const [id, d] of done) {
    const minutes = ran.get(id) ?? 0;
    if (!d.guess || minutes <= 0) continue;
    const w = at(d.at);
    w.guesses++;
    if (Math.abs(minutes - d.guess) / d.guess <= CLOSE_GUESS) w.close++;
  }
  return weeks;
};

/** The three weekly rates progress is judged by, as [hits, total]. */
const RATES: readonly (readonly [Count, Count])[] = [
  ["own", "decisions"],
  ["close", "guesses"],
  ["onTime", "deadline"],
];

/** Did any of the three rates go up? null when no rate has examples in both weeks. */
const progressed = (now: Week | undefined, before: Week | undefined): boolean | null => {
  if (!now || !before) return null;
  const both = RATES.filter(([, total]) => now[total] > 0 && before[total] > 0);
  return both.length ? both.some(([hit, total]) => now[hit] / now[total] > before[hit] / before[total]) : null;
};

export type Cell = string | number;

export const TOTALS_HEADER: readonly string[] = [
  "Week starting", "Status", "Accounts", "New accounts",
  "Came back in days 2-7", "Week-1 return %",
  "People active", "Active users (day 8 or later)",
  "People with progress to compare", "Progressing", "Progressing %", "Automatic stage-ups",
  "Tasks added", "Tasks started", "Tasks finished", "Deadline tasks finished", "On time", "On time %",
  "Scheduled by hand", "Scheduled with AI",
  "Food logged", "Drinks logged", "Sleep logged", "Other resources logged",
  "AI uses", "Decisions", "Without AI %",
];

const pct = (hits: number, total: number): number => Math.round((hits / total) * 100);

/** One row per week, `from` to `to` (week numbers, both included). `now` decides which weeks are over. */
export const weeklyTotals = (people: readonly Person[], from: number, to: number, now: number): Cell[][] => {
  const today = dayNumber(now);
  const all = people.map((p) => ({ signup: dayNumber(p.createdAt), weeks: weeksOf(p) }));
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => {
    const week = from + i;
    const end = mondayOf(week + 1);
    const here = all.flatMap((p) => {
      const w = p.weeks.get(week);
      return w ? [{ ...p, w }] : [];
    });
    /** `value` when at least MIN_PEOPLE people are behind it. */
    const shown = (behind: number, value: () => Cell): Cell => (behind >= MIN_PEOPLE ? value() : HIDDEN);
    const sum = (c: Count) => here.reduce((n, p) => n + p.w[c], 0);
    const total = (c: Count) => shown(here.filter((p) => p.w[c] > 0).length, () => sum(c));
    const share = (hit: Count, of: Count) => shown(here.filter((p) => p.w[of] > 0).length, () => pct(sum(hit), sum(of)));
    const heads = (n: number) => shown(n, () => n);

    const joined = all.filter((p) => weekOfDay(p.signup) === week);
    // Sign-up day is day 1, so someone who joined on Sunday has until the next Saturday.
    const settled = today >= end + 6;
    const back = joined.filter((p) => {
      for (let d = p.signup + 1; d <= p.signup + 6; d++) if (p.weeks.get(weekOfDay(d))?.days.has(d)) return true;
      return false;
    }).length;
    const returned = (value: () => Cell): Cell => (settled ? shown(joined.length, value) : "not yet");

    const compared = here.map((p) => progressed(p.w, p.weeks.get(week - 1))).filter((x) => x !== null);
    const up = compared.filter(Boolean).length;

    return [
      weekLabel(week), today >= end ? "complete" : "so far",
      all.filter((p) => p.signup < end).length, joined.length,
      returned(() => back), returned(() => pct(back, joined.length)),
      heads(here.filter((p) => p.w.days.size > 0).length),
      heads(here.filter((p) => [...p.w.days].some((d) => d >= p.signup + 7)).length),
      heads(compared.length), shown(compared.length, () => up), shown(compared.length, () => pct(up, compared.length)),
      total("stageUps"),
      total("added"), total("started"), total("finished"), total("deadline"),
      // Few people on time would stand out, so it shows whenever enough people had deadlines.
      shown(here.filter((p) => p.w.deadline > 0).length, () => sum("onTime")), share("onTime", "deadline"),
      total("byHand"), total("withAi"),
      total("food"), total("drink"), total("sleep"), total("other"),
      total("aiUses"), total("decisions"), share("own", "decisions"),
    ];
  });
};
