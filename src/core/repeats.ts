import type { ISODateTime, Priority, Task, TaskModeId } from "./types";

/**
 * Repeating tasks made in MiOS. A series is a template plus a pattern. Each
 * occurrence becomes a normal task on its own day (the first time MiOS opens
 * that day), so every occurrence counts on its own for on-time rate, streak
 * and stats. Times repeat exactly: the planned start keeps its clock time and
 * the deadline keeps the same distance from the day it belongs to. A day that
 * needs something different is changed on that day's task. The time guess is
 * not copied: each occurrence is guessed fresh, so time-guess training (A9)
 * only ever measures real guesses.
 */

export type RepeatPattern =
  | { kind: "daily" }
  | { kind: "weekdays" }
  /** 0 = Sunday … 6 = Saturday. */
  | { kind: "weekly"; days: number[] }
  /** Same date each month; months without it use their last day. */
  | { kind: "monthly" };

export interface RepeatSeries {
  id: string;
  template: { title: string; mode: TaskModeId; priority: Priority };
  pattern: RepeatPattern;
  /** Local "YYYY-MM-DD" of the first occurrence (the task the series was made from). */
  anchorDay: string;
  /** Minutes from the occurrence day's midnight. Deadlines may land days later. */
  startMinutes?: number;
  deadlineMinutes?: number;
  /** Last day (inclusive), local "YYYY-MM-DD". */
  until?: string;
  stoppedAt?: ISODateTime;
  createdAt: ISODateTime;
}

const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDay = (day: string): Date => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const minutesIntoDay = (iso: ISODateTime, day: Date): number => Math.round((Date.parse(iso) - day.getTime()) / 60_000);

/** A moment on a local day, by minutes from its midnight. Keeps clock time across daylight-saving changes. */
const atMinutes = (day: Date, minutes: number): ISODateTime =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes).toISOString();

/** The day a task belongs to: its planned start, else its deadline, else today. */
export const anchorDayOf = (task: Pick<Task, "scheduledStart" | "deadline">, now: number): string =>
  keyOf(new Date(task.scheduledStart ? Date.parse(task.scheduledStart) : task.deadline ? Date.parse(task.deadline) : now));

/** Build a series from the first task's own times. */
export const makeSeries = (
  task: Pick<Task, "title" | "mode" | "priority" | "scheduledStart" | "deadline">,
  pattern: RepeatPattern,
  opts: { id: string; now: number; until?: string },
): RepeatSeries => {
  const anchorDay = anchorDayOf(task, opts.now);
  const day = parseDay(anchorDay);
  return {
    id: opts.id,
    template: { title: task.title, mode: task.mode, priority: task.priority },
    pattern,
    anchorDay,
    ...(task.scheduledStart ? { startMinutes: minutesIntoDay(task.scheduledStart, day) } : {}),
    ...(task.deadline ? { deadlineMinutes: minutesIntoDay(task.deadline, day) } : {}),
    ...(opts.until ? { until: opts.until } : {}),
    createdAt: new Date(opts.now).toISOString(),
  };
};

const lastDayOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();

/** Does the series have an occurrence on this local day? (The anchor day itself is the original task.) */
export const occursOn = (series: RepeatSeries, day: string): boolean => {
  if (day <= series.anchorDay) return false;
  if (series.until && day > series.until) return false;
  if (series.stoppedAt && day > keyOf(new Date(series.stoppedAt))) return false;
  const d = parseDay(day);
  const p = series.pattern;
  switch (p.kind) {
    case "daily":
      return true;
    case "weekdays":
      return d.getDay() >= 1 && d.getDay() <= 5;
    case "weekly":
      return p.days.includes(d.getDay());
    case "monthly": {
      const want = parseDay(series.anchorDay).getDate();
      return d.getDate() === Math.min(want, lastDayOfMonth(d));
    }
  }
};

export interface Occurrence {
  seriesId: string;
  day: string;
  title: string;
  mode: TaskModeId;
  priority: Priority;
  scheduledStart?: ISODateTime;
  deadline?: ISODateTime;
}

