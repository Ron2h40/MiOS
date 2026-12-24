import type { MiosEvent } from "./events";
import { runningSpans, type TaskSpan } from "./runningTime";
import type { ArchivedTask } from "./history";
import type { DailyMed, MedLog } from "./meds";
import { TASK_MODES } from "./modes";
import type { ResourceEntry, ResourceItem } from "./resources";
import type { ISODateTime, Stage, Task, TaskModeId } from "./types";

/**
 * The Activity page: the all-time activity log, logged items and medicine
 * answers turned into a day or a week view and a readable timeline. Pure and
 * local: nothing here is sent anywhere.
 */

export type ActivityRange = "day" | "week";

const HOUR_MS = 3_600_000;

/** Local midnight of the day `t` falls on. */
export const startOfLocalDay = (t: number): number => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** Local midnight `n` days after the day `t` falls on (DST-safe). */
export const addLocalDays = (t: number, n: number): number => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
};

/**
 * The span a view covers. A day: its midnight to the next. A week: the 7 days
 * ending with the chosen day, so "this week" is always the last 7 days.
 */
export const activityWindow = (range: ActivityRange, day: number): { from: number; to: number } => {
  const end = addLocalDays(day, 1);
  return { from: range === "day" ? startOfLocalDay(day) : addLocalDays(day, -6), to: end };
};

/** The bucket edges a view's chart uses: 24 hours for a day, 7 local days for a week. */
export const bucketEdges = (range: ActivityRange, day: number): number[] => {
  const { from } = activityWindow(range, day);
  return range === "day"
    ? Array.from({ length: 25 }, (_, h) => from + h * HOUR_MS)
    : Array.from({ length: 8 }, (_, i) => addLocalDays(from, i));
};

// ---------------------------------------------------------------------------
// Tasks: names and modes
// ---------------------------------------------------------------------------

export interface TaskLookup {
  title(taskId: string): string | undefined;
  mode(taskId: string): TaskModeId | undefined;
  task(taskId: string): Task | undefined;
}

/** Find tasks by id among current and archived tasks, falling back to the mode each was created in. */
export const taskLookup = (tasks: readonly Task[], archive: readonly ArchivedTask[], events: readonly MiosEvent[]): TaskLookup => {
  const byId = new Map<string, Task>();
  for (const a of archive) byId.set(a.task.id, a.task);
  for (const t of tasks) byId.set(t.id, t);
  const createdMode = new Map<string, TaskModeId>();
  for (const e of events) if (e.type === "task_created") createdMode.set(e.taskId, e.mode);
  return {
    title: (id) => byId.get(id)?.title,
    mode: (id) => byId.get(id)?.mode ?? createdMode.get(id),
    task: (id) => byId.get(id),
  };
};

/**
 * When events from `from` to `to` name a task `look` can't find. A finished
 * task leaves with its month when that month is sealed, while its other
 * events (added earlier, time fixed later) may sit in other months.
 */
export const unnamedTaskTimes = (events: readonly MiosEvent[], look: TaskLookup, from: number, to: number): number[] =>
  events.flatMap((e) => {
    if (!("taskId" in e) || e.type === "repeat_replaced") return [];
    const t = Date.parse(e.at);
    return t >= from && t < to && look.title(e.taskId) === undefined ? [t] : [];
  });

/** How far around such an event sealed months are opened to find the task's name. */
export const NAME_SEARCH_DAYS = 92;

// ---------------------------------------------------------------------------
// Time on tasks
// ---------------------------------------------------------------------------

export type ModeMinutes = Record<TaskModeId, number>;

const emptyModes = (): ModeMinutes => Object.fromEntries(TASK_MODES.map((m) => [m.id, 0])) as ModeMinutes;

/** Minutes Running per bucket and mode. Parallel tasks each count, as on the charts. */
export const runningByBucket = (spans: readonly TaskSpan[], edges: readonly number[], modeOf: (taskId: string) => TaskModeId | undefined): ModeMinutes[] => {
  const buckets = Array.from({ length: edges.length - 1 }, emptyModes);
  for (const s of spans) {
    const mode = modeOf(s.taskId);
    if (!mode) continue;
    for (let i = 0; i < buckets.length; i++) {
      const overlap = Math.min(s.end, edges[i + 1]) - Math.max(s.start, edges[i]);
      if (overlap > 0) buckets[i][mode] += overlap / 60_000;
    }
  }
  return buckets.map((b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Math.round(v)])) as ModeMinutes);
};

