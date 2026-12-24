import { describe, expect, it } from "vitest";
import type { MiosEvent } from "../events";
import { HIDDEN, TOTALS_HEADER, weekLabel, weekNumber, weeklyTotals, type Cell, type Person } from "../totals";

/** Pacific time in December (UTC-8). */
const at = (day: string, hour = 12) => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00-08:00`).toISOString();
const ms = (day: string, hour = 12) => Date.parse(at(day, hour));
const ev = (day: string, e: Record<string, unknown>, hour = 12) => ({ stage: "child", ...e, at: at(day, hour) }) as unknown as MiosEvent;
const decision = (day: string, usedAi = false) => ev(day, { type: "decision_made", usedAi, feature: "order" });

const W = weekNumber(ms("2026-12-07")); // a Monday
const row = (people: Person[], week = W, now = ms("2026-12-24")): Record<string, Cell> => {
  const [cells] = weeklyTotals(people, week, week, now);
  expect(cells).toHaveLength(TOTALS_HEADER.length);
  return Object.fromEntries(TOTALS_HEADER.map((h, i) => [h, cells[i]]));
};
const times = (n: number, make: (i: number) => Person) => Array.from({ length: n }, (_, i) => make(i));
const old = ms("2026-11-20");

describe("weeks", () => {
  it("start on Monday, Pacific time", () => {
    expect(weekLabel(W)).toBe("2026-12-07");
    expect(weekNumber(ms("2026-12-13", 23))).toBe(W);
    expect(weekNumber(ms("2026-12-14", 0))).toBe(W + 1);
  });
});

describe("hiding small groups", () => {
  it("hides a number until five people are behind it", () => {
    const person = () => ({ createdAt: old, events: [decision("2026-12-08"), decision("2026-12-09")] });
    expect(row(times(4, person))).toMatchObject({ Accounts: 4, "People active": HIDDEN, Decisions: HIDDEN, "Without AI %": HIDDEN });
    expect(row(times(5, person))).toMatchObject({ "People active": 5, Decisions: 10, "Without AI %": 100 });
  });

  it("goes by who did that one thing, not by who was active", () => {
    const people = times(6, (i) => ({
      createdAt: old,
      events: [decision("2026-12-08"), ...(i === 0 ? [ev("2026-12-08", { type: "resource_logged", kind: "drink" })] : [])],
    }));
    expect(row(people)).toMatchObject({ "People active": 6, "Drinks logged": HIDDEN });
  });
});

describe("active users and week-1 return", () => {
  it("counts someone as an active user from day 8 on, sign-up day being day 1", () => {
    const joined = (day: string) => times(5, () => ({ createdAt: ms(day, 23), events: [decision("2026-12-08")] }));
    expect(row(joined("2026-12-02"))["Active users (day 8 or later)"]).toBe(HIDDEN); // day 7
    expect(row(joined("2026-12-01"))["Active users (day 8 or later)"]).toBe(5); // day 8
  });

  it("counts a return on days 2 to 7 only, and waits until everyone's week is over", () => {
    const people = [
      ...times(3, () => ({ createdAt: ms("2026-12-13", 9), events: [decision("2026-12-19")] })), // day 7
      { createdAt: ms("2026-12-13", 9), events: [decision("2026-12-20")] }, // day 8
      { createdAt: ms("2026-12-13", 9), events: [decision("2026-12-13")] }, // day 1
      { createdAt: ms("2026-12-13", 9), events: [] },
    ];
    expect(row(people, W, ms("2026-12-20"))).toMatchObject({ "New accounts": 6, "Came back in days 2-7": 3, "Week-1 return %": 50 });
    expect(row(people, W, ms("2026-12-19", 23))).toMatchObject({ "New accounts": 6, "Came back in days 2-7": "not yet" });
  });

  it("doesn't count what MiOS logs on its own when it opens", () => {
    const people = times(5, () => ({
      createdAt: old,
      events: [
        ev("2026-12-08", { type: "task_created", taskId: "repeat-abc-2026-12-08", mode: "work", isInterrupt: false }),
        ev("2026-12-08", { type: "repeat_replaced", taskId: "a", byTaskId: "b" }),
        ev("2026-12-08", { type: "stage_changed", from: "child", to: "teen", reason: "auto" }),
      ],
    }));
    expect(row(people)).toMatchObject({ "People active": HIDDEN, "Tasks added": HIDDEN, "Automatic stage-ups": 5 });
  });
});

describe("progress", () => {
  const weeks = (before: MiosEvent[], now: MiosEvent[]) => times(5, () => ({ createdAt: old, events: [...before, ...now] }));

  it("counts when any one rate goes up, even if another goes down", () => {
    const late = (day: string, onTime: boolean) => ev(day, { type: "task_completed", taskId: day, onTime, ownChoice: true });
    const r = row(weeks([decision("2026-12-01", true), late("2026-12-02", true)], [decision("2026-12-08"), late("2026-12-09", false)]));
    expect(r).toMatchObject({ "People with progress to compare": 5, Progressing: 5, "Progressing %": 100 });
  });

  it("doesn't count staying the same, and needs both weeks to compare", () => {
    expect(row(weeks([decision("2026-12-01")], [decision("2026-12-08")]))).toMatchObject({ "People with progress to compare": 5, Progressing: 0 });
    expect(row(weeks([], [decision("2026-12-08")]))).toMatchObject({ "People with progress to compare": HIDDEN, Progressing: HIDDEN });
  });

  it("measures guesses by the time a task really ran, pauses left out", () => {
    const task = (day: string, id: string, hours: number) => [
      ev(day, { type: "time_guess", taskId: id, minutes: 60 }, 8),
      ev(day, { type: "task_state_changed", taskId: id, from: "ready", to: "running" }, 9),
      ev(day, { type: "task_paused", taskId: id }, 9 + hours),
      ev(day, { type: "task_resumed", taskId: id }, 18),
      ev(day, { type: "task_state_changed", taskId: id, from: "running", to: "done" }, 18),
      ev(day, { type: "task_completed", taskId: id, onTime: null, ownChoice: true }, 18),
    ];
    // Three hours, then one hour, on a guess of one: the guess got close.
    expect(row(weeks(task("2026-12-01", "a", 3), task("2026-12-08", "b", 1)))).toMatchObject({ Progressing: 5, "Tasks started": 5, "Tasks finished": 5 });
    expect(row(weeks(task("2026-12-01", "a", 1), task("2026-12-08", "b", 3)))).toMatchObject({ Progressing: 0 });
  });
});