export const occurrenceOn = (series: RepeatSeries, day: string): Occurrence => {
  const d = parseDay(day);
  return {
    seriesId: series.id,
    day,
    title: series.template.title,
    mode: series.template.mode,
    priority: series.template.priority,
    ...(series.startMinutes !== undefined ? { scheduledStart: atMinutes(d, series.startMinutes) } : {}),
    ...(series.deadlineMinutes !== undefined ? { deadline: atMinutes(d, series.deadlineMinutes) } : {}),
  };
};

/**
 * The id of one day's task. Every tab and device makes the same id for the
 * same day, so when two make it at once, sync keeps one task instead of two.
 */
export const occurrenceTaskId = (seriesId: string, day: string): string => `repeat-${seriesId}-${day}`;

/** A 53-bit string hash (cyrb53), as hex. Same input, same output, on every device. */
const hash53 = (s: string, seed: number): string => {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
};

/**
 * The id of the task an "always add" calendar item makes for one occurrence,
 * shared by every tab and device like a repeat's day. A hash of the item's key,
 * since keys carry characters Google event ids can't hold.
 */
export const calendarTaskId = (eventKey: string): string => `calendar-${hash53(eventKey, 1)}${hash53(eventKey, 2)}`;

/**
 * Occurrences due today that don't have their task yet. Missed days are not
 * caught up. `archived`: tasks deleted or replaced, so a deleted day stays deleted.
 */
export const dueOccurrences = (
  series: readonly RepeatSeries[],
  tasks: readonly Task[],
  now: number,
  archived: readonly Task[] = [],
): Occurrence[] => {
  const today = keyOf(new Date(now));
  const made = new Set([...tasks, ...archived].filter((t) => t.repeat).map((t) => `${t.repeat!.seriesId}|${t.repeat!.day}`));
  return series.filter((s) => occursOn(s, today) && !made.has(`${s.id}|${today}`)).map((s) => occurrenceOn(s, today));
};

/** Upcoming occurrences (after today) within the next `days` days, for previews. */
export const upcomingOccurrences = (series: readonly RepeatSeries[], now: number, days: number): Occurrence[] => {
  const out: Occurrence[] = [];
  const base = new Date(now);
  for (let i = 1; i <= days; i++) {
    const day = keyOf(new Date(base.getFullYear(), base.getMonth(), base.getDate() + i));
    for (const s of series) if (occursOn(s, day)) out.push(occurrenceOn(s, day));
  }
  return out;
};

/** True when every occurrence would be late the moment it starts. */
export const deadlineNotAfterStart = (t: Pick<Task, "scheduledStart" | "deadline">): boolean =>
  !!t.scheduledStart && !!t.deadline && Date.parse(t.deadline) <= Date.parse(t.scheduledStart);

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export const describePattern = (p: RepeatPattern, anchorDay?: string): string => {
  switch (p.kind) {
    case "daily":
      return "Every day";
    case "weekdays":
      return "Every weekday";
    case "weekly":
      return p.days.length === 7 ? "Every day" : `Every ${[...p.days].sort().map((d) => DAY_NAMES[d]).join(", ")}`;
    case "monthly":
      return anchorDay ? `Monthly on day ${parseDay(anchorDay).getDate()}` : "Monthly";
  }
};

// ---------------------------------------------------------------------------
// Replacing unfinished days
// ---------------------------------------------------------------------------

/** Tasks of the same series share this key: a MiOS repeat, or a repeating calendar item. */
export const seriesKeyOf = (t: Pick<Task, "repeat" | "source">): string | undefined =>
  t.repeat ? `mios:${t.repeat.seriesId}` : t.source?.recurring ? `calendar:${t.source.uid}` : undefined;

/** The local day a task belongs to. */
const taskDay = (t: Task): string =>
  t.repeat?.day ?? keyOf(new Date(Date.parse(t.scheduledStart ?? t.deadline ?? t.createdAt)));

