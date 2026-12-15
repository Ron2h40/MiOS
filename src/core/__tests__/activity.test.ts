import { describe, expect, it } from "vitest";
import {
  activityWindow,
  addLocalDays,
  bodyDay,
  bodyWeek,
  factsNote,
  filterTimeline,
  finishedTasks,
  progressNumbers,
  RESOURCE_PRESETS,
  runningByBucket,
  runningSpans,
  taskLookup,
  thinkingStats,
  timeline,
  timeOnTasks,
  type MiosEvent,
} from "@/core";
import { makeTask } from "./fixtures";

// Local times, so the tests read the way the page shows them.
const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).toISOString();
const ms = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).getTime();
const ev = <T extends MiosEvent["type"]>(type: T, when: string, extra: object = {}) => ({ type, at: when, stage: "child", ...extra }) as MiosEvent;
const ITEMS = new Map(RESOURCE_PRESETS.map((i) => [i.id, i]));

const run = (taskId: string, from: string, to: string): MiosEvent[] => [
  ev("task_state_changed", from, { taskId, from: "ready", to: "running" }),
  ev("task_state_changed", to, { taskId, from: "running", to: "done" }),
];

describe("activity windows", () => {
  it("a day runs midnight to midnight, a week is the 7 days ending that day", () => {
    const day = ms(30, 15);
    expect(activityWindow("day", day)).toEqual({ from: ms(30, 0), to: ms(31, 0) });
    expect(activityWindow("week", day)).toEqual({ from: ms(24, 0), to: ms(31, 0) });
    expect(addLocalDays(ms(30, 0), -1)).toBe(ms(29, 0));
  });
});

describe("time on tasks", () => {
  const report = makeTask({ id: "report", mode: "work" });
  const laundry = makeTask({ id: "laundry", mode: "chores" });
  const events = [...run("report", at(30, 9, 30), at(30, 11, 0)), ...run("laundry", at(30, 19, 0), at(30, 19, 25))];
  const look = taskLookup([report, laundry], [], events);

  it("splits Running time into hours, by mode", () => {
    const t = timeOnTasks("day", ms(30, 12), events, look.mode, ms(30, 23));
    expect(t.buckets[9]).toEqual({ work: 30, "daily-life": 0, chores: 0 });
    expect(t.buckets[10].work).toBe(60);
    expect(t.buckets[19].chores).toBe(25);
    expect(t.byMode).toEqual({ work: 90, "daily-life": 0, chores: 25 });
    expect(t.total).toBe(115);
  });

  it("a task still running counts up to now", () => {
    const open = [ev("task_state_changed", at(30, 14), { taskId: "report", from: "ready", to: "running" })];
    expect(timeOnTasks("day", ms(30, 12), open, look.mode, ms(30, 14, 45)).total).toBe(45);
  });

  it("a week has one bucket per day, and compares with the week before", () => {
    const more = [...events, ...run("report", at(22, 10), at(22, 12))];
    const t = timeOnTasks("week", ms(30, 12), more, look.mode, ms(30, 23));
    expect(t.buckets).toHaveLength(7);
    expect(t.buckets[6].work).toBe(90);
    expect(t.compare).toBe(120);
  });

  it("a day compares with the daily average of the 7 days before", () => {
    const more = [...events, ...run("report", at(25, 10), at(25, 17))];
    expect(timeOnTasks("day", ms(30, 12), more, look.mode, ms(30, 23)).compare).toBe(60);
    expect(timeOnTasks("day", ms(30, 12), events, look.mode, ms(30, 23)).compare).toBeNull();
  });

  it("a deleted task still counts, by the mode it was created in", () => {
    const created = [ev("task_created", at(30, 8), { taskId: "gone", mode: "daily-life", isInterrupt: false }), ...run("gone", at(30, 8), at(30, 8, 20))];
    const spans = runningSpans(created, ms(30, 23));
    const buckets = runningByBucket(spans, [ms(30, 8), ms(30, 9)], taskLookup([], [], created).mode);
    expect(buckets[0]["daily-life"]).toBe(20);
  });
});

describe("your thinking", () => {
  it("counts decisions on your own, AI uses, think-first answers, on time and close guesses", () => {
    const events = [
      ev("task_completed", at(30, 10), { taskId: "a", onTime: true, ownChoice: true }),
      ev("task_completed", at(30, 11), { taskId: "b", onTime: false, ownChoice: true }),
      ev("task_completed", at(30, 12), { taskId: "c", onTime: null, ownChoice: true }),
      ev("decision_made", at(30, 9), { usedAi: false, feature: "order" }),
      ev("decision_made", at(30, 9), { usedAi: true, feature: "order" }),
      ev("ai_used", at(30, 9), { feature: "B1" }),
      ev("popup_question", at(30, 9), { feature: "priority", outcome: "answered" }),
      ev("popup_question", at(30, 9), { feature: "priority", outcome: "skipped" }),
      ev("decision_made", at(29, 9), { usedAi: false, feature: "order" }),
    ];
    const finished = [
      makeTask({ state: "done", completedAt: at(30, 10), estimateMinutes: 30, actualMinutes: 33 }),
      makeTask({ state: "done", completedAt: at(30, 11), estimateMinutes: 30, actualMinutes: 60 }),
    ];
    expect(thinkingStats(events, finished, ms(30, 0), ms(31, 0))).toEqual({
      tasksDone: 3, decisions: 2, ownDecisions: 1, aiUses: 1, popups: 2, popupsAnswered: 1, withDeadline: 2, onTime: 1, guesses: 2, closeGuesses: 1,
    });
  });

  it("finished tasks come from the task list and History, once each", () => {
    const t = makeTask({ id: "x", state: "done" });
    expect(finishedTasks([t], [{ task: t, reason: "deleted", at: at(30, 1) }])).toHaveLength(1);
  });
});

