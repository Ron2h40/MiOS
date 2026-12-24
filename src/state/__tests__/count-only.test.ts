import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeRecent, isB8Trigger } from "@/ai/backgroundLog";
import { evaluateGate, isCountOnly, recordsOn, summarize, timeline, type MiosEvent } from "@/core";
import { day, generate, iso } from "@/core/__tests__/history-fixture";
import { useMios } from "../store";

const st = () => useMios.getState();
const at = (h: number) => new Date(2026, 11, 24, h).toISOString();
const counted = () =>
  st()
    .events.filter(isCountOnly)
    .map((e) => (e.type === "task_scheduled" ? { type: e.type, taskId: e.taskId, change: e.change } : { type: e.type, kind: e.kind }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 24, 8));
  st().reset();
});
afterEach(() => vi.useRealTimers());

describe("scheduling by hand", () => {
  it("logs a start set, moved and cleared, and nothing when it stays the same", () => {
    const t = st().addTask({ title: "Essay", mode: "work", priority: 3 });
    expect(counted()).toEqual([]);
    st().updateTask(t.id, { scheduledStart: at(10) });
    st().updateTask(t.id, { scheduledStart: at(10), title: "Essay 2" });
    st().updateTask(t.id, { title: "Essay 3" });
    st().updateTask(t.id, { scheduledStart: at(12) });
    st().updateTask(t.id, { scheduledStart: undefined });
    expect(counted().map((e) => "change" in e && e.change)).toEqual(["set", "moved", "cleared"]);
  });

  it("logs a start typed on a new task, and once for a whole repeat", () => {
    const t = st().addTask({ title: "Gym", mode: "daily-life", priority: 3, scheduledStart: at(9) });
    const r = st().addRepeatingTask({ title: "Journal", mode: "daily-life", priority: 3, scheduledStart: at(21) }, { kind: "daily" });
    const both = [
      { type: "task_scheduled", taskId: t.id, change: "set" },
      { type: "task_scheduled", taskId: r.id, change: "set" },
    ];
    expect(counted()).toEqual(both);
    // The next day's copy is made by MiOS, not planned by hand.
    vi.setSystemTime(new Date(2026, 11, 25, 8));
    expect(st().runDaily()).toBeGreaterThan(0);
    expect(counted()).toEqual(both);
  });

  it("doesn't log plans from the AI or Google Calendar", () => {
    const t = st().addTask({ title: "Essay", mode: "work", priority: 3 });
    st().resolveAiSchedule([{ taskId: t.id, start: at(10) }], "accepted");
    st().applyGoogleTaskChanges([{ taskId: t.id, start: at(15) }], []);
    expect(counted()).toEqual([]);
  });
});

describe("Resources use", () => {
  it("logs only the broad kind, and never which medicine or that it was nicotine", () => {
    st().logResource("coffee");
    st().logResource("sleep", { hours: 8 });
    st().logResource("methylphenidate-ir");
    st().logResource("cigarette");
    expect(counted()).toEqual([
      { type: "resource_logged", kind: "drink" },
      { type: "resource_logged", kind: "sleep" },
      { type: "resource_logged", kind: "other" },
      { type: "resource_logged", kind: "other" },
    ]);
    expect(st().resourceEntries).toHaveLength(4);
  });
});

describe("count-only events change nothing else", () => {
  const { events, tasks } = generate();
  // One of each on every day, active or not, right through the history.
  const extra: MiosEvent[] = [];
  for (let d = day(2026, 8, 1); d < day(2026, 11, 16); d += 86_400_000) {
    extra.push({ type: "resource_logged", at: iso(d + 13 * 3_600_000), stage: "child", kind: "drink" });
    extra.push({ type: "task_scheduled", at: iso(d + 14 * 3_600_000), stage: "teen", taskId: "g1", change: "set" });
  }
  const mixed = [...events, ...extra].sort((a, b) => a.at.localeCompare(b.at));

  it("leaves month summaries, records and stage progress as they were", () => {
    const month = (es: MiosEvent[]) => summarize({ from: day(2026, 10, 1), to: day(2026, 11, 1), events: es, tasks, modeOf: () => "work" });
    expect(month(mixed)).toEqual(month(events));
    // In the first few days, extra active days would let records start sooner.
    for (let d = 1; d <= 20; d++) {
      const k = `2026-08-${String(d).padStart(2, "0")}`;
      expect(recordsOn(mixed, k)).toEqual(recordsOn(events, k));
    }
    const gate = (es: MiosEvent[]) => evaluateGate(es, "teen", iso(day(2026, 9, 14)), iso(day(2026, 11, 16)));
    expect(gate(mixed)).toEqual(gate(events));
  });

  it("never reach the AI or the timeline", () => {
    const byId = new Map(tasks.map((t) => [t.id, t]));
    expect(extra.some(isB8Trigger)).toBe(false);
    expect(describeRecent(mixed, byId)).toEqual(describeRecent(events, byId));
    const look = { title: () => "x", mode: () => "work" as const, task: () => undefined };
    expect(timeline({ events: extra, entries: [], items: new Map(), medLogs: [], meds: [], look })).toEqual([]);
  });
});