export const totalMinutes = (b: ModeMinutes): number => Object.values(b).reduce((a, v) => a + v, 0);

export interface TimeSummary {
  buckets: ModeMinutes[];
  byMode: ModeMinutes;
  total: number;
  /** Day: the daily average of the 7 days before. Week: the 7 days before. Null with no earlier activity. */
  compare: number | null;
}

export const timeOnTasks = (
  range: ActivityRange,
  day: number,
  events: readonly MiosEvent[],
  modeOf: (id: string) => TaskModeId | undefined,
  now: number,
  isRunning?: (taskId: string) => boolean,
): TimeSummary => {
  const spans = runningSpans(events, now, isRunning);
  const buckets = runningByBucket(spans, bucketEdges(range, day), modeOf);
  const byMode = emptyModes();
  for (const b of buckets) for (const m of TASK_MODES) byMode[m.id] += b[m.id];
  const total = totalMinutes(byMode);
  const before = runningByBucket(spans, bucketEdges("week", addLocalDays(day, range === "day" ? -1 : -7)), modeOf).map(totalMinutes);
  const earlier = before.reduce((a, v) => a + v, 0);
  const compare = earlier > 0 ? (range === "day" ? Math.round(earlier / 7) : earlier) : null;
  return { buckets, byMode, total, compare };
};

// ---------------------------------------------------------------------------
// Your thinking
// ---------------------------------------------------------------------------

export interface ThinkingStats {
  tasksDone: number;
  decisions: number;
  ownDecisions: number;
  aiUses: number;
  popups: number;
  popupsAnswered: number;
  withDeadline: number;
  onTime: number;
  guesses: number;
  closeGuesses: number;
}

/** A guess is close when the actual time is within 20% of it. */
export const CLOSE_GUESS = 0.2;

const within = (at: string, from: number, to: number) => {
  const t = Date.parse(at);
  return t >= from && t < to;
};

export const thinkingStats = (events: readonly MiosEvent[], finished: readonly Task[], from: number, to: number): ThinkingStats => {
  const s: ThinkingStats = { tasksDone: 0, decisions: 0, ownDecisions: 0, aiUses: 0, popups: 0, popupsAnswered: 0, withDeadline: 0, onTime: 0, guesses: 0, closeGuesses: 0 };
  for (const e of events) {
    if (!within(e.at, from, to)) continue;
    if (e.type === "task_completed") {
      s.tasksDone++;
      if (e.onTime !== null) {
        s.withDeadline++;
        if (e.onTime) s.onTime++;
      }
    } else if (e.type === "decision_made") {
      s.decisions++;
      if (!e.usedAi) s.ownDecisions++;
    } else if (e.type === "ai_used") s.aiUses++;
    else if (e.type === "popup_question") {
      s.popups++;
      if (e.outcome === "answered") s.popupsAnswered++;
    }
  }
  for (const t of finished) {
    if (!t.completedAt || !within(t.completedAt, from, to) || !t.estimateMinutes || t.actualMinutes <= 0) continue;
    s.guesses++;
    if (Math.abs(t.actualMinutes - t.estimateMinutes) / t.estimateMinutes <= CLOSE_GUESS) s.closeGuesses++;
  }
  return s;
};

/** Finished tasks, current and archived, once each. */
export const finishedTasks = (tasks: readonly Task[], archive: readonly ArchivedTask[]): Task[] => {
  const byId = new Map<string, Task>();
  for (const a of archive) if (a.task.state === "done") byId.set(a.task.id, a.task);
  for (const t of tasks) if (t.state === "done") byId.set(t.id, t);
  return [...byId.values()];
};

// ---------------------------------------------------------------------------
// Sleep, food and medicine
// ---------------------------------------------------------------------------

export interface BodyMark {
  at: number;
  icon: string;
  label: string;
}

export interface MedHabit {
  onTime: number;
  late: number;
  dismissed: number;
}

export interface BodyDay {
  /** Sleep that overlaps the day (the entry's time is when you woke up). */
  sleep: { start: number; end: number; hours: number }[];
  marks: BodyMark[];
  sleepHours: number;
  waterMl: number;
  coffee: number;
  meals: number;
  meds: MedHabit;
}