/**
 * Why an unfinished day of a series stays when the next one arrives, or
 * undefined if it can be replaced. A day is only replaced when nobody has
 * touched it: still in Ready, its state never changed since it was made (so
 * never started, paused, blocked, unblocked or reopened), not edited by hand,
 * and past its deadline if it has one (an overnight day isn't cut short).
 */
export type KeepReason = "edited" | "running" | "blocked" | "worked-on" | "not-due-yet";

export const keepReason = (t: Task, now: number): KeepReason | undefined => {
  if (t.oneOff) return "edited";
  if (t.state === "running") return "running";
  if (t.state === "blocked") return "blocked";
  if (t.stateChangedAt !== t.createdAt) return "worked-on";
  if (t.deadline && Date.parse(t.deadline) > now) return "not-due-yet";
  return undefined;
};

/** One task per occurrence: a MiOS repeat's day, or one occurrence of a calendar item. */
const occurrenceOf = (t: Task): { key: string; sharedId: string } | undefined =>
  t.repeat
    ? { key: `repeat|${t.repeat.seriesId}|${t.repeat.day}`, sharedId: occurrenceTaskId(t.repeat.seriesId, t.repeat.day) }
    : t.source?.kind === "calendar" && t.source.eventKey
      ? { key: `calendar|${t.source.eventKey}`, sharedId: calendarTaskId(t.source.eventKey) }
      : undefined;

/**
 * A repeat day or calendar occurrence just as it was made: still in Ready,
 * its state never changed and not edited by hand. Every device makes the same
 * one, so another device's copy of it always knows at least as much.
 */
export const isUntouchedCopy = (t: Task): boolean =>
  !!occurrenceOf(t) && t.state === "ready" && !t.oneOff && t.stateChangedAt === t.createdAt;

/** Untouched copies of days already deleted or replaced (in `archive`), made by a device that hadn't heard yet. */
export const deletedCopies = (tasks: readonly Task[], archived: readonly Task[]): Set<string> => {
  const gone = new Set(archived.map((t) => t.id));
  return new Set(tasks.filter((t) => gone.has(t.id) && isUntouchedCopy(t)).map((t) => t.id));
};

/**
 * Extra copies of one occurrence (a repeat's day, or a calendar item's
 * occurrence) made by a tab or device still on the old random ids, mapped to
 * the copy that stays. The copy kept is one that's been worked on, else the
 * one with the shared id (so every device keeps the same one), else the first
 * made; only untouched extras go.
 */
export const duplicateOccurrences = (tasks: readonly Task[]): Map<string, string> => {
  const groups = new Map<string, Task[]>();
  for (const t of tasks) {
    const o = occurrenceOf(t);
    if (o) groups.set(o.key, [...(groups.get(o.key) ?? []), t]);
  }
  const out = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const shared = (t: Task) => (t.id === occurrenceOf(t)!.sharedId ? 0 : 1);
    const sorted = [...group].sort((a, b) => shared(a) - shared(b) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const keep = sorted.find((t) => !isUntouchedCopy(t)) ?? sorted[0];
    for (const t of sorted) if (t !== keep && isUntouchedCopy(t)) out.set(t.id, keep.id);
  }
  return out;
};

/** Earlier days of the same series that a newly arrived occurrence replaces. */
export const staleOccurrences = (tasks: readonly Task[], arrived: Task, now: number): Task[] => {
  const key = seriesKeyOf(arrived);
  if (!key) return [];
  const day = taskDay(arrived);
  return tasks.filter(
    (t) =>
      t.id !== arrived.id &&
      t.state === "ready" &&
      seriesKeyOf(t) === key &&
      taskDay(t) < day &&
      keepReason(t, now) === undefined,
  );
};

/** Fields whose change makes one day of a series its own. A time guess doesn't count. */
export const ONE_OFF_FIELDS = ["title", "mode", "priority", "deadline", "scheduledStart"] as const;
