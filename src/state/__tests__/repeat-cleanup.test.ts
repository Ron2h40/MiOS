import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calendarTaskId, computeStreak, keepReason, staleOccurrences, type CalendarEvent, type Task } from "@/core";
import { googleEventId } from "@/integrations/google/mapping";
import { onLocalEvents } from "../store";
import { makeTask } from "@/core/__tests__/fixtures";
import { useMios } from "../store";

/**
 * Repeating days that carry into the next day. The clock is moved for real
 * (fake Date), and `runDaily` plays the part of opening MiOS on a new day.
 */

// Monday 9 Nov 2026 is day 0. Local time throughout.
const at = (day: number, h: number, m = 0) => new Date(2026, 10, 9 + day, h, m);
const iso = (day: number, h: number, m = 0) => at(day, h, m).toISOString();
const st = () => useMios.getState();
const clock = (day: number, h: number, m = 0) => vi.setSystemTime(at(day, h, m));
/** Open MiOS at this moment: today's repeats arrive and replace stale ones. */
const openAt = (day: number, h: number, m = 0) => {
  clock(day, h, m);
  st().runDaily();
};
const byTitle = (title: string) => st().tasks.filter((t) => t.title === title);
const find = (id: string) => st().tasks.find((t) => t.id === id);
const replaced = () => st().events.filter((e) => e.type === "repeat_replaced").map((e) => (e as { taskId: string }).taskId);

const daily = (title: string, start: string, deadline?: string): Task =>
  st().addRepeatingTask({ title, mode: "daily-life", priority: 3, scheduledStart: start, deadline }, { kind: "daily" });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  clock(0, 8);
  st().reset();
});
afterEach(() => vi.useRealTimers());

describe("started days", () => {
  it("running across midnight: stays running, today's arrives beside it, and finishing counts its real time", () => {
    const d0 = daily("Deep work", iso(0, 22));
    clock(0, 23);
    expect(st().setTaskState(d0.id, "running").ok).toBe(true);

    openAt(1, 0, 1);
    expect(find(d0.id)?.state).toBe("running");
    expect(byTitle("Deep work")).toHaveLength(2);
    expect(replaced()).toEqual([]);

    // The referee still holds the running cap: today's can't start alongside it.
    const d1 = byTitle("Deep work").find((t) => t.id !== d0.id)!;
    expect(st().setTaskState(d1.id, "running").ok).toBe(false);

    clock(1, 1);
    st().setTaskState(d0.id, "done");
    expect(find(d0.id)?.actualMinutes).toBeCloseTo(120, 0);
    // The finish is logged on the day it happened, so it keeps tomorrow's streak alive.
    expect(computeStreak(st().events, at(1, 9).getTime()).activeToday).toBe(true);
  });

  it("started, then paused overnight: kept on every later day until finished or deleted", () => {
    const d0 = daily("Read", iso(0, 20));
    clock(0, 20);
    st().setTaskState(d0.id, "running");
    clock(0, 20, 30);
    st().setTaskState(d0.id, "ready");
    expect(find(d0.id)?.actualMinutes).toBeCloseTo(30, 0);

    openAt(1, 7);
    openAt(2, 7);
    expect(find(d0.id)).toBeTruthy();
    expect(keepReason(find(d0.id)!, Date.now())).toBe("worked-on");
    // The untouched day in between is the one that gets replaced.
    expect(byTitle("Read")).toHaveLength(2);
    expect(replaced()).toHaveLength(1);
  });

  it("finished, then reopened: kept", () => {
    const d0 = daily("Stretch", iso(0, 9));
    st().setTaskState(d0.id, "done");
    clock(0, 10);
    st().setTaskState(d0.id, "ready");
    openAt(1, 7);
    expect(find(d0.id)?.state).toBe("ready");
    expect(keepReason(find(d0.id)!, Date.now())).toBe("worked-on");
  });

  it("an overnight day finished before its next-morning deadline counts as on time", () => {
    const d0 = daily("Trash out", iso(0, 21), iso(1, 7));
    clock(0, 21);
    st().setTaskState(d0.id, "running");
    openAt(1, 0, 1);
    clock(1, 6);
    st().setTaskState(d0.id, "done");
    expect(st().events.find((e) => e.type === "task_completed")).toMatchObject({ taskId: d0.id, onTime: true });
  });
});

