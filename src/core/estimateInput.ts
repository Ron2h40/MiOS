import type { Task, TaskModeId } from "./types";

/**
 * What the AI time estimate learns from, worked out by MiOS so the model gets
 * counted facts: past tasks most like this one, and the user's guessing habit
 * in each mode.
 */

/** How close a past task is to the one being estimated, closest first. */
export type EstimateMatch = "same task" | "similar" | "same mode" | "recent";

export interface EstimateExample {
  title: string;
  mode: TaskModeId;
  /** The user's guess, in minutes. */
  estimate: number;
  /** How long it really took, in minutes. */
  actual: number;
  match: EstimateMatch;
  /** The user's own look-back answers on it, if any. */
  lookBack?: string[];
}

export interface ModeHabit {
  mode: TaskModeId;
  /** How many timed tasks this is counted from. */
  tasks: number;
  /** Actual time ÷ guess, the middle value: 1.3 means tasks usually took 30% longer than guessed. */
  usualRatio: number;
}

/** How many past tasks go to the AI. */
export const ESTIMATE_EXAMPLE_COUNT = 10;
/** Look-back answers per past task, and how long each may be. */
const LOOK_BACK_ANSWERS = 2;
const LOOK_BACK_CHARS = 200;

const timed = (t: Task) => t.state === "done" && !!t.estimateMinutes && t.actualMinutes > 0 && !!t.completedAt;

const normal = (title: string) => title.toLowerCase().replace(/\s+/g, " ").trim();

/** Little words that say nothing about the work. */
const FILLER = new Set(["the", "and", "for", "with", "from", "about", "into", "onto", "this", "that", "your", "our", "my", "some", "all"]);

/** The words of a title: Latin words of 3+ letters (not little filler words), and pairs of characters in Chinese, Japanese or Korean text. */
export const titleWords = (title: string): Set<string> => {
  const words = new Set<string>();
  for (const run of title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(run)) {
      if (run.length === 1) words.add(run);
      for (let i = 0; i + 1 < run.length; i++) words.add(run.slice(i, i + 2));
    } else if (run.length >= 3 && !FILLER.has(run)) words.add(run);
  }
  return words;
};

/** Share of the smaller title's words that the other title has too (0 to 1). */
const overlap = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / Math.min(a.size, b.size);
};

const matchOf = (target: Pick<Task, "title" | "mode" | "repeat">, words: Set<string>, t: Task): EstimateMatch => {
  if ((target.repeat && t.repeat?.seriesId === target.repeat.seriesId) || normal(t.title) === normal(target.title)) return "same task";
  if (overlap(words, titleWords(t.title)) >= 0.5) return "similar";
  return t.mode === target.mode ? "same mode" : "recent";
};

const RANK: Record<EstimateMatch, number> = { "same task": 0, similar: 1, "same mode": 2, recent: 3 };

/** Take the user's medicine names out of their own words before they go to the AI. */
export const withoutMedNames = (text: string, medNames: readonly string[]): string =>
  medNames
    .filter((n) => n.trim().length >= 2)
    .reduce((s, n) => s.replace(new RegExp(n.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "a medicine"), text);

const lookBackOf = (t: Task, medNames: readonly string[]): string[] | undefined => {
  if (!t.review || t.review.skipped) return undefined;
  const answered = t.review.answers.filter((a) => a.answer.trim()).slice(0, LOOK_BACK_ANSWERS);
  if (!answered.length) return undefined;
  return answered.map((a) => withoutMedNames(`${a.question} ${a.answer.trim()}`, medNames).slice(0, LOOK_BACK_CHARS));
};

/**
 * The past timed tasks most like `target`: the same task first (an earlier day
 * of a repeating task, or the same title), then similar titles, then the same
 * mode, then the latest of the rest; newest first within each. Look-back
 * answers come along for the same and similar ones.
 */
export const estimateExamples = (
  target: Pick<Task, "id" | "title" | "mode" | "repeat">,
  past: readonly Task[],
  medNames: readonly string[] = [],
  n = ESTIMATE_EXAMPLE_COUNT,
): EstimateExample[] => {
  const words = titleWords(target.title);
  return past
    .filter((t) => timed(t) && t.id !== target.id)
    .map((t) => ({ t, match: matchOf(target, words, t) }))
    .sort((a, b) => RANK[a.match] - RANK[b.match] || b.t.completedAt!.localeCompare(a.t.completedAt!))
    .slice(0, n)
    .map(({ t, match }) => {
      const lookBack = match === "same task" || match === "similar" ? lookBackOf(t, medNames) : undefined;
      return {
        title: t.title,
        mode: t.mode,
        estimate: t.estimateMinutes!,
        actual: Math.round(t.actualMinutes),
        match,
        ...(lookBack ? { lookBack } : {}),
      };
    });
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The user's guessing habit in each mode, from their past timed tasks; most-counted mode first. */
export const modeHabits = (past: readonly Task[]): ModeHabit[] => {
  const by = new Map<TaskModeId, number[]>();
  for (const t of past.filter(timed)) by.set(t.mode, [...(by.get(t.mode) ?? []), t.actualMinutes / t.estimateMinutes!]);
  return [...by]
    .map(([mode, ratios]) => ({ mode, tasks: ratios.length, usualRatio: Math.round(median(ratios) * 100) / 100 }))
    .sort((a, b) => b.tasks - a.tasks);
};