/** One serving of water, as the preset says (1 glass, 250 ml). */
export const WATER_ML = 250;
/** A scheduled dose an hour or more after it was due counts as late, as in the medicine habits. */
const LATE_MINUTES = 60;

const medHabit = (events: readonly MiosEvent[], from: number, to: number): MedHabit => {
  const h: MedHabit = { onTime: 0, late: 0, dismissed: 0 };
  for (const e of events) {
    if (!within(e.at, from, to)) continue;
    if (e.type === "med_dismissed") h.dismissed++;
    else if (e.type === "med_logged" && e.scheduled) {
      if (e.lateMinutes !== null && e.lateMinutes >= LATE_MINUTES) h.late++;
      else h.onTime++;
    }
  }
  return h;
};

export const bodyDay = (
  day: number,
  data: { entries: readonly ResourceEntry[]; items: ReadonlyMap<string, ResourceItem>; medLogs: readonly MedLog[]; meds: readonly DailyMed[]; events: readonly MiosEvent[] },
): BodyDay => {
  const { from, to } = activityWindow("day", day);
  const out: BodyDay = { sleep: [], marks: [], sleepHours: 0, waterMl: 0, coffee: 0, meals: 0, meds: medHabit(data.events, from, to) };
  const loggedWithMed = new Set(data.medLogs.map((l) => l.entryId).filter(Boolean));
  for (const e of data.entries) {
    const item = data.items.get(e.itemId);
    const at = Date.parse(e.at);
    if (!item) continue;
    if (item.kind === "sleep" && e.hours) {
      const start = at - e.hours * HOUR_MS;
      if (start < to && at > from) out.sleep.push({ start, end: at, hours: e.hours });
      if (at >= from && at < to) out.sleepHours += e.hours;
      continue;
    }
    if (at < from || at >= to || loggedWithMed.has(e.id)) continue;
    out.marks.push({ at, icon: item.icon, label: item.name });
    if (item.id === "water") out.waterMl += WATER_ML;
    if (item.id === "coffee") out.coffee++;
    if (item.kind === "food" && item.id === "meal") out.meals++;
  }
  const names = new Map(data.meds.map((m) => [m.id, m.name]));
  for (const l of data.medLogs) {
    const at = Date.parse(l.at);
    if (l.status !== "taken" || at < from || at >= to) continue;
    out.marks.push({ at, icon: "💊", label: names.get(l.medId) ?? "Medicine" });
  }
  out.marks.sort((a, b) => a.at - b.at);
  return out;
};

export interface BodyWeek {
  /** Hours slept per day (by the day you woke up), oldest first. */
  nights: number[];
  averageSleep: number | null;
  waterMlPerDay: number;
  meds: MedHabit;
}

export const bodyWeek = (day: number, data: Parameters<typeof bodyDay>[1]): BodyWeek => {
  const { from, to } = activityWindow("week", day);
  const days = Array.from({ length: 7 }, (_, i) => bodyDay(addLocalDays(from, i), data));
  const slept = days.map((d) => d.sleepHours).filter((h) => h > 0);
  return {
    nights: days.map((d) => d.sleepHours),
    averageSleep: slept.length ? slept.reduce((a, b) => a + b, 0) / slept.length : null,
    waterMlPerDay: Math.round(days.reduce((a, d) => a + d.waterMl, 0) / 7),
    meds: medHabit(data.events, from, to),
  };
};

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

export type TimelineKind = "task" | "decision" | "ai" | "log" | "med" | "stage";
export type PillTone = "running" | "done" | "blocked" | "ready" | "tag" | "warn";

export interface TimelineItem {
  id: string;
  at: ISODateTime;
  kind: TimelineKind;
  text: string;
  sub?: string;
  pill?: { tone: PillTone; text: string };
  mode?: TaskModeId;
}

const DECISION_WORDS: Record<string, string> = {
  order: "Reordered the queue",
  priority: "Changed a priority",
  interrupt: "Decided how to handle an interrupt",
  deadlock: "Broke a deadlock",
  schedule: "Planned start times",
};

const AI_NAMES: Record<string, string> = {
  B1: "priority help",
  B2: "scheduling help",
  B3: "an interrupt warning",
  B4: "a time estimate",
  B5: "research help",
  B6: "task breakdown",
  B7: "a task review",
  priority: "priority help",
  schedule: "scheduling help",
  interrupt: "an interrupt warning",
  estimate: "a time estimate",
};