describe("blocked days", () => {
  it("blocked overnight: stays blocked; today's arrives fresh, without the blocker", () => {
    const d0 = daily("Call landlord", iso(0, 10));
    st().addBlocker(d0.id, { kind: "person", label: "Landlord" });
    openAt(1, 7);
    expect(find(d0.id)?.state).toBe("blocked");
    const d1 = byTitle("Call landlord").find((t) => t.id !== d0.id)!;
    expect(d1).toMatchObject({ state: "ready", blockedBy: [] });
  });

  it("unblocked the next day: wakes to Ready and is still kept when later days arrive", () => {
    const d0 = daily("Call landlord", iso(0, 10));
    st().addBlocker(d0.id, { kind: "person", label: "Landlord" });
    openAt(1, 7);
    st().resolveBlocker(d0.id, find(d0.id)!.blockedBy[0].id);
    expect(find(d0.id)?.state).toBe("ready");
    openAt(2, 7);
    expect(find(d0.id)).toBeTruthy();
    expect(keepReason(find(d0.id)!, Date.now())).toBe("worked-on");
  });

  it("blocked by another task that finishes overnight: wakes and is kept", () => {
    const d0 = daily("Send report", iso(0, 16));
    const data = st().addTask({ title: "Get numbers", mode: "work", priority: 2 });
    st().addBlocker(d0.id, { kind: "task", taskId: data.id });
    openAt(1, 7);
    st().setTaskState(data.id, "done");
    expect(find(d0.id)?.state).toBe("ready");
    openAt(2, 7);
    expect(find(d0.id)).toBeTruthy();
  });

  it("a task blocked by a replaced day is freed, and the freeing is safe", () => {
    const d0 = daily("Stretch", iso(0, 9));
    const after = st().addTask({ title: "Shower", mode: "daily-life", priority: 3 });
    st().addBlocker(after.id, { kind: "task", taskId: d0.id });
    openAt(1, 7);
    expect(find(d0.id)).toBeUndefined();
    expect(find(after.id)).toMatchObject({ state: "ready", blockedBy: [] });
  });
});

describe("untouched and overnight days", () => {
  it("untouched with no deadline: replaced when the next day arrives", () => {
    const d0 = daily("Stretch", iso(0, 9));
    openAt(1, 7);
    expect(replaced()).toEqual([d0.id]);
    expect(byTitle("Stretch")).toHaveLength(1);
  });

  it("overnight day (due next morning) isn't cut short at midnight; replaced after its deadline", () => {
    const d0 = daily("Trash out", iso(0, 21), iso(1, 7));
    openAt(1, 0, 1);
    expect(find(d0.id)).toBeTruthy();
    expect(keepReason(find(d0.id)!, Date.now())).toBe("not-due-yet");
    // Untouched and past its deadline when the following day arrives.
    openAt(2, 7);
    expect(find(d0.id)).toBeUndefined();
    expect(replaced()).toContain(d0.id);
  });

  it("days you didn't open MiOS make nothing; one arrival replaces every untouched earlier day", () => {
    daily("Stretch", iso(0, 9));
    openAt(3, 9);
    expect(byTitle("Stretch")).toHaveLength(1);
    expect(byTitle("Stretch")[0].repeat?.day).toBe("2026-11-12");
  });

  it("opening MiOS again the same day changes nothing", () => {
    daily("Stretch", iso(0, 9));
    openAt(1, 7);
    const before = st().tasks.map((t) => t.id);
    openAt(1, 18);
    expect(st().tasks.map((t) => t.id)).toEqual(before);
  });

  it("calendar items added every time follow the same rules (running overnight stays)", () => {
    const ev = (d: number): CalendarEvent => ({
      key: `shift|${d}`,
      uid: "shift",
      recurring: true,
      title: "Night shift",
      start: iso(d, 22),
      end: iso(d + 1, 6),
      allDay: false,
      sourceId: "x",
    });
    st().importCalendar({ fileName: "work.ics", events: [ev(0), ev(1), ev(2)] });
    st().sortCalendarItems([{ eventKey: "shift|0", choice: "task", scope: "series", mode: "work", timing: "both" }]);
    const d0 = st().tasks[0];
    clock(0, 22);
    st().setTaskState(d0.id, "running");
    openAt(1, 0, 1);
    expect(find(d0.id)?.state).toBe("running");
    expect(st().tasks.map((t) => t.source?.eventKey).sort()).toEqual(["shift|0", "shift|1"]);
  });
});

