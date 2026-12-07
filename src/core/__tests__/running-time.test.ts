import { describe, expect, it } from "vitest";
import { currentRunMinutes, deleteTaskQuestion, pausedRunMinutes, runningIntervals, runningNow, runningSpans, timeOnTasks, type MiosEvent } from "@/core";

const at = (h: number, m = 0) => new Date(2026, 11, 7, h, m).toISOString();
const ms = (h: number, m = 0) => new Date(2026, 11, 7, h, m).getTime();
const ev = (type: MiosEvent["type"], when: string, extra: object = {}, taskId = "t") => ({ type, at: when, stage: "adult", taskId, ...extra }) as MiosEvent;
const start = (h: number, m = 0, id = "t") => ev("task_state_changed", at(h, m), { from: "ready", to: "running" }, id);
const finish = (h: number, m = 0, id = "t") => ev("task_state_changed", at(h, m), { from: "running", to: "done" }, id);
const stop = (h: number, m = 0, id = "t") => ev("task_state_changed", at(h, m), { from: "running", to: "ready" }, id);
const corrected = (h: number, from: number, to: number) => ev("time_checked", at(h), { outcome: "corrected", fromMinutes: from, toMinutes: to, where: "finish_check" });
const pairs = (events: MiosEvent[], now = ms(23), isRunning?: (id: string) => boolean) => runningSpans(events, now, isRunning).map((s) => [s.start, s.end]);

describe("deleting a Running task", () => {
  it("drops its current run, so it no longer counts up to now", () => {
    const events = [start(9), ev("task_deleted", at(10), { wasRunning: true })];
    expect(pairs(events)).toEqual([]);
  });

  it("keeps earlier runs the person stopped themselves", () => {
    const events = [start(8), stop(8, 30), start(9), ev("task_deleted", at(10), { wasRunning: true })];
    expect(pairs(events)).toEqual([[ms(8), ms(8, 30)]]);
  });

  it("a task deleted before deletions were logged stops counting once it's gone from the task list", () => {
    const events = [start(9), start(9, 0, "other")];
    const isRunning = runningNow([{ id: "other", state: "running" }]);
    expect(runningSpans(events, ms(12), isRunning)).toEqual([{ taskId: "other", start: ms(9), end: ms(12) }]);
    // The Focus and Energy drain reads the same log.
    expect(runningIntervals(events, ms(12), isRunning)).toEqual([{ start: ms(9), end: ms(12) }]);
  });

  it("a paused one loses its last run, the one that ended when it was paused", () => {
    const events = [start(8), ev("task_paused", at(8, 30)), ev("task_resumed", at(9)), ev("task_paused", at(9, 40)), ev("task_deleted", at(11), { wasRunning: true })];
    expect(pairs(events)).toEqual([[ms(8), ms(8, 30)]]);
  });

  it("a paused task put back in the queue and deleted later keeps its time", () => {
    const events = [start(8), ev("task_paused", at(8, 30)), stop(9), ev("task_deleted", at(11), { wasRunning: false })];
    expect(pairs(events)).toEqual([[ms(8), ms(8, 30)]]);
  });

  it("a paused task deleted before deletions were logged loses its last run once it's gone from Running", () => {
    const events = [start(8), ev("task_paused", at(8, 30))];
    expect(pairs(events, ms(12), runningNow([]))).toEqual([]);
    // Still paused in the task list: its time stays.
    expect(pairs(events, ms(12), runningNow([{ id: "t", state: "running" }]))).toEqual([[ms(8), ms(8, 30)]]);
  });

  it("is gone from Activity's time on tasks", () => {
    const events = [start(9), ev("task_deleted", at(11), { wasRunning: true }), start(13, 0, "b"), finish(14, 0, "b")];
    const day = new Date(2026, 11, 7).getTime();
    expect(timeOnTasks("day", day, events, () => "work", ms(23)).total).toBe(60);
  });
});

describe("correcting a finished task's time", () => {
  it("shorter: the extra comes off the end", () => {
    expect(pairs([start(9), finish(12), corrected(12, 180, 60)])).toEqual([[ms(9), ms(10)]]);
  });

  it("shorter than the last run: earlier runs are cut too, from the end", () => {
    const events = [start(8), stop(9), start(10), finish(10, 30), corrected(11, 90, 45)];
    expect(pairs(events)).toEqual([[ms(8), ms(8, 45)]]);
  });

  it("longer: the first run starts earlier", () => {
    const events = [start(9), stop(9, 30), start(10), finish(10, 30), corrected(11, 60, 90)];
    expect(pairs(events)).toEqual([
      [ms(8, 30), ms(9, 30)],
      [ms(10), ms(10, 30)],
    ]);
  });

  it("only changes runs that ended before the correction, and kept or skipped checks change nothing", () => {
    const kept = ev("time_checked", at(12), { outcome: "kept", fromMinutes: 60, toMinutes: 60, where: "review" });
    expect(pairs([start(9), finish(10), kept, start(13), finish(14)])).toEqual([
      [ms(9), ms(10)],
      [ms(13), ms(14)],
    ]);
    expect(pairs([start(9), finish(10), corrected(12, 60, 30), start(13), finish(14)])).toEqual([
      [ms(9), ms(9, 30)],
      [ms(13), ms(14)],
    ]);
  });

  it("shows in Activity's totals", () => {
    const day = new Date(2026, 11, 7).getTime();
    expect(timeOnTasks("day", day, [start(9), finish(12), corrected(12, 180, 60)], () => "work", ms(23)).total).toBe(60);
  });
});

describe("the delete warning", () => {
  const now = ms(10, 20);
  it("names the current run for a task running right now", () => {
    const task = { id: "t", title: "Report", state: "running" as const, runningSince: at(9) };
    expect(currentRunMinutes(task, now)).toBe(80);
    expect(deleteTaskQuestion(task, now, [])).toBe(
      'Delete "Report"? It\'s running: the 1 h 20 min since you started it will be removed from your time log (Activity and the Focus and Energy drain).',
    );
  });

  it("names the last run for a paused task", () => {
    const events = [start(9), ev("task_paused", at(9, 40))];
    const task = { id: "t", title: "Report", state: "running" as const, pausedAt: at(9, 40) };
    expect(pausedRunMinutes(task, events)).toBe(40);
    expect(deleteTaskQuestion(task, now, events)).toBe(
      "Delete \"Report\"? It's paused: the 40 min it ran before you paused it will be removed from your time log (Activity and the Focus and Energy drain).",
    );
    // Without the run in the log, it still warns.
    expect(deleteTaskQuestion(task, now, [])).toContain("It's paused: the time it ran before you paused it will be removed");
  });

  it("is a plain question for a task in the queue", () => {
    expect(deleteTaskQuestion({ id: "t", title: "Report", state: "ready" }, now, [])).toBe('Delete "Report"?');
  });
});