const STAGE_NAMES: Record<Stage, string> = { child: "child", teen: "teen", adult: "adult" };
const STAGE_ORDER: Record<Stage, number> = { child: 0, teen: 1, adult: 2 };
const OWN = { tone: "tag", text: "Your choice" } as const;

const quoted = (title: string | undefined) => (title ? `“${title}”` : "a task");

const minutesText = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);

/** One event as a timeline line, or null for events that only matter to the numbers. */
const eventItem = (e: MiosEvent, i: number, look: TaskLookup): TimelineItem | null => {
  const base = { id: `e${i}`, at: e.at };
  switch (e.type) {
    case "task_created":
      return { ...base, kind: "task", mode: look.mode(e.taskId), text: `Added ${quoted(look.title(e.taskId))}`, ...(e.isInterrupt ? { sub: "Interrupt" } : {}) };
    case "task_state_changed": {
      const t = quoted(look.title(e.taskId));
      const mode = look.mode(e.taskId);
      if (e.to === "running") return { ...base, kind: "task", mode, text: `${e.from === "blocked" ? "Resumed" : "Started"} ${t}`, pill: { tone: "running", text: "Running" } };
      if (e.to === "blocked") return { ...base, kind: "task", mode, text: `${t} is waiting`, pill: { tone: "blocked", text: "Blocked" } };
      if (e.from === "running" && e.to === "ready") return { ...base, kind: "task", mode, text: `Put ${t} back in the queue` };
      return null;
    }
    case "task_paused":
      return { ...base, kind: "task", mode: look.mode(e.taskId), text: `Paused ${quoted(look.title(e.taskId))}`, pill: { tone: "done", text: "Paused" } };
    case "task_resumed":
      return { ...base, kind: "task", mode: look.mode(e.taskId), text: `Resumed ${quoted(look.title(e.taskId))}`, pill: { tone: "running", text: "Running" } };
    case "task_deleted":
      return {
        ...base,
        kind: "task",
        mode: look.mode(e.taskId),
        text: `Deleted ${quoted(look.title(e.taskId))}`,
        ...(e.wasRunning ? { sub: "Its last run left your time log" } : {}),
      };
    case "task_completed": {
      const task = look.task(e.taskId);
      const parts = [
        task && task.actualMinutes > 0 ? minutesText(task.actualMinutes) : "",
        task?.estimateMinutes ? `you guessed ${minutesText(task.estimateMinutes)}` : "",
        e.onTime === true ? "on time" : e.onTime === false ? "late" : "",
      ].filter(Boolean);
      return { ...base, kind: "task", mode: look.mode(e.taskId), text: `Finished ${quoted(look.title(e.taskId))}`, pill: { tone: "done", text: "Done" }, ...(parts.length ? { sub: parts.join(" · ") } : {}) };
    }
    case "decision_made":
      return { ...base, kind: "decision", text: DECISION_WORDS[e.feature] ?? "Made a decision", pill: e.usedAi ? { tone: "ready", text: "With AI" } : OWN };
    case "ai_suggestion":
      return e.outcome === "overridden"
        ? { ...base, kind: "ai", text: `Kept your own over the AI's ${AI_NAMES[e.feature] ?? "suggestion"}`, pill: OWN }
        : { ...base, kind: "ai", text: `Used the AI's ${AI_NAMES[e.feature] ?? "suggestion"}`, pill: { tone: "ready", text: "AI" } };
    case "popup_question":
      return e.outcome === "answered"
        ? { ...base, kind: "ai", text: "Thought first, before asking AI", pill: OWN }
        : { ...base, kind: "ai", text: "Skipped the think-first question" };
    case "ai_used":
      return { ...base, kind: "ai", text: `Used ${AI_NAMES[e.feature] ?? "AI"}`, pill: { tone: "ready", text: "AI" } };
    case "interrupt_previewed":
      return { ...base, kind: "decision", text: `Interrupt ${quoted(look.title(e.taskId))}: ${e.decision === "run_first" ? "ran it first" : "put it in the queue"}`, pill: OWN };
    case "deadlock_broken":
      return { ...base, kind: "decision", text: `Broke a deadlock of ${e.cycleLength} tasks`, pill: OWN };
    case "referee_override":
      return { ...base, kind: "decision", text: `Planned ${quoted(look.title(e.taskId))} into ${e.blockLabel}` };
    case "stage_changed":
      return {
        ...base,
        kind: "stage",
        text: `Moved ${STAGE_ORDER[e.to] > STAGE_ORDER[e.from] ? "up" : "back"} to ${STAGE_NAMES[e.to]} stage`,
        pill: { tone: "tag", text: `${STAGE_NAMES[e.to].toUpperCase()} STAGE` },
        sub: e.reason === "auto" ? "Every signal passed" : "Your choice",
      };
    case "time_guess":
      return { ...base, kind: "task", mode: look.mode(e.taskId), text: `Guessed ${minutesText(e.minutes)} for ${quoted(look.title(e.taskId))}` };
    case "blocker_added":
      return { ...base, kind: "task", mode: look.mode(e.taskId), text: `${quoted(look.title(e.taskId))} now waits on ${e.kind === "task" ? "another task" : `a ${e.kind}`}`, pill: { tone: "blocked", text: "Blocked" } };
    case "own_work":
      return { ...base, kind: "decision", text: { summary: "Wrote your own research summary", steps: "Wrote your own steps", review: "Answered the look-back questions" }[e.kind], sub: look.title(e.taskId), pill: OWN };
    case "time_checked":
      return e.outcome === "corrected"
        ? { ...base, kind: "task", mode: look.mode(e.taskId), text: `Fixed the time of ${quoted(look.title(e.taskId))}`, sub: `${minutesText(e.fromMinutes)} → ${minutesText(e.toMinutes)}` }
        : null;
    default:
      // Replaced repeat days, medicine events (shown from the medicine log, with names), and count-only events.
      return null;
  }
};

