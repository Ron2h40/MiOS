import { describe, expect, it } from "vitest";
import type { MiosEvent } from "../events";
import type { DailyMed } from "../meds";
import { computeStreak, dayKey, STREAK_RULES } from "../rewards";
import type { ResourceEntry, ResourceItem } from "../resources";
import { evaluateGate, stageEnteredAt } from "../stages";
import {
  habitRates,
  mergeSummaries,
  needsConclusion,
  patternNumbers,
  summarize,
  weeksHeld,
  type Moment,
  type PeriodSummary,
} from "../summary";
import { guessAccuracy } from "../timeGuess";
import type { Stage, Task, TaskModeId } from "../types";
import { makeTask } from "./fixtures";

// Local-time helpers so tests pass in any time zone.
const day = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const iso = (t: number) => new Date(t).toISOString();
const monthBounds = (y: number, m: number) => ({ from: day(y, m, 1), to: day(y, m + 1, 1) });

/** A small seeded random generator, so the generated history is the same on every run. */
const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

interface History {
  events: MiosEvent[];
  tasks: Task[];
  now: number;
}

/**
 * Four months of made-up use (August to the middle of November 2026): most
 * days active, some time away, decisions, AI suggestions, think-first
 * questions, medicine doses, finished tasks with guesses and running time,
 * and a move up a stage in September.
 */
const generate = (seed = 7): History => {
  const rnd = seeded(seed);
  const events: MiosEvent[] = [];
  const tasks: Task[] = [];
  let stage: Stage = "child";
  const push = (t: number, e: Record<string, unknown>) => events.push({ ...e, at: iso(t), stage } as MiosEvent);
  const modes: TaskModeId[] = ["work", "daily-life", "chores"];
  let id = 0;
  for (let d = day(2026, 8, 1); d < day(2026, 11, 16); d = new Date(new Date(d).setDate(new Date(d).getDate() + 1)).getTime()) {
    const date = new Date(d);
    // Ten days away in early October.
    const away = date.getMonth() === 9 && date.getDate() >= 3 && date.getDate() <= 12;
    if (away || rnd() < 0.15) continue;
    if (date.getMonth() === 8 && date.getDate() === 14) {
      push(d + 8 * 3_600_000, { type: "stage_changed", from: "child", to: "teen", reason: "auto" });
      stage = "teen";
    }
    const tasksToday = Math.floor(rnd() * 5);
    for (let i = 0; i < tasksToday; i++) {
      const start = d + (8 + i * 2 + Math.floor(rnd() * 2)) * 3_600_000;
      const minutes = 10 + Math.floor(rnd() * 80);
      const end = start + minutes * 60_000;
      const taskId = `g${++id}`;
      const estimate = rnd() < 0.7 ? Math.max(5, Math.round(minutes * (0.5 + rnd()))) : undefined;
      tasks.push(
        makeTask({
          id: taskId,
          title: `Secret task ${id}`,
          mode: modes[id % 3],
          state: "done",
          estimateMinutes: estimate,
          actualMinutes: minutes,
          completedAt: iso(end),
        }),
      );
      push(start, { type: "task_state_changed", taskId, from: "ready", to: "running" });
      push(end, { type: "task_state_changed", taskId, from: "running", to: "done" });
      push(end, { type: "task_completed", taskId, onTime: rnd() < 0.4 ? null : rnd() < 0.75, ownChoice: rnd() < 0.8 });
    }
    for (let i = 0; i < Math.floor(rnd() * 4); i++) push(d + (9 + i) * 3_600_000, { type: "decision_made", usedAi: rnd() < 0.35, feature: "order" });
    for (let i = 0; i < Math.floor(rnd() * 3); i++)
      push(d + (10 + i) * 3_600_000, { type: "ai_suggestion", feature: "order", outcome: rnd() < 0.3 ? "overridden" : "accepted" });
    if (rnd() < 0.5) push(d + 11 * 3_600_000, { type: "popup_question", feature: "breakdown", outcome: rnd() < 0.6 ? "answered" : "skipped" });
    if (rnd() < 0.3) push(d + 12 * 3_600_000, { type: "ai_used", feature: "research" });
    if (rnd() < 0.8) push(d + 8 * 3_600_000, { type: "med_logged", scheduled: true, lateMinutes: rnd() < 0.8 ? 5 : 90 });
    else push(d + 20 * 3_600_000, { type: "med_dismissed" });
  }
  events.sort((a, b) => a.at.localeCompare(b.at));
  return { events, tasks, now: day(2026, 11, 15, 18) };
};

const modeOf = (tasks: readonly Task[]) => {
  const map = new Map(tasks.map((t) => [t.id, t.mode]));
  return (id: string) => map.get(id);
};

