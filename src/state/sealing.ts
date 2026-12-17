"use client";

import { appStorage, isDemo } from "./demo";
import {
  buildChunk,
  conclusionNumbers,
  dayKey,
  isEmptyDetails,
  lateSummary,
  mergeSummaries,
  monthKey,
  monthSpan,
  monthsToSeal,
  needsConclusion,
  notIn,
  sealableMonth,
  sealCutoff,
  summarize,
  withoutSealed,
  type ChunkHead,
  type MonthChunk,
  type MonthDetails,
  type PeriodSummary,
  type TaskModeId,
} from "@/core";
import { backupBeforeBigChange, useAccount } from "./account";
import { callAi } from "./ai";
import { deleteDeviceStore, deviceHeads, listStoredHeads, ownerNow, readStoredChunk, saveSealedChunk } from "./chunkStore";
import { useMios } from "./store";

/**
 * History in chunks, step 4: months that ended more than 30 days ago leave
 * the recent part. For each month, oldest first:
 *
 * 1. What's in place and not already in a stored chunk of that month is saved
 *    as a new chunk (create-only: it can't be changed or deleted afterwards).
 * 2. The chunk is read back from where it's stored, and every item checked.
 * 3. Only then are the items the stored chunks hold removed from the recent
 *    part (each once, and only those found in a chunk).
 *
 * Any failure stops it with nothing removed for that month. Before the first
 * sealing ever, a signed-in account is backed up, and if the backup can't be
 * saved nothing is sealed. Runs once a day per device.
 */

export interface SealReport {
  /** Chunks saved, e.g. "2026-08-1". */
  saved: string[];
  /** Months whose items left the recent part. */
  cleared: string[];
  /** Why nothing was done, when nothing was. */
  skipped?: string;
}

const LAST_KEY = "mios:sealed-check";

const stamp = (now: number) => `${ownerNow() ?? ""}:${dayKey(now)}`;

/** Sealing already ran today on this device, for whoever's data is here now. */
export const sealedToday = (now = Date.now()): boolean => {
  try {
    return appStorage().getItem(LAST_KEY) === stamp(now);
  } catch {
    return false;
  }
};

/** Run again at the next check (new data came in, e.g. an import). */
export const sealAgainSoon = () => {
  try {
    appStorage().removeItem(LAST_KEY);
  } catch {
    // ignore
  }
};

let running: Promise<SealReport> | null = null;

/** Seal the months old enough. One run at a time. */
export const sealOldMonths = (now = Date.now()): Promise<SealReport> => {
  running ??= run(now).finally(() => {
    running = null;
  });
  return running;
};

const modeLookup = (): ((id: string) => TaskModeId | undefined) => {
  const { tasks, archive } = useMios.getState();
  const modes = new Map<string, TaskModeId>();
  for (const a of archive) modes.set(a.task.id, a.task.mode);
  for (const t of tasks) modes.set(t.id, t.mode);
  return (id) => modes.get(id);
};

/** The summaries before `month`, in order: what a new month's summary carries on from. */
const summariesBefore = (heads: readonly ChunkHead[], month: string): PeriodSummary[] =>
  [...heads]
    .filter((h) => h.month < month)
    .sort((a, b) => a.month.localeCompare(b.month) || a.seq - b.seq)
    .map((h) => h.summary);

/** The summary of new items for `month`: a whole month's, or a late addition's to a month already sealed. */
const summaryFor = (month: string, fresh: MonthDetails, heads: readonly ChunkHead[], late: boolean): PeriodSummary => {
  const { meds, startedAt } = useMios.getState();
  const { from, to } = monthSpan(month);
  const before = summariesBefore(heads, month);
  const numbers = summarize({ from, to, events: fresh.events, tasks: fresh.tasks, modeOf: modeLookup(), meds, startedAt, before: late ? [] : before });
  if (!late) return numbers;
  // What's carried on stays as the month's chunks (and those before it) left it.
  const ordered = [...heads].filter((h) => h.month <= month).sort((a, b) => a.month.localeCompare(b.month) || a.seq - b.seq);
  return lateSummary(numbers, ordered.at(-1)!.summary);
};