/** Everything you did and logged, newest first. */
export const timeline = (data: {
  events: readonly MiosEvent[];
  entries: readonly ResourceEntry[];
  items: ReadonlyMap<string, ResourceItem>;
  medLogs: readonly MedLog[];
  meds: readonly DailyMed[];
  look: TaskLookup;
}): TimelineItem[] => {
  const out: TimelineItem[] = [];
  data.events.forEach((e, i) => {
    const item = eventItem(e, i, data.look);
    if (item) out.push(item);
  });
  const loggedWithMed = new Set(data.medLogs.map((l) => l.entryId).filter(Boolean));
  for (const e of data.entries) {
    const item = data.items.get(e.itemId);
    if (!item || loggedWithMed.has(e.id)) continue;
    out.push({
      id: `r${e.id}`,
      at: e.at,
      kind: item.kind === "medicine" ? "med" : "log",
      text: `${item.icon} ${item.name} logged`,
      ...(item.kind === "sleep" && e.hours ? { sub: `${minutesText(Math.round(e.hours * 60))} of sleep` } : {}),
    });
  }
  const names = new Map(data.meds.map((m) => [m.id, m.name]));
  for (const l of data.medLogs) {
    const name = names.get(l.medId) ?? "Medicine";
    out.push(
      l.status === "taken"
        ? { id: `m${l.id}`, at: l.at, kind: "med", text: `💊 ${name} taken` }
        : { id: `m${l.id}`, at: l.at, kind: "med", text: `💊 ${name}`, pill: { tone: "warn", text: "Dismissed" } },
    );
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
};

/** Search and filter the timeline. */
export const filterTimeline = (items: readonly TimelineItem[], kind: TimelineKind | "all", query: string): TimelineItem[] => {
  const q = query.trim().toLowerCase();
  return items.filter((i) => (kind === "all" || i.kind === kind) && (!q || `${i.text} ${i.sub ?? ""} ${i.pill?.text ?? ""}`.toLowerCase().includes(q)));
};

// ---------------------------------------------------------------------------
// Progress note: the numbers it's written from
// ---------------------------------------------------------------------------

export interface WeekNumbers {
  /** How many weeks ago (0 = the last 7 days). */
  weeksAgo: number;
  tasksDone: number;
  ownDecisionPct: number | null;
  aiUses: number;
  thoughtFirstPct: number | null;
  onTimePct: number | null;
  closeGuessPct: number | null;
}

export interface ProgressNumbers {
  stage: Stage;
  weeks: WeekNumbers[];
  /** Minutes Running per mode over the last 7 days, and how long tasks took against the guesses (median ratio). */
  modes: { mode: TaskModeId; minutes: number; guessRatio: number | null }[];
  streakDays: number;
  /** Anonymous medicine habits for the last 7 days. Never which medicine. */
  meds: MedHabit;
  averageSleep: number | null;
}

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : null);

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** The last four weeks in numbers, with nothing that names a task or a medicine. */
export const progressNumbers = (input: {
  stage: Stage;
  now: number;
  events: readonly MiosEvent[];
  finished: readonly Task[];
  modeOf: (id: string) => TaskModeId | undefined;
  /** Whether a task is Running now, for the running-time log. */
  isRunning?: (taskId: string) => boolean;
  streakDays: number;
  body: BodyWeek;
}): ProgressNumbers => {
  const today = startOfLocalDay(input.now);
  const weeks = [0, 1, 2, 3].map((w) => {
    const { from, to } = activityWindow("week", addLocalDays(today, -7 * w));
    const s = thinkingStats(input.events, input.finished, from, to);
    return {
      weeksAgo: w,
      tasksDone: s.tasksDone,
      ownDecisionPct: pct(s.ownDecisions, s.decisions),
      aiUses: s.aiUses,
      thoughtFirstPct: pct(s.popupsAnswered, s.popups),
      onTimePct: pct(s.onTime, s.withDeadline),
      closeGuessPct: pct(s.closeGuesses, s.guesses),
    };
  });
  const time = timeOnTasks("week", today, input.events, input.modeOf, input.now, input.isRunning);
  const { from } = activityWindow("week", addLocalDays(today, -21));
  const modes = TASK_MODES.map((m) => ({
    mode: m.id,
    minutes: time.byMode[m.id],
    guessRatio: median(
      input.finished
        .filter((t) => t.mode === m.id && t.completedAt && Date.parse(t.completedAt) >= from && t.estimateMinutes && t.actualMinutes > 0)
        .map((t) => Math.round((t.actualMinutes / t.estimateMinutes!) * 100) / 100),
    ),
  }));
  return { stage: input.stage, weeks, modes, streakDays: input.streakDays, meds: input.body.meds, averageSleep: input.body.averageSleep };
};

