import type { MiosEvent } from "./events";
import type { MedLog } from "./meds";
import type { PeriodSummary } from "./summary";
import type { Task } from "./types";

/**
 * History in chunks: a sealed month as stored. The head (its summary) is
 * small and read on every app open; the details (the month's events,
 * finished tasks and medicine logs, unchanged) are read only when a screen
 * opens that month. Once saved, a chunk is never changed. Something that
 * arrives for a sealed month later goes into another chunk of that month
 * (`seq` 2, 3…).
 */

/** "YYYY-MM" of the local month `ms` falls in. */
export const monthKey = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

/** Local midnight of the month's first day, and of the next month's. */
export const monthSpan = (key: string): { from: number; to: number } => {
  const [y, m] = key.split("-").map(Number);
  return { from: new Date(y, m - 1, 1).getTime(), to: new Date(y, m, 1).getTime() };
};

/** The months from the one `from` falls in to the one before `to`, oldest first. */
export const monthsBetween = (from: number, to: number): string[] => {
  const out: string[] = [];
  for (let k = monthKey(from); monthSpan(k).from < to; k = monthKey(monthSpan(k).to)) out.push(k);
  return out;
};

export interface MonthDetails {
  events: MiosEvent[];
  /** Tasks finished in the month. */
  tasks: Task[];
  medLogs: MedLog[];
}

export interface ChunkHead {
  /** `${month}-${seq}`, e.g. "2026-08-1". */
  id: string;
  month: string;
  seq: number;
  summary: PeriodSummary;
  counts: { events: number; tasks: number; medLogs: number };
}

export interface MonthChunk extends ChunkHead {
  details: MonthDetails;
}

export const chunkId = (month: string, seq: number): string => `${month}-${seq}`;

/** What of `data` belongs to the month: events in it, tasks finished in it, medicine logs for its days. */
export const pickMonth = (month: string, data: { events: readonly MiosEvent[]; tasks: readonly Task[]; medLogs: readonly MedLog[] }): MonthDetails => {
  const { from, to } = monthSpan(month);
  const inMonth = (iso: string) => {
    const t = Date.parse(iso);
    return t >= from && t < to;
  };
  return {
    events: data.events.filter((e) => inMonth(e.at)),
    tasks: data.tasks.filter((t) => t.state === "done" && !!t.completedAt && inMonth(t.completedAt)),
    medLogs: data.medLogs.filter((l) => l.day.startsWith(`${month}-`)),
  };
};

export const buildChunk = (month: string, seq: number, details: MonthDetails, summary: PeriodSummary): MonthChunk => ({
  id: chunkId(month, seq),
  month,
  seq,
  summary,
  counts: { events: details.events.length, tasks: details.tasks.length, medLogs: details.medLogs.length },
  details,
});

export const chunkHead = ({ id, month, seq, summary, counts }: MonthChunk): ChunkHead => ({ id, month, seq, summary, counts });

const eventKey = (e: MiosEvent) => JSON.stringify(e);

/**
 * The recent data with loaded months added: events in time order, tasks and
 * medicine logs by id. Anything both still in place and in a chunk counts
 * once. Events have no id, and two can be identical (two quick decisions),
 * so they're matched as copies: a chunk adds only the copies not in place.
 */
export const withMonths = <D extends { events: readonly MiosEvent[]; tasks: readonly Task[]; medLogs: readonly MedLog[] }>(
  data: D,
  months: readonly MonthDetails[],
): D => {
  if (!months.length) return data;
  const inPlace = new Map<string, number>();
  for (const e of data.events) inPlace.set(eventKey(e), (inPlace.get(eventKey(e)) ?? 0) + 1);
  const events = [...data.events];
  const taskIds = new Set(data.tasks.map((t) => t.id));
  const tasks = [...data.tasks];
  const logIds = new Set(data.medLogs.map((l) => l.id));
  const medLogs = [...data.medLogs];
  for (const m of months) {
    const left = new Map(inPlace);
    for (const e of m.events) {
      const key = eventKey(e);
      const n = left.get(key) ?? 0;
      if (n > 0) left.set(key, n - 1);
      else events.push(e);
    }
    for (const t of m.tasks) {
      if (taskIds.has(t.id)) continue;
      taskIds.add(t.id);
      tasks.push(t);
    }
    for (const l of m.medLogs) {
      if (logIds.has(l.id)) continue;
      logIds.add(l.id);
      medLogs.push(l);
    }
  }
  events.sort((a, b) => a.at.localeCompare(b.at));
  return { ...data, events, tasks, medLogs };
};