describe("sleep, food and medicine", () => {
  const data = {
    entries: [
      { id: "s", itemId: "sleep", at: at(30, 7, 10), hours: 7.5 },
      { id: "c", itemId: "coffee", at: at(30, 8, 10) },
      { id: "w1", itemId: "water", at: at(30, 12) },
      { id: "w2", itemId: "water", at: at(30, 15) },
      { id: "m", itemId: "meal", at: at(30, 18, 30) },
      { id: "med-entry", itemId: "methylphenidate-ir", at: at(30, 8) },
    ],
    items: ITEMS,
    medLogs: [
      { id: "l1", medId: "vd", day: "2026-11-30", at: at(30, 8, 5), status: "taken" as const },
      { id: "l2", medId: "rit", day: "2026-11-30", at: at(30, 8), status: "taken" as const, entryId: "med-entry" },
    ],
    meds: [{ id: "vd", name: "Vitamin D", doses: [], days: { kind: "every" } }, { id: "rit", name: "Ritalin", presetId: "methylphenidate-ir", doses: [], days: { kind: "every" } }] as never,
    events: [ev("med_logged", at(30, 8, 5), { scheduled: true, lateMinutes: 5 }), ev("med_logged", at(30, 8), { scheduled: true, lateMinutes: 90 })],
  };

  it("a day shows the sleep band, what was logged, and medicine habits", () => {
    const d = bodyDay(ms(30, 12), data);
    expect(d.sleep).toEqual([{ start: ms(29, 23, 40), end: ms(30, 7, 10), hours: 7.5 }]);
    expect(d.sleepHours).toBe(7.5);
    expect(d.waterMl).toBe(500);
    expect(d.coffee).toBe(1);
    expect(d.meals).toBe(1);
    expect(d.meds).toEqual({ onTime: 1, late: 1, dismissed: 0 });
    // A preset medicine logged through daily medicines shows once, by its name.
    expect(d.marks.filter((m) => m.icon === "💊").map((m) => m.label).sort()).toEqual(["Ritalin", "Vitamin D"]);
  });

  it("a week shows sleep per night and the average", () => {
    const w = bodyWeek(ms(30, 12), data);
    expect(w.nights).toEqual([0, 0, 0, 0, 0, 0, 7.5]);
    expect(w.averageSleep).toBe(7.5);
  });
});

describe("timeline", () => {
  const report = makeTask({ id: "report", title: "Write report", mode: "work", estimateMinutes: 90, actualMinutes: 80, state: "done" });
  const events = [
    ev("task_created", at(30, 8), { taskId: "report", mode: "work", isInterrupt: false }),
    ...run("report", at(30, 9), at(30, 10, 20)),
    ev("task_completed", at(30, 10, 20), { taskId: "report", onTime: true, ownChoice: true }),
    ev("decision_made", at(30, 8, 30), { usedAi: false, feature: "order" }),
    ev("popup_question", at(30, 8, 40), { feature: "priority", outcome: "answered" }),
    ev("stage_changed", at(29, 21), { from: "child", to: "teen", reason: "auto" }),
    ev("med_logged", at(30, 8, 5), { scheduled: true, lateMinutes: 0 }),
  ];
  const items = timeline({
    events,
    entries: [{ id: "c", itemId: "coffee", at: at(30, 8, 10) }],
    items: ITEMS,
    medLogs: [{ id: "l", medId: "vd", day: "2026-11-30", at: at(30, 8, 5), status: "dismissed" }],
    meds: [{ id: "vd", name: "Vitamin D", doses: [], days: { kind: "every" } }] as never,
    look: taskLookup([report], [], events),
  });

  it("reads like the task list, newest first", () => {
    expect(items.map((i) => i.text)).toEqual([
      "Finished “Write report”",
      "Started “Write report”",
      "Thought first, before asking AI",
      "Reordered the queue",
      "☕ Coffee logged",
      "💊 Vitamin D",
      "Added “Write report”",
      "Moved up to teen stage",
    ]);
    expect(items[0]).toMatchObject({ pill: { tone: "done", text: "Done" }, sub: "1 h 20 min · you guessed 1 h 30 min · on time", mode: "work" });
    expect(items[1].pill).toEqual({ tone: "running", text: "Running" });
    expect(items.find((i) => i.text === "💊 Vitamin D")?.pill).toEqual({ tone: "warn", text: "Dismissed" });
    // The end of running (to done) isn't a line of its own: "Finished" says it.
    expect(items.filter((i) => i.text.includes("Write report"))).toHaveLength(3);
  });

  it("a task deleted while running gets a line saying its time left the log", () => {
    const deleted = [ev("task_deleted", at(30, 11), { taskId: "report", wasRunning: true })];
    const [line] = timeline({ events: deleted, entries: [], items: ITEMS, medLogs: [], meds: [], look: taskLookup([report], [], deleted) });
    expect(line).toMatchObject({ text: "Deleted “Write report”", sub: "Its last run left your time log", mode: "work" });
  });

  it("filters by kind and searches the words", () => {
    expect(filterTimeline(items, "med", "").map((i) => i.text)).toEqual(["💊 Vitamin D"]);
    expect(filterTimeline(items, "all", "coffee").map((i) => i.text)).toEqual(["☕ Coffee logged"]);
    expect(filterTimeline(items, "all", "your choice").length).toBe(2);
    expect(filterTimeline(items, "stage", "")).toHaveLength(1);
  });
});