export interface ProgressNote {
  headline: string;
  body: string;
  tip: string;
}

const MODE_LABEL: Record<TaskModeId, string> = Object.fromEntries(TASK_MODES.map((m) => [m.id, m.label])) as Record<TaskModeId, string>;

/**
 * The note written from the numbers alone, without AI: adult stage, and the
 * demo answer. Only states what the numbers show.
 */
export const factsNote = (n: ProgressNumbers): ProgressNote => {
  const [now, before] = n.weeks;
  const facts: string[] = [];
  if (now.tasksDone) facts.push(`You finished ${now.tasksDone} task${now.tasksDone === 1 ? "" : "s"} in the last 7 days${before && before.tasksDone ? ` (${before.tasksDone} the week before)` : ""}.`);
  if (now.ownDecisionPct !== null) facts.push(`${now.ownDecisionPct}% of your decisions were your own${before?.ownDecisionPct != null ? `, against ${before.ownDecisionPct}% the week before` : ""}.`);
  if (now.closeGuessPct !== null) facts.push(`${now.closeGuessPct}% of your time guesses landed within 20%.`);
  if (n.streakDays > 1) facts.push(`Your streak is ${n.streakDays} days.`);
  const improved = now.ownDecisionPct !== null && before?.ownDecisionPct != null && now.ownDecisionPct > before.ownDecisionPct;
  const headline = !facts.length
    ? "Not much to go on yet."
    : improved
      ? "You're making more of your own decisions."
      : now.tasksDone
        ? "Here's your week in numbers."
        : "A quiet week.";
  const slow = n.modes.filter((m) => m.guessRatio !== null && m.guessRatio >= 1.5).sort((a, b) => b.guessRatio! - a.guessRatio!)[0];
  const tip = slow
    ? `${MODE_LABEL[slow.mode]} tasks take about ${slow.guessRatio!.toFixed(1)} times your guesses. Try guessing longer for them this week.`
    : now.onTimePct !== null && now.onTimePct < 70
      ? "Fewer tasks finished on time this week. Try planning a start time for the ones with a deadline."
      : "Keep guessing a time before you start: it's how your guesses get better.";
  return { headline, body: facts.length ? facts.join(" ") : "Finish a few tasks and make some decisions, and this note fills in.", tip };
};
