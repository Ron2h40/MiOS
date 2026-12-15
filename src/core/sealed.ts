import { addLocalDays, startOfLocalDay } from "./activity";
import type { MiosEvent } from "./events";
import type { ArchivedTask } from "./history";
import type { DailyMed } from "./meds";
import { monthStart } from "./rewards";
import { evaluateGate, stageEnteredAt, type GateResult } from "./stages";
import { monthSpan, type ChunkHead } from "./chunks";
import { mergeSummaries, summarize, type PeriodSummary } from "./summary";
import type { ISODateTime, Stage, Task, TaskModeId } from "./types";

/**
 * History in chunks: months that ended more than SEAL_AFTER_DAYS ago are
 * sealed into summaries; everything after `through` is the recent part, kept
 * in full. Readers (streak, records, the stage-up check, guess accuracy,
 * all-time numbers) take the recent part plus the sealed summaries, and give
 * the same answers as reading the full history.
 */

/** A month is sealed once it ended this many days ago. */
export const SEAL_AFTER_DAYS = 30;

/** What readers need from sealed months. */
export interface SealedPart {
  /** Local midnight that starts the recent part: everything before it is sealed. */
  through: number;
  /** All sealed months as one summary. */
  all: PeriodSummary;
}

export interface SealedHistory extends SealedPart {
  /** One summary per month, oldest first. */
  months: PeriodSummary[];
}

const nextMonth = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
};
const previousMonth = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth() - 1, 1).getTime();
};

/** Start of the recent part: the first month not sealed yet (November is sealed on December 31). */
export const sealCutoff = (now: number): number => {
  const today = startOfLocalDay(now);
  let m = monthStart(now);
  while (addLocalDays(m, SEAL_AFTER_DAYS) > today) m = previousMonth(m);
  return m;
};

/** Events in the recent part (all of them when nothing is sealed). */
export const recentEvents = (events: readonly MiosEvent[], sealed: SealedPart | null | undefined): readonly MiosEvent[] =>
  sealed ? events.filter((e) => Date.parse(e.at) >= sealed.through) : events;

export interface SealInput {
  events: readonly MiosEvent[];
  tasks: readonly Task[];
  /** Deleted tasks, for the mode of their running time. */
  archive?: readonly ArchivedTask[];
  meds?: readonly DailyMed[];
  /** When MiOS was first used (the stage-up check counts from it). */
  startedAt?: ISODateTime;
  now: number;
}

/** Each month before the cutoff, summarized from the data in full. null when no month is old enough. */
export const sealMonths = (input: SealInput): SealedHistory | null => {
  const through = sealCutoff(input.now);
  const times = [
    ...input.events.map((e) => Date.parse(e.at)),
    ...input.tasks.flatMap((t) => (t.state === "done" && t.completedAt ? [Date.parse(t.completedAt)] : [])),
  ].filter((t) => t < through);
  if (!times.length) return null;
  const modes = new Map<string, TaskModeId>();
  for (const a of input.archive ?? []) modes.set(a.task.id, a.task.mode);
  for (const t of input.tasks) modes.set(t.id, t.mode);
  const modeOf = (id: string) => modes.get(id);
  const months: PeriodSummary[] = [];
  for (let m = monthStart(Math.min(...times)); m < through; m = nextMonth(m)) {
    const to = nextMonth(m);
    const iso = new Date(to).toISOString();
    months.push(
      summarize({
        from: m,
        to,
        events: input.events.filter((e) => e.at < iso),
        tasks: input.tasks,
        modeOf,
        meds: input.meds,
        startedAt: input.startedAt,
        before: months,
      }),
    );
  }
  return { through, months, all: months.reduce(mergeSummaries) };
};