describe("progress note numbers", () => {
  const finished = [
    makeTask({ mode: "chores", state: "done", completedAt: at(29, 10), estimateMinutes: 15, actualMinutes: 30 }),
    makeTask({ mode: "work", state: "done", completedAt: at(29, 11), estimateMinutes: 60, actualMinutes: 60 }),
  ];
  const events = [
    ev("decision_made", at(29, 9), { usedAi: false, feature: "order" }),
    ev("decision_made", at(29, 9), { usedAi: false, feature: "order" }),
    ev("decision_made", at(20, 9), { usedAi: true, feature: "order" }),
    ev("decision_made", at(20, 9), { usedAi: false, feature: "order" }),
    ev("task_completed", at(29, 10), { taskId: "x", onTime: true, ownChoice: true }),
  ];
  const numbers = progressNumbers({
    stage: "teen",
    now: ms(30, 12),
    events,
    finished,
    modeOf: () => "work",
    streakDays: 4,
    body: { nights: [], averageSleep: 7.2, waterMlPerDay: 0, meds: { onTime: 5, late: 1, dismissed: 0 } },
  });

  it("has four weeks of numbers and no task or medicine names", () => {
    expect(numbers.weeks).toHaveLength(4);
    expect(numbers.weeks[0]).toMatchObject({ tasksDone: 1, ownDecisionPct: 100, closeGuessPct: 50 });
    expect(numbers.weeks[1].ownDecisionPct).toBe(50);
    expect(numbers.modes.find((m) => m.mode === "chores")?.guessRatio).toBe(2);
    expect(JSON.stringify(numbers)).not.toMatch(/Task \d|title/);
  });

  it("the note without AI only states what the numbers show, with one tip", () => {
    const note = factsNote(numbers);
    expect(note.headline).toBe("You're making more of your own decisions.");
    expect(note.body).toContain("100% of your decisions were your own, against 50% the week before.");
    expect(note.body).toContain("Your streak is 4 days.");
    expect(note.tip).toContain("Chores tasks take about 2.0 times your guesses");
  });

  it("with nothing logged it says so instead of inventing praise", () => {
    const empty = progressNumbers({ stage: "child", now: ms(30, 12), events: [], finished: [], modeOf: () => undefined, streakDays: 0, body: { nights: [], averageSleep: null, waterMlPerDay: 0, meds: { onTime: 0, late: 0, dismissed: 0 } } });
    expect(factsNote(empty).headline).toBe("Not much to go on yet.");
  });
});

describe("task names after sealing", () => {
  it("notices a task on the page it can't name, and only on the page", async () => {
    const { unnamedTaskTimes } = await import("@/core");
    const known = makeTask({ id: "known" });
    const events = [
      ev("time_guess", at(20, 9), { taskId: "known", minutes: 10 }),
      ev("time_guess", at(10, 9), { taskId: "sealed", minutes: 10 }),
      ev("repeat_replaced", at(21, 9), { taskId: "gone", byTaskId: "known" }),
    ];
    const look = taskLookup([known], [], events);
    expect(unnamedTaskTimes(events, look, ms(18, 0), ms(25, 0))).toEqual([]);
    expect(unnamedTaskTimes(events, look, ms(8, 0), ms(25, 0))).toEqual([ms(10, 9)]);
    // Once the sealed task is found, it's named.
    const found = taskLookup([known, makeTask({ id: "sealed", title: "Tax form" })], [], events);
    expect(unnamedTaskTimes(events, found, ms(8, 0), ms(25, 0))).toEqual([]);
    const items = timeline({ events, entries: [], items: ITEMS, medLogs: [], meds: [], look: found });
    expect(items.some((i) => i.text.includes("“Tax form”"))).toBe(true);
  });
});
