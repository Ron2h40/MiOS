import type { MiosEvent } from "../events";
import type { Stage, Task, TaskModeId } from "../types";
import { makeTask } from "./fixtures";

/** Local time, so tests pass in any time zone. */
export const day = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
export const iso = (t: number) => new Date(t).toISOString();

/** A small seeded random generator, so the generated history is the same on every run. */
export const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

export interface History {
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
export const generate = (seed = 7): History => {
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

