import type { MiosEvent } from "./events";
import type { Task } from "./types";

/**
 * The running-time log: when each task was Running, rebuilt from the event
 * log. Activity, Progress and the Focus and Energy drain all read it, so they
 * always agree.
 *
 * - A task still running counts up to `now`.
 * - Deleting a Running task drops its current run: it usually wasn't being
 *   worked on. Earlier runs, stopped by the person, stay.
 * - A corrected finish time changes the log too. Shorter: the extra comes off
 *   the end (finish was clicked late). Longer: the first run starts that much
 *   earlier (Start was clicked late).
 */

export interface TaskSpan {
  taskId: string;
  start: number;
  end: number;
}

const MINUTE_MS = 60_000;

/** Apply a corrected time (`minutes` more, or fewer when negative) to a task's runs that ended by `at`. */
const correct = (spans: TaskSpan[], taskId: string, at: number, minutes: number) => {
  const mine = spans.filter((s) => s.taskId === taskId && s.end <= at).sort((a, b) => a.start - b.start);
  if (!mine.length || !minutes) return;
  if (minutes > 0) {
    mine[0].start -= minutes * MINUTE_MS;
    return;
  }
  let cut = -minutes * MINUTE_MS;
  for (let i = mine.length - 1; i >= 0 && cut > 0; i--) {
    const take = Math.min(cut, mine[i].end - mine[i].start);
    mine[i].end -= take;
    cut -= take;
  }
};

/**
 * When each task was Running. `isRunning`, when given, says whether a task is
 * Running now: a run still open for a task that isn't is dropped, since that
 * task was deleted while running before deletions were logged.
 */
export const runningSpans = (events: readonly MiosEvent[], now: number, isRunning?: (taskId: string) => boolean): TaskSpan[] => {
  const open = new Map<string, number>();
  const out: TaskSpan[] = [];
  const close = (taskId: string, end: number) => {
    const start = open.get(taskId);
    if (start !== undefined) out.push({ taskId, start, end });
    open.delete(taskId);
  };
  for (const e of events) {
    const t = Date.parse(e.at);
    switch (e.type) {
      case "task_resumed":
        open.set(e.taskId, t);
        break;
      case "task_paused":
        close(e.taskId, t);
        break;
      case "task_deleted":
        // The current run is dropped, not closed.
        open.delete(e.taskId);
        break;
      case "task_state_changed":
        if (e.to === "running") open.set(e.taskId, t);
        else if (e.from === "running") close(e.taskId, t);
        break;
      case "time_checked":
        if (e.outcome === "corrected") correct(out, e.taskId, t, e.toMinutes - e.fromMinutes);
        break;
    }
  }
  for (const [taskId, start] of open) if (!isRunning || isRunning(taskId)) out.push({ taskId, start, end: now });
  return out.filter((s) => s.end > s.start);
};

/** Whether each task is Running now, for `runningSpans`. */
export const runningNow = (tasks: readonly Pick<Task, "id" | "state">[]): ((taskId: string) => boolean) => {
  const ids = new Set(tasks.filter((t) => t.state === "running").map((t) => t.id));
  return (id) => ids.has(id);
};

/** A Running (not paused) task's current run in minutes, or null when it isn't running. */
export const currentRunMinutes = (task: Pick<Task, "state" | "runningSince" | "pausedAt">, now: number): number | null =>
  task.state === "running" && task.runningSince && !task.pausedAt ? Math.max(0, Math.round((now - Date.parse(task.runningSince)) / MINUTE_MS)) : null;

const durationText = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`);

/** The delete confirmation, with the warning for a task running right now. */
export const deleteTaskQuestion = (task: Pick<Task, "title" | "state" | "runningSince" | "pausedAt">, now: number): string => {
  const run = currentRunMinutes(task, now);
  const ask = `Delete "${task.title}"?`;
  return run === null
    ? ask
    : `${ask} It's running: the ${run >= 1 ? `${durationText(run)} ` : "time "}since you started it will be removed from your time log (Activity and the Focus and Energy drain).`;
};
