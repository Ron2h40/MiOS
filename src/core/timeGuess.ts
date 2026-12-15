import type { SealedPart } from "./sealed";
import type { Task } from "./types";

/**
 * A9: time-guess training. The user guesses a task's time before starting;
 * MiOS logs the actual time and shows how close the guesses get.
 */

export interface GuessSample {
  taskId: string;
  title: string;
  completedAt: string;
  estimate: number;
  actual: number;
  /** actual / estimate; 1 is a perfect guess, 2 means it took twice as long. */
  ratio: number;
}

export interface GuessAccuracy {
  /** Timed tasks still kept in full (all of them until months are sealed), oldest first. */
  samples: GuessSample[];
  /** Every timed task, sealed months included. */
  count: number;
  /** Mean of |actual − estimate| / estimate, as a percentage. null with no data. */
  meanErrorPct: number | null;
  /** Same measure over the most recent `window` timed tasks, to show a trend. */
  recentErrorPct: number | null;
  /** > 1 means the user tends to underestimate. */
  medianRatio: number | null;
}

const median = (xs: readonly number[]): number | null => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length ? (s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2) : null;
};
const mean = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * How close guesses land. With sealed months, their tasks count through the
 * summary (ratios and the error sum); `tasks` then only adds the recent ones.
 */
export const guessAccuracy = (tasks: readonly Task[], window = 5, sealed?: SealedPart | null): GuessAccuracy => {
  const samples: GuessSample[] = tasks
    .filter((t) => t.state === "done" && t.estimateMinutes && t.completedAt && t.actualMinutes > 0)
    .filter((t) => !sealed || Date.parse(t.completedAt!) >= sealed.through)
    .map((t) => ({
      taskId: t.id,
      title: t.title,
      completedAt: t.completedAt!,
      estimate: t.estimateMinutes!,
      actual: t.actualMinutes,
      ratio: t.actualMinutes / t.estimateMinutes!,
    }))
    .sort((a, b) => a.completedAt.localeCompare(b.completedAt));

  const old = sealed?.all.guessRatios ?? [];
  const recentErrors = samples.map((s) => Math.abs(s.actual - s.estimate) / s.estimate);
  const count = old.length + samples.length;
  const errorSum = (sealed?.all.guessErrorSum ?? 0) + recentErrors.reduce((a, b) => a + b, 0);
  const lastErrors = [...old.slice(-window).map((r) => Math.abs(r - 1)), ...recentErrors].slice(-window);
  const recent = mean(lastErrors);

  return {
    samples,
    count,
    meanErrorPct: count ? (errorSum / count) * 100 : null,
    recentErrorPct: recent === null ? null : recent * 100,
    medianRatio: median([...old, ...samples.map((s) => s.ratio)]),
  };
};
