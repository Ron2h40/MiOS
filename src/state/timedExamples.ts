"use client";

import { guessAccuracy, type GuessSample, type Task } from "@/core";
import { loadHeads, ownerNow, sealedDetails, useChunks } from "./chunkStore";

/** How many past timed tasks to show by default. */
export const ESTIMATE_EXAMPLES = 8;
/** How many past timed tasks the AI estimate picks its examples and habits from. */
export const ESTIMATE_POOL = 40;
/** How many sealed months back to look when the recent part has too few. */
const MONTHS_BACK = 3;

/**
 * The last `n` finished tasks that had a time guess, oldest first. When the
 * recent part has fewer (someone back after a long break), the latest
 * sealed months fill in. If they can't be read, the recent ones are used.
 */
export const timedExamples = async (tasks: readonly Task[], n = ESTIMATE_EXAMPLES): Promise<GuessSample[]> =>
  guessAccuracy(await timedTasks(tasks, n)).samples.slice(-n);

/**
 * The finished tasks with a time guess: all the recent ones, and when there are
 * fewer than `n`, the latest sealed months' too (up to 3 months back).
 */
export const timedTasks = async (tasks: readonly Task[], n: number): Promise<Task[]> => {
  const timed = (ts: readonly Task[]) => {
    const ids = new Set(guessAccuracy(ts).samples.map((x) => x.taskId));
    return ts.filter((t) => ids.has(t.id));
  };
  const recent = timed(tasks);
  if (recent.length >= n) return recent;
  try {
    await loadHeads();
    const { owner, heads } = useChunks.getState();
    if (!heads?.length || owner !== ownerNow()) return recent;
    const months = [...new Set(heads.map((h) => h.month))].sort().reverse().slice(0, MONTHS_BACK);
    const seen = new Set(tasks.map((t) => t.id));
    const older: Task[] = [];
    for (const month of months) {
      const details = await sealedDetails(heads.filter((h) => h.month === month).map((h) => h.id));
      for (const t of details.flatMap((d) => d.tasks)) {
        if (seen.has(t.id)) continue;
        seen.add(t.id);
        older.push(t);
      }
      if (timed(older).length + recent.length >= n) break;
    }
    return [...timed(older), ...recent];
  } catch {
    return recent;
  }
};