describe("the rule itself", () => {
  const arrived = makeTask({ id: "new", repeat: { seriesId: "s", day: "2026-11-10" } });
  const day = (id: string, extra: Partial<Task> = {}) =>
    makeTask({ id, repeat: { seriesId: "s", day: "2026-11-09" }, ...extra });
  const now = at(1, 8).getTime();

  it("only an untouched, past-due (or no-deadline) earlier day of the same series is replaced", () => {
    const tasks = [
      arrived,
      day("untouched"),
      day("edited", { oneOff: true }),
      day("running", { state: "running" }),
      day("blocked", { state: "blocked" }),
      day("paused", { stateChangedAt: iso(0, 21) }),
      day("dueLater", { deadline: iso(1, 12) }),
      day("duePassed", { deadline: iso(1, 7) }),
      day("done", { state: "done" }),
      makeTask({ id: "otherSeries", repeat: { seriesId: "other", day: "2026-11-09" } }),
    ];
    expect(staleOccurrences(tasks, arrived, now).map((t) => t.id)).toEqual(["untouched", "duePassed"]);
  });
});

describe("edited days", () => {
  it("a change of what or when marks the day as edited; a time guess or an unchanged save doesn't", () => {
    const d0 = daily("Stretch", iso(0, 9));
    st().updateTask(d0.id, { estimateMinutes: 10 });
    const t = find(d0.id)!;
    st().updateTask(d0.id, { title: t.title, mode: t.mode, priority: t.priority, scheduledStart: t.scheduledStart, deadline: t.deadline });
    expect(find(d0.id)?.oneOff).toBeUndefined();
    st().updateTask(d0.id, { deadline: iso(0, 12) });
    expect(find(d0.id)?.oneOff).toBe(true);
    openAt(1, 7);
    expect(find(d0.id)).toBeTruthy();
    expect(keepReason(find(d0.id)!, Date.now())).toBe("edited");
  });

  it("moving a day in Google counts as an edit", () => {
    const d0 = daily("Stretch", iso(0, 9));
    st().applyGoogleTaskChanges([{ taskId: d0.id, start: iso(0, 10) }], []);
    expect(find(d0.id)?.oneOff).toBe(true);
  });

  it("a replaced day's Google event is kept as history: its link is dropped, not deleted", () => {
    const d0 = daily("Stretch", iso(0, 9));
    st().updateGoogle({ links: { evt1: { taskId: d0.id, kind: "block", hash: "h" } } });
    openAt(1, 7);
    expect(st().google.links).toEqual({});
  });

  it("a replaced day is never counted as finished", () => {
    daily("Stretch", iso(0, 9));
    openAt(1, 7);
    expect(st().events.some((e) => e.type === "task_completed")).toBe(false);
  });
});

