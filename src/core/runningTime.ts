import type { MiosEvent } from "./events";
import type { Task } from "./types";

/**
 * The running-time log: when each task was Running, rebuilt from the event
 * log. Activity, Progress and the Focus and Energy drain all read it, so they
 * always agree.
 *
 * - A task still running counts up to `now`.
 * - Deleting a Running task drops its current run: it usually wasn't being
 *   worked on. A paused one (still in Running) loses its last run, the one
 *   that ended when it was paused. Earlier runs stay.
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
 * Running now: a run still open (or paused) for a task that isn't is dropped,
 * since that task was deleted from Running before deletions were logged.
 */
export const runningSpans = (events: readonly MiosEvent[], now: number, isRunning?: (taskId: string) => boolean): TaskSpan[] => {
  const open = new Map<string, number>();
  // A paused task's last run: still in Running, so deleting it drops this run.
  const paused = new Map<string, TaskSpan>();
  const out: TaskSpan[] = [];
  const close = (taskId: string, end: number) => {
    const start = open.get(taskId);
    open.delete(taskId);
    if (start === undefined) return undefined;
    const span = { taskId, start, end };
    out.push(span);
    return span;
  };
  const drop = (span: TaskSpan | undefined) => {
    if (span) span.end = span.start;
  };
  for (const e of events) {
    const t = Date.parse(e.at);
    switch (e.type) {
      case "task_resumed":
        paused.delete(e.taskId);
        open.set(e.taskId, t);
        break;
      case "task_paused": {
        const span = close(e.taskId, t);
        if (span) paused.set(e.taskId, span);
        break;
      }
      case "task_deleted":
        // The current run is dropped, not closed; a paused task loses the run it paused.
        open.delete(e.taskId);
        drop(paused.get(e.taskId));
        paused.delete(e.taskId);
        break;
      case "task_state_changed":
        paused.delete(e.taskId);
        if (e.to === "running") open.set(e.taskId, t);
        else if (e.from === "running") close(e.taskId, t);
        break;
      case "time_checked":
        if (e.outcome === "corrected") correct(out, e.taskId, t, e.toMinutes - e.fromMinutes);
        break;
    }
  }
  for (const [taskId, start] of open) if (!isRunning || isRunning(taskId)) out.push({ taskId, start, end: now });
  if (isRunning) for (const [taskId, span] of paused) if (!isRunning(taskId)) drop(span);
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

/** A paused task's last run (the one that ended when it was paused) in minutes, or null when it isn't paused or the run isn't in the log. */
export const pausedRunMinutes = (task: Pick<Task, "id" | "state" | "pausedAt">, events: readonly MiosEvent[]): number | null => {
  if (task.state !== "running" || !task.pausedAt) return null;
  const pausedAt = Date.parse(task.pausedAt);
  const run = runningSpans(events, pausedAt).findLast((s) => s.taskId === task.id && s.end <= pausedAt);
  return run ? Math.round((run.end - run.start) / MINUTE_MS) : null;
};

const durationText = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`);

const FROM_LOG = "will be removed from your time log (Activity and the Focus and Energy drain).";

/** The delete confirmation, with the warning for a task in Running, running or paused. */
export const deleteTaskQuestion = (
  task: Pick<Task, "id" | "title" | "state" | "runningSince" | "pausedAt">,
  now: number,
  events: readonly MiosEvent[],
): string => {
  const ask = `Delete "${task.title}"?`;
  if (task.state !== "running") return ask;
  if (task.pausedAt) {
    const ran = pausedRunMinutes(task, events);
    return `${ask} It's paused: the ${ran && ran >= 1 ? `${durationText(ran)} ` : "time "}it ran before you paused it ${FROM_LOG}`;
  }
  const run = currentRunMinutes(task, now);
  return `${ask} It's running: the ${run && run >= 1 ? `${durationText(run)} ` : "time "}since you started it ${FROM_LOG}`;
};