const run = async (now: number): Promise<SealReport> => {
  const report: SealReport = { saved: [], cleared: [] };
  // The demo's made-up data stays as it is, with no sealed history.
  if (isDemo()) return { ...report, skipped: "Not in the demo." };
  const owner = ownerNow();
  if (!owner) return { ...report, skipped: "Still checking who's signed in." };
  if (owner !== "device" && !["synced", "partial"].includes(useAccount.getState().phase)) {
    return { ...report, skipped: "Waiting for sync." };
  }
  // A guest who signed in: their sealed months join the account first.
  const onDevice = owner === "device" ? [] : await deviceHeads();
  if (onDevice.length) {
    const device = onDevice;
    await addChunks(owner, await Promise.all(device.map(async (h) => ({ ...h, details: await readStoredChunk("device", h.id) }))));
    await deleteDeviceStore();
  }
  const through = sealCutoff(now);
  const months = monthsToSeal(useMios.getState(), through);
  if (!months.length) return markDone(report, now);

  let heads = await listStoredHeads(owner);
  if (owner !== "device" && !heads.length) {
    // The first sealing ever: a backup of the account as it is, or nothing happens.
    if (!(await backupBeforeBigChange("Before filing away old months"))) return { ...report, skipped: "Couldn't save a backup first." };
  }

  for (const month of months) {
    if (ownerNow() !== owner) return { ...report, skipped: "Signed in or out meanwhile." };
    for (let attempt = 0; ; attempt++) {
      const mine = heads.filter((h) => h.month === month);
      const stored = await Promise.all(mine.map((h) => readStoredChunk(owner, h.id)));
      const fresh = notIn(sealableMonth(month, useMios.getState()), stored);
      let covered = stored;
      if (!isEmptyDetails(fresh)) {
        const seq = Math.max(0, ...mine.map((h) => h.seq)) + 1;
        let summary = summaryFor(month, fresh, heads, seq > 1);
        // A month's conclusion is written once, with its first chunk (chunks can't change afterwards).
        if (seq === 1) {
          const written = await withConclusion(month, summary, heads, now);
          if (written === "wait") return markDone({ ...report, skipped: `Waiting to write ${month}'s conclusion.` }, now);
          summary = written;
        }
        const chunk = buildChunk(month, seq, fresh, summary);
        try {
          await saveSealedChunk(chunk, owner);
        } catch (e) {
          // Another device sealed this month meanwhile: list again and redo it, once.
          heads = await listStoredHeads(owner);
          if (attempt === 0 && heads.some((h) => h.id === chunk.id)) continue;
          throw e;
        }
        const back = await readStoredChunk(owner, chunk.id);
        if (!isEmptyDetails(notIn(fresh, [back]))) {
          throw new Error(`The saved ${month} didn't read back whole, so nothing of it was removed.`);
        }
        report.saved.push(chunk.id);
        const { details: _details, ...head } = chunk;
        void _details;
        heads = [...heads, head];
        covered = [...stored, back];
      }
      if (covered.length) {
        useMios.setState((s) => withoutSealed({ events: s.events, tasks: s.tasks, medLogs: s.medLogs }, month, covered));
        report.cleared.push(month);
      }
      break;
    }
  }
  return markDone(report, now);
};

/** Days to keep trying for a month's conclusion (AI unreachable, today's allowance used) before sealing it without one. */
export const CONCLUSION_WAIT_DAYS = 3;
const WAIT_KEY = "mios:conclusion-wait";

const waits = (): Record<string, number> => {
  try {
    return JSON.parse(appStorage().getItem(WAIT_KEY) ?? "{}");
  } catch {
    return {};
  }
};

