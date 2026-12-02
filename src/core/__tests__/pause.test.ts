import { describe, expect, it } from "vitest";
import { isPaused, pauseTask, resumeTask, runningIntervals, runningSpans, transition, wasWorkedOn, type MiosEvent } from "@/core";
import { makeTask } from "./fixtures";

const at = (h: number, m = 0) => new Date(2026, 11, 2, h, m).toISOString();
const ms = (h: number, m = 0) => new Date(2026, 11, 2, h, m).getTime();
const ok = <T,>(r: { ok: true; value: T } | { ok: false; error: string }) => {
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

describe("pausing a running task", () => {
  const running = makeTask({ state: "running", runningSince: at(9), actualMinutes: 10 });

  it("stays Running, stops the timer and keeps the time so far", () => {
    const paused = ok(pauseTask(running, at(9, 30)));
    expect(paused.state).toBe("running");
    expect(isPaused(paused)).toBe(true);
    expect(paused.actualMinutes).toBe(40);
    expect(paused.runningSince).toBeUndefined();
  });

  it("resuming starts the timer again, and the paused time isn't counted", () => {
    const paused = ok(pauseTask(running, at(9, 30)));
    const resumed = ok(resumeTask(paused, at(10, 30)));
    expect(isPaused(resumed)).toBe(false);
    expect(resumed.runningSince).toBe(at(10, 30));
    const done = ok(transition(resumed, "done", at(10, 45)));
    expect(done.actualMinutes).toBe(55);
  });

  it("finishing or going back to the queue while paused adds nothing and clears the pause", () => {
    const paused = ok(pauseTask(running, at(9, 30)));
    const done = ok(transition(paused, "done", at(12)));
    expect(done.actualMinutes).toBe(40);
    expect(done.pausedAt).toBeUndefined();
    const back = ok(transition(paused, "ready", at(12)));
    expect(back.state).toBe("ready");
    expect(back.pausedAt).toBeUndefined();
  });

  it("only a running task can be paused", () => {
    expect(pauseTask(makeTask({ state: "ready" }), at(9)).ok).toBe(false);
    expect(resumeTask(makeTask({ state: "ready" }), at(9)).ok).toBe(false);
  });

  it("time on the charts and the Activity page stops while paused", () => {
    const ev = (type: MiosEvent["type"], when: string, extra: object = {}) => ({ type, at: when, stage: "child", taskId: "t", ...extra }) as MiosEvent;
    const events = [
      ev("task_state_changed", at(9), { from: "ready", to: "running" }),
      ev("task_paused", at(9, 30)),
      ev("task_resumed", at(10, 30)),
      ev("task_state_changed", at(10, 45), { from: "running", to: "done" }),
    ];
    expect(runningSpans(events, ms(12)).map((s) => [s.start, s.end])).toEqual([
      [ms(9), ms(9, 30)],
      [ms(10, 30), ms(10, 45)],
    ]);
    expect(runningIntervals(events, ms(12))).toHaveLength(2);
    // Still paused at the end: nothing counts up to now.
    expect(runningSpans(events.slice(0, 2), ms(12))).toEqual([{ taskId: "t", start: ms(9), end: ms(9, 30) }]);
  });

  it("a task paused back to the queue offers Resume, not Start, and a fresh one offers Start", () => {
    const paused = ok(pauseTask(running, at(9, 30)));
    const back = ok(transition(paused, "ready", at(10)));
    expect(wasWorkedOn(back)).toBe(true);
    expect(wasWorkedOn(makeTask({ state: "ready" }))).toBe(false);
  });
});
