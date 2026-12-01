import type { BusyInterval } from "./calendar";
import { MINUTE_MS, parseClock, toMs } from "./time";
import type { ISODateTime, ProtectedBlock, Settings, Task } from "./types";

/**
 * A6: the referee. Protected time blocks (sleep, gym, …) and busy calendar
 * time (E1/E2: classes, shifts) can't be scheduled into without the user's
 * approval. The running cap lives in `process.ts`.
 *
 * Protected blocks use the user's local clock, so this module reads local
 * time from `Date` on purpose.
 */

export interface ProtectedConflict {
  /** What's in the way, e.g. "Sleep" or a calendar event's title. */
  label: string;
  kind: "protected" | "calendar";
  /** For calendar conflicts: which calendar, by name. */
  calendar?: string;
  start: Date;
  end: Date;
}

const startOfLocalDay = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate());

const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** Concrete occurrences of a block that could touch the range [from, to). */
export const occurrences = (block: ProtectedBlock, from: Date, to: Date): { start: Date; end: Date }[] => {
  const startMin = parseClock(block.start);
  const endMin = parseClock(block.end);
  const spansMidnight = endMin <= startMin;
  const result: { start: Date; end: Date }[] = [];
  // Start a day early to catch overnight blocks that began yesterday.
  for (let day = addDays(startOfLocalDay(from), -1); day < to; day = addDays(day, 1)) {
    if (block.days.length && !block.days.includes(day.getDay())) continue;
    const start = new Date(day.getTime() + startMin * MINUTE_MS);
    const endDay = spansMidnight ? addDays(day, 1) : day;
    const end = new Date(endDay.getTime() + endMin * MINUTE_MS);
    if (start < to && end > from) result.push({ start, end });
  }
  return result;
};

/** Protected blocks and busy calendar time that a planned slot would overlap. */
export const findProtectedConflicts = (
  start: ISODateTime,
  durationMinutes: number,
  blocks: readonly ProtectedBlock[],
  busy: readonly BusyInterval[] = [],
): ProtectedConflict[] => {
  const from = new Date(start);
  const to = new Date(from.getTime() + Math.max(durationMinutes, 1) * MINUTE_MS);
  const protectedHits = blocks.flatMap((block) =>
    occurrences(block, from, to).map((o) => ({ label: block.label, kind: "protected" as const, ...o })),
  );
  const calendarHits = busy
    .filter((b) => toMs(b.start) < to.getTime() && toMs(b.end) > from.getTime())
    .map((b) => ({
      label: b.label,
      kind: "calendar" as const,
      ...(b.calendar ? { calendar: b.calendar } : {}),
      start: new Date(b.start),
      end: new Date(b.end),
    }));
  return [...protectedHits, ...calendarHits];
};

/** Conflicts for a task's planned slot, unless the user already approved it. */
export const taskProtectedConflicts = (
  task: Pick<Task, "scheduledStart" | "estimateMinutes" | "protectedOverride">,
  settings: Pick<Settings, "protectedBlocks" | "defaultEstimateMinutes">,
  busy: readonly BusyInterval[] = [],
): ProtectedConflict[] => {
  if (!task.scheduledStart || task.protectedOverride) return [];
  return findProtectedConflicts(
    task.scheduledStart,
    task.estimateMinutes ?? settings.defaultEstimateMinutes,
    settings.protectedBlocks,
    busy,
  );
};

/** A draft schedule's slot: a task and its local start. `filled` = MiOS placed it because the draft left it out. */
export interface DraftSlot {
  taskId: string;
  start: ISODateTime;
  filled?: boolean;
}

const SLOT_STEP_MINUTES = 5;

/**
 * B2: complete a draft schedule. Every task the draft left out is placed, in
 * the order given, at the first start (on a 5-minute mark, after now and the
 * draft's own slots) where it fits before midnight without overlapping
 * protected time, busy calendar time or another slot. A task that fits
 * nowhere stays out. The draft's own slots are kept as they are.
 */
export const completeDraft = (
  draft: readonly DraftSlot[],
  tasks: readonly Pick<Task, "id" | "estimateMinutes">[],
  opts: { now: number; blocks: readonly ProtectedBlock[]; busy?: readonly BusyInterval[]; defaultMinutes: number; gapMinutes?: number },
): DraftSlot[] => {
  const minutes = (id: string) => tasks.find((t) => t.id === id)?.estimateMinutes ?? opts.defaultMinutes;
  const gap = (opts.gapMinutes ?? 5) * MINUTE_MS;
  const taken = draft.map((s) => ({ start: toMs(s.start), end: toMs(s.start) + minutes(s.taskId) * MINUTE_MS }));
  const midnight = (() => {
    const d = new Date(opts.now);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  })();
  const step = SLOT_STEP_MINUTES * MINUTE_MS;
  const out: DraftSlot[] = [...draft];
  const placed = new Set(draft.map((s) => s.taskId));
  for (const t of tasks) {
    if (placed.has(t.id)) continue;
    const length = minutes(t.id) * MINUTE_MS;
    // After now, and after the draft's own last slot so its order is kept.
    const after = Math.max(opts.now, ...draft.map((s) => toMs(s.start)));
    let start = Math.ceil(after / step) * step;
    let found: number | null = null;
    while (start + length <= midnight) {
      const end = start + length;
      const clash = taken.find((x) => start < x.end + gap && end + gap > x.start);
      if (clash) {
        start = Math.ceil((clash.end + gap) / step) * step;
        continue;
      }
      const conflict = findProtectedConflicts(new Date(start).toISOString(), minutes(t.id), opts.blocks, opts.busy)[0];
      if (conflict) {
        start = Math.ceil(conflict.end.getTime() / step) * step;
        continue;
      }
      found = start;
      break;
    }
    if (found === null) continue;
    taken.push({ start: found, end: found + length });
    out.push({ taskId: t.id, start: new Date(found).toISOString(), filled: true });
  }
  return out;
};