/** Summaries of August, September and October, each built on the one before. */
const sealMonths = (h: History, months = [8, 9, 10]): PeriodSummary[] => {
  const out: PeriodSummary[] = [];
  for (const m of months) out.push(summarize({ ...monthBounds(2026, m), events: h.events, tasks: h.tasks, modeOf: modeOf(h.tasks), before: out }));
  return out;
};

const withoutWeeks = (moments: Moment[]) => moments.filter((m) => m.kind !== "week").map((m) => JSON.stringify(m)).sort();

describe("history summaries give the same answers as the full history", () => {
  const h = generate();
  const sealed = sealMonths(h);
  const oct = sealed.at(-1)!;
  const recent = h.events.filter((e) => Date.parse(e.at) >= day(2026, 11, 1));

  it("streak: carrying on from October gives the same streak as walking every day", () => {
    const full = computeStreak(h.events, h.now);
    const carried = computeStreak(recent, h.now, STREAK_RULES, { carry: oct.streak, through: day(2026, 10, 31) });
    expect({ ...carried, frozenDays: [] }).toEqual({ ...full, frozenDays: [] });
    expect(full.longest).toBeGreaterThan(3);
  });

  it("streak: the same on every day of November, active or not", () => {
    for (let d = 1; d <= 15; d++) {
      const now = day(2026, 11, d, 21);
      const upTo = (e: MiosEvent) => Date.parse(e.at) <= now;
      const full = computeStreak(h.events.filter(upTo), now);
      const carried = computeStreak(recent.filter(upTo), now, STREAK_RULES, { carry: oct.streak, through: day(2026, 10, 31) });
      expect({ ...carried, frozenDays: [] }).toEqual({ ...full, frozenDays: [] });
    }
  });

  it("stage-up check: the carried counts match what the check counts", () => {
    const nov = summarize({ ...monthBounds(2026, 11), events: h.events, tasks: h.tasks, modeOf: modeOf(h.tasks), before: sealed });
    const entered = stageEnteredAt(h.events, "teen", iso(day(2026, 8, 1)));
    const gate = evaluateGate(h.events, "teen", entered, iso(h.now));
    const count = nov.stages.teen!;
    expect(count.enteredAt).toBe(entered);
    expect(gate.signals.find((s) => s.id === "tasksDone")!.current).toBe(count.tasksDone);
    expect(gate.signals.find((s) => s.id === "noAiDecisions")!.sample).toEqual({ hits: count.ownDecisions, total: count.decisions });
    expect(gate.signals.find((s) => s.id === "onTime")!.sample).toEqual({ hits: count.ownOnTime, total: count.ownDeadline });
  });

  it("records: the best days in the summaries are the best days in the log", () => {
    const perDay = new Map<string, { tasks: number; own: number }>();
    for (const e of h.events.filter((e) => Date.parse(e.at) < day(2026, 11, 1))) {
      const c = perDay.get(dayKey(Date.parse(e.at))) ?? { tasks: 0, own: 0 };
      if (e.type === "task_completed") c.tasks++;
      if (e.type === "decision_made" && !e.usedAi) c.own++;
      perDay.set(dayKey(Date.parse(e.at)), c);
    }
    const all = sealed.reduce(mergeSummaries);
    const days = Object.values(all.days);
    expect(Math.max(...days.map((n) => n.tasksDone))).toBe(Math.max(...[...perDay.values()].map((c) => c.tasks)));
    expect(Math.max(...days.map((n) => n.ownDecisions))).toBe(Math.max(...[...perDay.values()].map((c) => c.own)));
    // Records need days with anything in them: every such day is kept.
    expect(Object.keys(all.days).filter((k) => all.days[k].events > 0).sort()).toEqual([...perDay.keys()].sort());
  });

  it("guess accuracy: the summaries give the same overall numbers", () => {
    const before = h.tasks.filter((t) => Date.parse(t.completedAt!) < day(2026, 11, 1));
    const direct = guessAccuracy(before);
    const p = patternNumbers(sealed.reduce(mergeSummaries));
    expect(p.meanGuessErrorPct).toBe(Math.round(direct.meanErrorPct!));
    expect(p.guessRatio).toBeCloseTo(direct.medianRatio!, 2);
    expect(sealed.reduce((n, s) => n + s.totals.guesses, 0)).toBe(direct.samples.length);
  });

  it("running time: every minute is counted once, per mode", () => {
    const all = sealed.reduce(mergeSummaries);
    const expected = { work: 0, "daily-life": 0, chores: 0 } as Record<TaskModeId, number>;
    for (const t of h.tasks) if (Date.parse(t.completedAt!) < day(2026, 11, 1)) expected[t.mode] += t.actualMinutes;
    for (const m of Object.keys(expected) as TaskModeId[]) expect(all.totals.running[m]).toBeCloseTo(expected[m], -1);
  });

  it("merging two months gives what summarizing them as one period gives", () => {
    const [aug, sep] = sealed;
    const both = summarize({ from: day(2026, 8, 1), to: day(2026, 10, 1), events: h.events, tasks: h.tasks, modeOf: modeOf(h.tasks) });
    const merged = mergeSummaries(aug, sep);
    for (const k of ["from", "to", "days", "totals", "guessRatios", "patterns", "streak", "stages", "firsts", "bests", "doseRun"] as const)
      expect(merged[k]).toEqual(both[k]);
    expect(merged.guessErrorSum).toBeCloseTo(both.guessErrorSum, 2);
    expect(withoutWeeks(merged.moments)).toEqual(withoutWeeks(both.moments));
  });

  it("keeps no task names, and is small", () => {
    const json = JSON.stringify(oct);
    expect(json).not.toContain("Secret task");
    expect(json).not.toMatch(/"g\d+"/);
    // A month of daily use fits in a few kilobytes (a Firestore document may hold 1 MB).
    expect(json.length).toBeLessThan(20_000);
  });

  it("notices the time away in October and the move up a stage", () => {
    expect(oct.moments).toContainEqual({ kind: "away", day: "2026-10-03", days: 10 });
    expect(oct.moments.some((m) => m.kind === "back" && m.day === "2026-10-13")).toBe(true);
    expect(sealed[1].moments).toContainEqual({ kind: "stage", day: "2026-09-14", from: "child", to: "teen", auto: true });
    expect(needsConclusion(oct, sealed[1])).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Habit moments, one at a time
// ---------------------------------------------------------------------------

const ev = (t: number, e: Record<string, unknown>, stage: Stage = "teen") => ({ ...e, at: iso(t), stage }) as MiosEvent;
/** `n` decisions on a day, `own` of them without the AI. */
const decisions = (t: number, n: number, own: number) =>
  Array.from({ length: n }, (_, i) => ev(t + i * 60_000, { type: "decision_made", usedAi: i >= own, feature: "order" }));
/** Mondays from 2026-06-01. */
const monday = (week: number) => day(2026, 6, 1 + week * 7, 10);

const sum = (events: MiosEvent[], from: number, to: number, before: PeriodSummary[] = [], extra: Partial<Parameters<typeof summarize>[0]> = {}) =>
  summarize({ from, to, events, tasks: [], modeOf: () => undefined, before, ...extra });

describe("habit moments", () => {
  it("a week 20 points or more off the 4-week average is a turning point", () => {
    // Four weeks at 40% own decisions (10 a week), then a week at 80%.
    const events = [0, 1, 2, 3].flatMap((w) => decisions(monday(w), 10, 4)).concat(decisions(monday(4), 10, 8));
    const s = sum(events, day(2026, 6, 1), day(2026, 7, 6));
    expect(s.moments).toContainEqual({ kind: "turn", habit: "ownDecisions", week: "2026-06-29", before: 40, after: 80 });
  });

  it("a small move, or a quiet week, isn't a turning point", () => {
    const small = [0, 1, 2, 3].flatMap((w) => decisions(monday(w), 10, 4)).concat(decisions(monday(4), 10, 5));
    expect(sum(small, day(2026, 6, 1), day(2026, 7, 6)).moments.filter((m) => m.kind === "turn")).toEqual([]);
    // 3 decisions, all own: 100%, but too few to mean anything.
    const quiet = [0, 1, 2, 3].flatMap((w) => decisions(monday(w), 10, 4)).concat(decisions(monday(4), 3, 3));
    expect(sum(quiet, day(2026, 6, 1), day(2026, 7, 6)).moments.filter((m) => m.kind === "turn")).toEqual([]);
  });

  it("compares with the weeks before, even from an earlier month", () => {
    const events = [0, 1, 2, 3].flatMap((w) => decisions(monday(w), 10, 4)).concat(decisions(monday(5), 10, 9));
    const june = sum(events, day(2026, 6, 1), day(2026, 7, 1));
    const july = sum(events, day(2026, 7, 1), day(2026, 8, 1), [june]);
    expect(july.moments.find((m) => m.kind === "turn")).toMatchObject({ habit: "ownDecisions", before: 40, after: 90 });
  });

  it("counts how many weeks a turn held", () => {
    const events = [0, 1, 2, 3]
      .flatMap((w) => decisions(monday(w), 10, 4))
      .concat([4, 5, 6].flatMap((w) => decisions(monday(w), 10, 8)), decisions(monday(7), 10, 4));
    const s = sum(events, day(2026, 6, 1), day(2026, 8, 1));
    const turn = s.moments.find((m) => m.kind === "turn" && m.after > m.before) as Extract<Moment, { kind: "turn" }>;
    expect(weeksHeld(turn, s.days)).toBe(3);
  });

  it("remembers firsts once, across months", () => {
    const june = sum([...decisions(day(2026, 6, 10, 9), 2, 0), ...decisions(day(2026, 6, 12, 9), 1, 1)], day(2026, 6, 1), day(2026, 7, 1));
    expect(june.firsts.ownDecision).toBe("2026-06-12");
    const july = sum(decisions(day(2026, 7, 2, 9), 1, 1), day(2026, 7, 1), day(2026, 8, 1), [june]);
    expect(july.firsts.ownDecision).toBe("2026-06-12");
    expect(july.moments.some((m) => m.kind === "first")).toBe(false);
  });

  it("marks a task that took 5 times its guess or more", () => {
    const tasks = [
      makeTask({ state: "done", estimateMinutes: 20, actualMinutes: 100, completedAt: iso(day(2026, 6, 3, 12)) }),
      makeTask({ state: "done", estimateMinutes: 20, actualMinutes: 90, completedAt: iso(day(2026, 6, 4, 12)) }),
    ];
    const s = sum([], day(2026, 6, 1), day(2026, 7, 1), [], { tasks });
    expect(s.moments.filter((m) => m.kind === "longTask")).toEqual([{ kind: "longTask", day: "2026-06-03", estimate: 20, actual: 100 }]);
  });

  it("keeps a medicine change without the medicine", () => {
    const med: DailyMed = {
      id: "m1",
      name: "Secret medicine",
      doses: [],
      days: { kind: "daily" },
      remind: true,
      createdAt: iso(day(2026, 6, 2, 9)),
      pausedAt: iso(day(2026, 6, 20, 9)),
    };
    const s = sum([], day(2026, 6, 1), day(2026, 7, 1), [], { meds: [med] });
    expect(s.moments).toEqual([
      { kind: "med", day: "2026-06-02", change: "added" },
      { kind: "med", day: "2026-06-20", change: "paused" },
    ]);
    expect(JSON.stringify(s)).not.toContain("Secret");
  });

  it("keeps on-time dose runs and the first week with every dose on time", () => {
    const doses = Array.from({ length: 14 }, (_, i) => ev(day(2026, 6, 1 + i, 8), { type: "med_logged", scheduled: true, lateMinutes: i === 10 ? 120 : 0 }));
    const s = sum(doses, day(2026, 6, 1), day(2026, 7, 1));
    expect(s.bests.doseRun).toEqual({ value: 10, day: "2026-06-10" });
    expect(s.doseRun).toBe(3);
    expect(s.firsts.perfectDoseWeek).toBe("2026-06-07");
  });

  it("keeps bedtime as numbers, and how regular it is", () => {
    const items = new Map<string, ResourceItem>([["sleep", { id: "sleep", name: "Sleep", kind: "sleep" } as ResourceItem]]);
    // Woke at 7:00 after 8 hours (bed 23:00), and at 7:00 after 7 hours (bed 0:00).
    const entries: ResourceEntry[] = [
      { id: "a", itemId: "sleep", at: iso(day(2026, 6, 2, 7)), amount: 1, hours: 8 } as ResourceEntry,
      { id: "b", itemId: "sleep", at: iso(day(2026, 6, 3, 7)), amount: 1, hours: 7 } as ResourceEntry,
    ];
    const s = sum([], day(2026, 6, 1), day(2026, 7, 1), [], { entries, items });
    expect(s.totals.sleepHours).toBe(15);
    expect(patternNumbers(s).bedtimeSpread).toBe(30);
  });

  it("a quiet month doesn't need a written conclusion; habits moving apart do", () => {
    // Every day of the month: 10 decisions (`own` without the AI) and 3 finished deadline tasks.
    const steady = (m: number, own: number, onTime: boolean) =>
      Array.from({ length: 31 }, (_, d) => d + 1).flatMap((d) => [
        ...decisions(day(2026, m, d, 10), 10, own),
        ...Array.from({ length: 3 }, (_, i) => ev(day(2026, m, d, 14 + i), { type: "task_completed", taskId: "x", onTime: onTime || i < 1, ownChoice: true })),
      ]);
    const june = sum(steady(6, 5, true), day(2026, 6, 1), day(2026, 7, 1));
    const julySame = sum(steady(7, 5, true), day(2026, 7, 1), day(2026, 8, 1), [june]);
    expect(needsConclusion(julySame, june)).toBe(false);
    // Own decisions up 30 points, on time down 67 (100% to 33%): moving in opposite directions.
    const julyMixed = sum(steady(7, 8, false), day(2026, 7, 1), day(2026, 8, 1), [june]);
    expect(habitRates(julyMixed).ownDecisions).toBe(80);
    expect(needsConclusion({ ...julyMixed, moments: [] }, june)).toBe(true);
  });
});