const setWait = (month: string, since: number | null) => {
  const all = waits();
  if (since === null) delete all[month];
  else all[month] = since;
  try {
    if (Object.keys(all).length) appStorage().setItem(WAIT_KEY, JSON.stringify(all));
    else appStorage().removeItem(WAIT_KEY);
  } catch {
    // ignore: at worst it waits again.
  }
};

/**
 * The month's summary with its AI conclusion, when it stood out (child and
 * teen stage only). The AI gets the numbers and moments only. "wait": the AI
 * couldn't answer; sealing waits (this month and later ones, whose summaries
 * carry on from it) and tries again the next day, for a few days.
 */
const withConclusion = async (month: string, s: PeriodSummary, heads: readonly ChunkHead[], now: number): Promise<PeriodSummary | "wait"> => {
  if (useMios.getState().settings.stage === "adult") return s;
  const before = monthKey(monthSpan(month).from - 1);
  const prior = heads.filter((h) => h.month === before).sort((a, b) => a.seq - b.seq);
  const previous = prior.length ? prior.map((h) => h.summary).reduce(mergeSummaries) : undefined;
  if (!needsConclusion(s, previous)) return s;
  const r = await callAi("conclusion", conclusionNumbers(month, s, previous), { notes: false });
  if (r.ok) {
    setWait(month, null);
    // A demo answer isn't kept.
    return r.mock ? s : { ...s, conclusion: r.result.conclusion };
  }
  if (r.error === "bad_request") return s;
  const since = waits()[month] ?? now;
  if (now - since < CONCLUSION_WAIT_DAYS * 86_400_000) {
    setWait(month, since);
    return "wait";
  }
  setWait(month, null);
  return s;
};

const markDone = (report: SealReport, now: number): SealReport => {
  try {
    appStorage().setItem(LAST_KEY, stamp(now));
  } catch {
    // ignore: it runs again next time, which is safe.
  }
  return report;
};

/**
 * Add sealed months from elsewhere (a guest's device, an imported file) to
 * `owner`'s: for each, only what the stored chunks of that month don't hold
 * yet, saved as a new chunk and checked. Nothing stored is changed.
 */
export const addChunks = async (owner: string, incoming: readonly MonthChunk[]): Promise<string[]> => {
  const saved: string[] = [];
  let heads = await listStoredHeads(owner);
  const hadAny = heads.length > 0;
  for (const c of [...incoming].sort((a, b) => a.month.localeCompare(b.month) || a.seq - b.seq)) {
    const mine = heads.filter((h) => h.month === c.month);
    const stored = await Promise.all(mine.map((h) => readStoredChunk(owner, h.id)));
    const fresh = notIn(c.details, stored);
    if (isEmptyDetails(fresh)) continue;
    const seq = Math.max(0, ...mine.map((h) => h.seq)) + 1;
    // Whole, into a place with no sealed months of its own: the month comes with its own summary.
    // Otherwise its summary is worked out from what's new, carrying on from what's there.
    const whole = fresh.events.length === c.details.events.length && fresh.tasks.length === c.details.tasks.length && fresh.medLogs.length === c.details.medLogs.length;
    const summary = !hadAny && whole ? c.summary : summaryFor(c.month, fresh, heads, mine.length > 0);
    const chunk = buildChunk(c.month, seq, fresh, summary);
    await saveSealedChunk(chunk, owner);
    const back = await readStoredChunk(owner, chunk.id);
    if (!isEmptyDetails(notIn(fresh, [back]))) throw new Error(`The saved ${c.month} didn't read back whole.`);
    const { details: _details, ...head } = chunk;
    void _details;
    heads = [...heads, head];
    saved.push(chunk.id);
  }
  return saved;
};

/** Every sealed month with its details, for Export. */
export const allSealedChunks = async (): Promise<MonthChunk[]> => {
  const owner = ownerNow();
  if (!owner) return [];
  const heads = await listStoredHeads(owner);
  return Promise.all(heads.map(async (h) => ({ ...h, details: await readStoredChunk(owner, h.id) })));
};