/** A task in a sealed month (finished before the recent part started) can be looked at, not changed. */
export const isSealedTask = (task: Task, through: number | null | undefined): boolean =>
  !!through && task.state === "done" && !!task.completedAt && Date.parse(task.completedAt) < through;

/** What History, Activity and an old task say about sealed months. */
export const SEALED_NOTE = "Finished tasks are kept as history once their month is filed away (after about a month), and can't be edited.";

// ---------------------------------------------------------------------------
// Sealing: what goes into a chunk, and what leaves the recent part
// ---------------------------------------------------------------------------

type Data = { events: readonly MiosEvent[]; tasks: readonly Task[]; medLogs: readonly MedLog[] };

/**
 * What of a month can be sealed now: tasks finished in it, its medicine
 * logs, and its events, except those about tasks still open (a task left
 * running keeps its start, so its time still counts). They're sealed later,
 * once the task is finished or gone.
 */
export const sealableMonth = (month: string, data: Data): MonthDetails => {
  const open = new Set(data.tasks.filter((t) => t.state !== "done").map((t) => t.id));
  const d = pickMonth(month, data);
  return { ...d, events: d.events.filter((e) => !("taskId" in e) || !open.has(e.taskId)) };
};

const counted = (events: readonly MiosEvent[]) => {
  const n = new Map<string, number>();
  for (const e of events) n.set(eventKey(e), (n.get(eventKey(e)) ?? 0) + 1);
  return n;
};

/** Items of `d` not in any of `chunks` (events matched as copies, the rest by id). */
export const notIn = (d: MonthDetails, chunks: readonly MonthDetails[]): MonthDetails => {
  const left = counted(chunks.flatMap((c) => c.events));
  const taskIds = new Set(chunks.flatMap((c) => c.tasks.map((t) => t.id)));
  const logIds = new Set(chunks.flatMap((c) => c.medLogs.map((l) => l.id)));
  const events = d.events.filter((e) => {
    const n = left.get(eventKey(e)) ?? 0;
    if (n > 0) left.set(eventKey(e), n - 1);
    return n === 0;
  });
  return { events, tasks: d.tasks.filter((t) => !taskIds.has(t.id)), medLogs: d.medLogs.filter((l) => !logIds.has(l.id)) };
};

export const isEmptyDetails = (d: MonthDetails): boolean => !d.events.length && !d.tasks.length && !d.medLogs.length;

/**
 * The recent part without what `chunks` of `month` hold: only items found in
 * a chunk leave, each once. A task leaves only while it's still finished in
 * that month (one reopened since stays).
 */
export const withoutSealed = <D extends Data>(data: D, month: string, chunks: readonly MonthDetails[]): D => {
  const { from, to } = monthSpan(month);
  const inMonth = (iso: string | undefined) => !!iso && Date.parse(iso) >= from && Date.parse(iso) < to;
  const left = counted(chunks.flatMap((c) => c.events));
  const taskIds = new Set(chunks.flatMap((c) => c.tasks.map((t) => t.id)));
  const logIds = new Set(chunks.flatMap((c) => c.medLogs.map((l) => l.id)));
  const events = data.events.filter((e) => {
    if (!inMonth(e.at)) return true;
    const n = left.get(eventKey(e)) ?? 0;
    if (n > 0) left.set(eventKey(e), n - 1);
    return n === 0;
  });
  const tasks = data.tasks.filter((t) => !(taskIds.has(t.id) && t.state === "done" && inMonth(t.completedAt)));
  const medLogs = data.medLogs.filter((l) => !(logIds.has(l.id) && l.day.startsWith(`${month}-`)));
  return { ...data, events, tasks, medLogs };
};

/** The months, oldest first, that still have something sealable in place before `through`. */
export const monthsToSeal = (data: Data, through: number): string[] => {
  const times = [
    ...data.events.map((e) => Date.parse(e.at)),
    ...data.tasks.flatMap((t) => (t.state === "done" && t.completedAt ? [Date.parse(t.completedAt)] : [])),
    ...data.medLogs.map((l) => monthSpan(l.day.slice(0, 7)).from),
  ].filter((t) => t < through);
  if (!times.length) return [];
  return monthsBetween(Math.min(...times), through).filter((m) => !isEmptyDetails(sealableMonth(m, data)));
};