/** A quick fingerprint of everything before the cutoff, so unchanged old data isn't summarized again. */
const fingerprint = (input: SealInput, through: number): string => {
  const iso = new Date(through).toISOString();
  let h = 0;
  const mix = (s: string) => {
    for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  };
  let n = 0;
  for (const e of input.events) {
    if (e.at >= iso) continue;
    n++;
    mix(e.at);
    mix(e.type);
  }
  let done = 0;
  for (const t of input.tasks) {
    if (t.state !== "done" || !t.completedAt || t.completedAt >= iso) continue;
    done++;
    mix(`${t.id}:${t.mode}:${t.completedAt}:${t.actualMinutes}:${t.estimateMinutes ?? ""}`);
  }
  for (const a of input.archive ?? []) mix(`${a.task.id}:${a.task.mode}`);
  for (const m of input.meds ?? []) mix(`${m.createdAt}:${m.pausedAt ?? ""}:${m.removedAt ?? ""}`);
  return `${through}|${input.startedAt ?? ""}|${n}|${done}|${h}`;
};

let cache: { key: string; value: SealedHistory | null } | null = null;

/**
 * Sealed months from the data still in place (before anything is moved out),
 * summarized again only when the old data or the cutoff changes.
 */
export const sealedFromData = (input: SealInput): SealedHistory | null => {
  const key = fingerprint(input, sealCutoff(input.now));
  if (cache?.key !== key) cache = { key, value: sealMonths(input) };
  return cache.value;
};

const fromHeads = new WeakMap<readonly ChunkHead[], SealedHistory | null>();

/**
 * Sealed history from stored chunk heads: their summaries in month order
 * (a month's late additions after it), merged. The recent part starts after
 * the last sealed month.
 */
export const sealedFromHeads = (heads: readonly ChunkHead[]): SealedHistory | null => {
  if (!heads.length) return null;
  let out = fromHeads.get(heads);
  if (out !== undefined) return out;
  const sorted = [...heads].sort((a, b) => a.month.localeCompare(b.month) || a.seq - b.seq);
  const months = sorted.map((h) => h.summary);
  out = { through: monthSpan(sorted.at(-1)!.month).to, months, all: months.reduce(mergeSummaries) };
  fromHeads.set(heads, out);
  return out;
};

/** The stage-up check, with counts from sealed months when the stage was entered before them. */
export const gateWith = (
  events: readonly MiosEvent[],
  stage: Stage,
  startedAt: ISODateTime,
  now: ISODateTime,
  sealed: SealedPart | null | undefined,
): GateResult & { entered: ISODateTime } => {
  const reentered = events.some((e) => e.type === "stage_changed" && e.to === stage);
  if (!sealed || reentered) {
    const entered = stageEnteredAt(events, stage, startedAt);
    return { entered, ...evaluateGate(events, stage, entered, now) };
  }
  const carried = sealed.all.stages[stage] ?? null;
  const entered = carried?.enteredAt ?? startedAt;
  return { entered, ...evaluateGate(events, stage, entered, now, carried) };
};

export interface AllTimeStats {
  withDeadline: number;
  onTime: number;
  noDeadline: number;
  noAi: number;
  deadlocks: number;
  stageUps: number;
}

/** Numbers that are never reset, from recent events plus sealed months. */
export const allTimeStats = (events: readonly MiosEvent[], sealed: SealedPart | null | undefined): AllTimeStats => {
  const t = sealed?.all.totals;
  const out: AllTimeStats = {
    withDeadline: t?.deadlineDone ?? 0,
    onTime: t?.onTime ?? 0,
    noDeadline: t ? t.tasksDone - t.deadlineDone : 0,
    noAi: t?.ownDecisions ?? 0,
    deadlocks: t?.deadlocksBroken ?? 0,
    stageUps: sealed?.all.moments.filter((m) => m.kind === "stage" && m.auto).length ?? 0,
  };
  for (const e of events) {
    if (e.type === "task_completed") {
      if (e.onTime === null) out.noDeadline++;
      else {
        out.withDeadline++;
        if (e.onTime) out.onTime++;
      }
    } else if (e.type === "decision_made" && !e.usedAi) out.noAi++;
    else if (e.type === "deadlock_broken") out.deadlocks++;
    else if (e.type === "stage_changed" && e.reason === "auto") out.stageUps++;
  }
  return out;
};