describe("one task per day, across tabs and devices", () => {
  it("gives each day's task an id shared by every tab and device, the first day included", () => {
    const d0 = daily("Plan the day", iso(0, 7));
    expect(d0.id).toBe(`repeat-${d0.repeat!.seriesId}-${d0.repeat!.day}`);
    openAt(1, 8);
    const d1 = byTitle("Plan the day").find((t) => t.id !== d0.id)!;
    expect(d1.id).toBe(`repeat-${d0.repeat!.seriesId}-${d1.repeat!.day}`);
    // Opening again (or in a second tab) doesn't make another.
    openAt(1, 9);
    expect(byTitle("Plan the day")).toHaveLength(1);
  });

  it("two copies of one day (made at once before ids were shared): the untouched extra is removed, not archived", () => {
    const d0 = daily("Plan the day", iso(0, 7));
    openAt(1, 8);
    const mine = byTitle("Plan the day")[0];
    // The same day, made by another tab with its own id and brought in by sync.
    const other: Task = { ...mine, id: "from-other-tab", createdAt: iso(1, 8, 1), updatedAt: iso(1, 8, 1), stateChangedAt: iso(1, 8, 1) };
    useMios.setState((s) => ({ tasks: [...s.tasks, other] }));
    expect(byTitle("Plan the day")).toHaveLength(2);

    // Something waiting on the extra copy.
    const after = st().addTask({ title: "After planning", mode: "daily-life", priority: 3 });
    useMios.setState((s) => ({
      tasks: s.tasks.map((t) => (t.id === after.id ? { ...t, state: "blocked" as const, blockedBy: [{ id: "b1", kind: "task" as const, taskId: "from-other-tab" }] } : t)),
    }));

    openAt(1, 10);
    expect(byTitle("Plan the day").map((t) => t.id)).toEqual([mine.id]);
    // Only yesterday's real day is in History; the extra copy leaves no trace.
    expect(replaced()).toEqual([d0.id]);
    expect(st().archive.map((a) => a.task.id)).toEqual([d0.id]);
    // What waited on the extra now waits on the kept copy.
    expect(find(after.id)?.blockedBy).toEqual([{ id: "b1", kind: "task", taskId: mine.id }]);
  });

  it("keeps the copy that was worked on, even if it was made second", () => {
    daily("Plan the day", iso(0, 7));
    openAt(1, 8);
    const mine = byTitle("Plan the day")[0];
    const other: Task = { ...mine, id: "worked-on", createdAt: iso(1, 8, 1), updatedAt: iso(1, 8, 1), stateChangedAt: iso(1, 8, 1) };
    useMios.setState((s) => ({ tasks: [...s.tasks, other] }));
    clock(1, 9);
    st().setTaskState("worked-on", "running");

    openAt(1, 10);
    expect(byTitle("Plan the day").map((t) => t.id)).toEqual(["worked-on"]);
  });

  it("a deleted day stays deleted when MiOS opens again", () => {
    daily("Plan the day", iso(0, 7));
    openAt(1, 8);
    st().deleteTask(byTitle("Plan the day")[0].id);
    openAt(1, 12);
    expect(byTitle("Plan the day")).toHaveLength(0);
    // The next day still comes.
    openAt(2, 8);
    expect(byTitle("Plan the day")).toHaveLength(1);
  });

  it("two identical repeats made separately are two series: each gets its own task every day", () => {
    const a = daily("Plan the day", iso(0, 7));
    const b = daily("Plan the day", iso(0, 7));
    expect(a.repeat!.seriesId).not.toBe(b.repeat!.seriesId);
    expect(a.id).not.toBe(b.id);

    // Two tabs start from the same saved data and each make the next day on its own.
    const saved = structuredClone({ tasks: st().tasks, archive: st().archive, events: st().events });
    openAt(1, 8);
    const tabOne = byTitle("Plan the day").map((t) => t.id).sort();
    useMios.setState(structuredClone(saved));
    openAt(1, 8);
    const tabTwo = byTitle("Plan the day").map((t) => t.id).sort();
    // Same ids from both, so sync sees one task per series, not two.
    expect(tabTwo).toEqual(tabOne);

    const day1 = byTitle("Plan the day");
    expect(day1).toHaveLength(2);
    expect(new Set(day1.map((t) => t.repeat!.seriesId))).toEqual(new Set([a.repeat!.seriesId, b.repeat!.seriesId]));

    // Each series replaces only its own earlier day, and neither copy is taken for the other's duplicate.
    expect(replaced().sort()).toEqual([a.id, b.id].sort());
    openAt(2, 8);
    expect(byTitle("Plan the day")).toHaveLength(2);
    const day2 = byTitle("Plan the day");
    expect(day2.every((t) => t.repeat!.day === day2[0].repeat!.day && t.repeat!.day !== day1[0].repeat!.day)).toBe(true);
  });

  it("a copy that arrives later through sync is dropped straight away, keeping the shared-id one", () => {
    daily("Plan the day", iso(0, 7));
    clock(1, 0, 0);
    // An old-code tab made the day first, with a random id; it arrives through sync later.
    const series = st().repeats[0];
    openAt(1, 0, 2);
    const mine = byTitle("Plan the day")[0];
    expect(mine.id).toBe(`repeat-${series.id}-${mine.repeat!.day}`);
    const old: Task = { ...mine, id: "old-random-id", createdAt: iso(1, 0, 0), updatedAt: iso(1, 0, 0), stateChangedAt: iso(1, 0, 0) };
    useMios.setState((s) => ({ tasks: [...s.tasks, old] }));

    // What the app runs whenever tasks change: no need to wait for the next open.
    st().dropDuplicateDays();
    expect(byTitle("Plan the day").map((t) => t.id)).toEqual([mine.id]);
  });
});

describe("calendar items added every time, across tabs and devices", () => {
  const shift = (d: number): CalendarEvent => ({
    key: `team-standup@example.com|${iso(d, 9)}`,
    uid: "team-standup@example.com",
    recurring: true,
    title: "Standup",
    start: iso(d, 9),
    end: iso(d, 9, 15),
    allDay: false,
    sourceId: "x",
  });
  const setUp = () => {
    st().importCalendar({ fileName: "work.ics", events: [shift(0), shift(1), shift(2)] });
    st().sortCalendarItems([{ eventKey: shift(0).key, choice: "task", scope: "series", mode: "work", timing: "start" }]);
  };
  const standups = () => byTitle("Standup").filter((t) => t.state !== "done");

  it("two tabs adding today's occurrence make the same task", () => {
    setUp();
    const saved = structuredClone({ tasks: st().tasks, archive: st().archive, events: st().events, calendarDecisions: st().calendarDecisions });
    openAt(1, 8);
    const tabOne = standups().map((t) => t.id);
    useMios.setState(structuredClone(saved));
    openAt(1, 8);
    expect(standups().map((t) => t.id)).toEqual(tabOne);
    expect(tabOne).toEqual([calendarTaskId(shift(1).key)]);
  });

  it("shared ids stay distinct and valid as Google event ids", () => {
    const a = calendarTaskId(shift(1).key);
    const b = calendarTaskId(shift(2).key);
    expect(a).not.toBe(b);
    expect(googleEventId("block", a)).not.toBe(googleEventId("block", b));
    expect(googleEventId("block", a)).toMatch(/^[0-9a-v]{5,1024}$/);
  });

  it("an old-style extra copy of an occurrence is dropped, keeping the shared-id one", () => {
    setUp();
    openAt(1, 8);
    const mine = standups().find((t) => t.source?.eventKey === shift(1).key)!;
    const old: Task = { ...mine, id: "old-random-id", createdAt: iso(1, 7, 59), updatedAt: iso(1, 7, 59), stateChangedAt: iso(1, 7, 59) };
    useMios.setState((s) => ({ tasks: [...s.tasks, old] }));
    st().dropDuplicateDays();
    expect(standups().filter((t) => t.source?.eventKey === shift(1).key).map((t) => t.id)).toEqual([mine.id]);
  });
});

describe("the background AI review", () => {
  it("hears about activity done in this tab, never activity arriving from another tab or device", () => {
    const heard: string[] = [];
    const stop = onLocalEvents((events) => heard.push(...events.map((e) => e.type)));
    st().addTask({ title: "Here", mode: "daily-life", priority: 3 });
    expect(heard).toEqual(["task_created"]);

    // Another tab's or device's activity arrives through storage or sync.
    const arrived = { type: "task_created", at: iso(0, 9), stage: "child", taskId: "elsewhere", mode: "daily-life", isInterrupt: false } as const;
    useMios.setState((s) => ({ events: [...s.events, arrived] }));
    expect(heard).toEqual(["task_created"]);
    stop();
  });
});
