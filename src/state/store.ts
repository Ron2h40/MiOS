"use client";

import { create } from "zustand";
import type { CalendarRef, GoogleLink } from "@/integrations/google/mapping";
import { createJSONStorage, persist } from "zustand/middleware";
import { safeStorage } from "./storageHealth";
import { appStorage, demoLang } from "./demo";
import { buildDemoData } from "./demoData";
import { followOtherTabs } from "./otherTabs";
import {
  migrateModeIds,
  autoTasksToday,
  decisionKey,
  dueOccurrences,
  calendarTaskId,
  deletedCopies,
  duplicateOccurrences,
  makeSeries,
  occurrenceTaskId,
  pruneArchive,
  type ArchivedTask,
  ONE_OFF_FIELDS,
  seriesKeyOf,
  staleOccurrences,
  type RepeatPattern,
  type RepeatSeries,
  type RepeatTiming,
  mergeEvents,
  pruneCalendar,
  fillCalendarColors,
  nextCalendarColor,
  normalizeColor,
  taskInputFromEvent,
  taskProtectedConflicts,
  type CalendarDecision,
  type CalendarEvent,
  type CalendarSource,
  type MergeReport,
  err,
  gateWith,
  finishedOnTime,
  hasActiveBlockers,
  moveInQueue,
  nextOrder,
  ok,
  readyQueue,
  splitByDeadline,
  recentEvents,
  pauseTask,
  resumeTask,
  startTask,
  transition,
  type Blocker,
  type ISODateTime,
  type MiosEvent,
  type MiosEventInput,
  type ModeId,
  type Priority,
  type ProcessState,
  type Result,
  type Settings,
  PRESETS_BY_ID,
  pruneEntries,
  type ResourceEntry,
  type Tolerance,
  type Wrap,
  type Stage,
  type Task,
  type TaskModeId,
  type TaskResearch,
  type TaskReview,
  type DailyMed,
  type MedLog,
  medDayOf,
  doseLogId,
  openDoseFor,
  presetOfMed,
  type MedDose,
  minutesLate,
  cleanSteps,
  reviewAnswered,
  cleanMinutes,
  MAX_ACTUAL_MINUTES,
  MOVE_TO_TOP_REST_DAYS,
  type TimeCheckPlace,
} from "@/core";
import { sealedNowFor } from "./sealedSource";

/**
 * App state. This layer wires the pure rules in `src/core` to persistence and
 * the metrics event log. Components call these actions; they never mutate
 * tasks or apply OS rules themselves.
 */

export const STORAGE_KEY = "mios:v1";
/** 2: Job hunt mode became Work (`job-hunt` → `work`). */
const SCHEMA_VERSION = 2;

export interface NewTaskInput {
  title: string;
  mode: TaskModeId;
  priority: Priority;
  deadline?: ISODateTime;
  scheduledStart?: ISODateTime;
  estimateMinutes?: number;
  isInterrupt?: boolean;
  protectedOverride?: boolean;
  source?: Task["source"];
}

export type TaskPatch = Partial<
  Pick<Task, "title" | "mode" | "priority" | "deadline" | "scheduledStart" | "estimateMinutes" | "protectedOverride">
>;

export type NewBlocker =
  | { kind: "task"; taskId: string }
  | { kind: "person"; label: string }
  | { kind: "event"; label: string };

export const DEFAULT_SETTINGS: Settings = {
  stage: "child",
  runningCap: 1,
  starvationDays: 14,
  defaultEstimateMinutes: 30,
  protectedBlocks: [
    { id: "sleep", label: "Sleep", days: [], start: "23:00", end: "07:00" },
  ],
};

export interface Data {
  tasks: Task[];
  events: MiosEvent[];
  settings: Settings;
  /** When this person started using MiOS (fallback for "days at stage"). */
  startedAt: ISODateTime;
  /** C2: what the user logged (food, water, sleep, medicine). */
  resourceEntries: ResourceEntry[];
  /** C4: personal tolerance per item id. */
  tolerances: Record<string, Tolerance>;
  /** D2: rewards already shown (key → when), so each fires once. */
  celebrated: Record<string, string>;
  /** D1: past stats drops, newest first, to reopen from Progress. */
  wraps: Wrap[];
  /** E1/E2: imported calendars, their events, and the morning check-in answers. */
  calendarSources: CalendarSource[];
  calendarEvents: CalendarEvent[];
  calendarDecisions: Record<string, CalendarDecision>;
  /** E2: Google Calendar sync bookkeeping. The access token is never stored. */
  google: GoogleState;
  /** Repeating tasks made in MiOS. */
  repeats: RepeatSeries[];
  /** Deleted and replaced tasks, kept 30 days so they can be restored (History). */
  archive: ArchivedTask[];
  /** Daily medicines and their log (taken or dismissed), kept for good. */
  meds: DailyMed[];
  medLogs: MedLog[];
}

/** Everything MiOS keeps for one person (what's saved, exported and synced). */
export type MiosData = Data;

/** One of a connected account's calendars, and whether MiOS reads it. */
export type GoogleCalendarRef = CalendarRef;

/** A connected Google account. Its id is its email (its main calendar's id). */
export interface GoogleAccount {
  id: string;
  calendars: GoogleCalendarRef[];
  /** Signed-in only: the sealed long-lasting pass (see `pass` below). */
  pass?: string;
  /** The whole account is hidden (see CalendarSource.hidden). */
  hidden?: boolean;
  /** Google ended the connection, or it predates a permission MiOS now needs: a click is needed. */
  reconnect?: boolean;
}

export interface GoogleState {
  /** The user connected once; sync resumes when they press Sync. */
  enabled: boolean;
  /** Connected accounts (missing in data saved before several accounts). */
  accounts?: GoogleAccount[];
  /** The account whose "MiOS" calendar gets the tasks. */
  tasksAccount?: string;
  /** The person chose not to put MiOS tasks in Google at all. */
  tasksOff?: boolean;
  /** The separate calendar MiOS created and writes to, in the tasks account. */
  calendarId?: string;
  /** "What changed since last time" markers, per calendar source. */
  syncTokens: Record<string, string>;
  /** What MiOS last wrote for each Google event id. */
  links: Record<string, GoogleLink>;
  lastSyncAt?: ISODateTime;
  /**
   * Before several accounts: the one account's sealed pass. Each account now
   * keeps its own. Only MiOS's server can open a pass, and only for this
   * MiOS account (src/integrations/google/server.ts).
   */
  pass?: string;
}

export const GOOGLE_INITIAL: GoogleState = { enabled: false, accounts: [], syncTokens: {}, links: {} };

/** Connected accounts, also for data saved before several accounts. */
export const googleAccounts = (g: GoogleState): GoogleAccount[] => g.accounts ?? [];

/** The connected account that gets MiOS's tasks, or undefined (turned off, or none connected). */
export const tasksTarget = (g: GoogleState): string | undefined =>
  !g.tasksOff && g.tasksAccount && googleAccounts(g).some((a) => a.id === g.tasksAccount) ? g.tasksAccount : undefined;

/** One row of the morning check-in. */
export interface CalendarAnswer {
  eventKey: string;
  choice: "task" | "busy" | "skip";
  /** Repeating items: apply to every occurrence, or just this one. */
  scope: "once" | "series";
  mode: TaskModeId;
  /** Repeating items: what the item's time means for each task. */
  timing?: RepeatTiming;
  /** Optional: what the user filled in. Anything left out comes from the calendar item. */
  details?: CalendarTaskDetails;
}

export interface CalendarTaskDetails {
  title: string;
  priority: Priority;
  deadline?: ISODateTime;
  scheduledStart?: ISODateTime;
  estimateMinutes?: number;
}

interface Actions {
  /** `id`: a set id instead of a new one (a repeat's day task). */
  addTask(input: NewTaskInput, opts?: { id?: string }): Task;
  updateTask(id: string, patch: TaskPatch): void;
  deleteTask(id: string): void;
  setTaskState(id: string, to: ProcessState): Result<Task>;
  /** Pause a Running task: it stays Running, its timer stops. */
  pauseTask(id: string): Result<Task>;
  /** Start a paused task's timer again. */
  resumeTask(id: string): Result<Task>;

  addBlocker(taskId: string, blocker: NewBlocker): void;
  removeBlocker(taskId: string, blockerId: string, opts?: { breakingDeadlock?: number }): void;
  resolveBlocker(taskId: string, blockerId: string): void;

  moveTask(id: string, direction: "up" | "down", mode: ModeId): void;
  /**
   * Put a task first in its section of the queue. From a "waiting too long"
   * notice (`restWaiting`), its flag also rests for a few days.
   */
  moveToTop(id: string, opts?: { restWaiting?: boolean }): void;
  /** "Remind me in…" on a task waiting too long: hide its flag for this many days. */
  snoozeWaiting(id: string, days: number): void;
  sortByPriority(mode: ModeId): void;
  /** A3: the user chose to run an interrupt first, or queue it normally. */
  decideInterrupt(id: string, decision: "run_first" | "queue", usedAi?: boolean): void;

  /** B1: the user accepted an AI order (applied) or kept their own. */
  resolveAiOrder(order: string[], outcome: "accepted" | "overridden"): void;
  /** B2: apply a drafted schedule. Edited drafts count as the user's own plan. */
  resolveAiSchedule(starts: { taskId: string; start: ISODateTime }[], outcome: "accepted" | "overridden"): void;
  /** Any AI feature was used (feeds the background log). */
  logAiUse(feature: string): void;
  /** Teen pop-up answered or skipped. Product metric only; never a gate signal. */
  logPopup(feature: string, outcome: "answered" | "skipped"): void;

  /** B6: replace a task's steps. Steps with the same title keep their tick. `own` = the user wrote them. */
  setSteps(taskId: string, titles: string[], own: boolean): void;
  toggleStep(taskId: string, stepId: string): void;
  /** B5: keep a research result with the task (newest first, up to 10). */
  addResearch(taskId: string, entry: Omit<TaskResearch, "id" | "at">): TaskResearch | null;
  /** B5: the user's own summary of a research result. */
  setResearchSummary(taskId: string, researchId: string, mine: string): void;
  removeResearch(taskId: string, researchId: string): void;
  /** B7: answers to the review after a big task, or a skip. */
  saveReview(taskId: string, review: Omit<TaskReview, "at">): void;
  /**
   * A finished task's actual time: correct it, keep it (the same minutes), or
   * skip the question (null). Only the time taken changes; on time or late
   * stays as it was when finish was clicked.
   */
  checkTaskTime(taskId: string, minutes: number | null, where: TimeCheckPlace): Result<Task>;

  setStage(stage: Stage, reason?: "auto" | "manual"): void;
  /** Move the user up a stage if every gate signal passes. Returns the new stage if it changed. */
  checkStageUp(): Stage | null;
  updateSettings(patch: Partial<Settings>): void;
  /** Resources: clear today's running-task drain so far (a task left running by mistake). */
  resetDrain(): void;

  log(event: MiosEventInput): void;
  importData(json: string): Result<void>;
  loadSample(tasks: Task[]): void;

  /** C2: log an item now or at another time. Sleep takes hours slept. */
  logResource(itemId: string, opts?: { at?: ISODateTime; hours?: number; count?: number }): ResourceEntry;
  /** Daily medicines. */
  addMed(input: Omit<DailyMed, "id" | "createdAt">): DailyMed;
  updateMed(id: string, patch: Partial<Omit<DailyMed, "id" | "createdAt">>): void;
  setMedPaused(id: string, paused: boolean): void;
  /** Stops reminders; the medicine's history stays. */
  removeMed(id: string): void;
  /** Taken (now, or at an earlier time). Without a dose id it's an extra or as-needed dose. */
  takeDose(medId: string, doseId?: string, at?: ISODateTime): MedLog | null;
  /** The reminder came at the wrong time: hide it for today. */
  dismissDose(medId: string, doseId: string): void;
  undoMedLog(logId: string): void;
  removeResource(entryId: string): void;
  /** Fix the time of something logged (never later than now). */
  moveResource(entryId: string, at: ISODateTime): void;
  /** C4: set or clear (null) an item's personal tolerance. */
  setTolerance(itemId: string, tolerance: Tolerance | null): void;

  /** D1/D2: the user opened a stats drop, so remember it and never offer it again. */
  saveWrap(wrap: Wrap): void;

  /** E1: merge a parsed .ics file. Re-importing the same file changes nothing. */
  importCalendar(input: { fileName: string; name?: string; color?: string; events: CalendarEvent[] }): MergeReport;
  setCalendarColor(sourceId: string, color: string): void;
  removeCalendar(sourceId: string): void;
  /** E: the morning check-in. Each item becomes a task or busy time. */
  sortCalendarItems(answers: CalendarAnswer[]): { added: number };
  /** Ask about an item (or a whole repeating series) again. */
  forgetCalendarDecision(key: string): void;
  /** Once a day: make today's tasks for repeats (calendar and MiOS), prune old calendar items. */
  runDaily(): number;
  /** Remove extra copies of one repeat day (see `duplicateOccurrences`). Runs on open and whenever tasks change. */
  dropDuplicateDays(): void;
  /** Add a task that repeats. The task is the first occurrence. */
  addRepeatingTask(input: NewTaskInput, pattern: RepeatPattern, until?: string): Task;
  /** End a series. Tasks already made stay. */
  stopRepeating(seriesId: string): void;
  /** History: bring a deleted or replaced task back. */
  restoreTask(id: string): void;
  /** History: remove an archived task for good. */
  purgeArchived(id: string): void;

  /** E2: calendar items read from Google. `full` replaces that calendar's items. */
  applyGoogleItems(input: {
    sourceId: string;
    name: string;
    /** MiOS's own calendar in Google: shown in MiOS's colour. */
    mios?: boolean;
    /** The colour for a calendar seen for the first time (e.g. carried over from the old single account). */
    color?: string;
    items: CalendarEvent[];
    removedIds: string[];
    full: boolean;
  }): void;
  /** E2: the user moved or deleted MiOS blocks in Google. Tasks are never deleted. */
  applyGoogleTaskChanges(moves: { taskId: string; start: ISODateTime }[], cleared: string[]): void;
  updateGoogle(patch: Partial<GoogleState> | ((g: GoogleState) => Partial<GoogleState>)): void;
  /** Google calendars no longer read (unticked, or their account removed): their items leave MiOS. */
  dropGoogleSources(sourceIds: readonly string[]): void;
  /** Show or hide one calendar (any kind). */
  setCalendarHidden(sourceId: string, hidden: boolean): void;
  /** Stop syncing: Google's items leave MiOS; tasks stay. */
  disconnectGoogle(): void;
  reset(): void;
}

export type MiosStore = Data & Actions;

const now = (): ISODateTime => new Date().toISOString();
const uid = (): string => crypto.randomUUID();

const localEventListeners = new Set<(events: MiosEvent[]) => void>();

/**
 * Activity logged in this tab, as it happens. Unlike watching the event log,
 * this never fires for activity that arrives from another tab or device, so
 * work done once (like a background AI review) happens once.
 */
export const onLocalEvents = (fn: (events: MiosEvent[]) => void): (() => void) => {
  localEventListeners.add(fn);
  return () => localEventListeners.delete(fn);
};

/** A logged time can't be in the future: effects that haven't happened yet would show on the charts. */
const notLater = (at?: ISODateTime): ISODateTime => {
  const t = at ? Date.parse(at) : NaN;
  return Number.isFinite(t) && t < Date.now() ? new Date(t).toISOString() : now();
};

/** Working on one day of a repeat (steps, research) makes it that day's own, so the next day won't replace it. */
const worked = (t: Task): Partial<Task> => (seriesKeyOf(t) ? { oneOff: true } : {});

const initialData = (): Data => ({
  tasks: [],
  events: [],
  settings: DEFAULT_SETTINGS,
  startedAt: now(),
  resourceEntries: [],
  tolerances: {},
  celebrated: {},
  wraps: [],
  calendarSources: [],
  calendarEvents: [],
  calendarDecisions: {},
  google: GOOGLE_INITIAL,
  repeats: [],
  archive: [],
  meds: [],
  medLogs: [],
});

/** Blocked tasks whose blockers have all cleared wake up into Ready, like an OS process. */
const wakeUnblocked = (tasks: Task[], at: ISODateTime): Task[] => {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return tasks.map((t) => {
    if (t.state !== "blocked" || hasActiveBlockers(t, byId)) return t;
    const r = transition(t, "ready", at);
    return r.ok ? r.value : t;
  });
};

export const useMios = create<MiosStore>()(
  persist(
    (set, get) => {
      const stamp = (e: MiosEventInput): MiosEvent => ({ ...e, at: now(), stage: get().settings.stage }) as MiosEvent;
      const pushEvents = (...events: MiosEventInput[]) => {
        const stamped = events.map(stamp);
        set((s) => ({ events: [...s.events, ...stamped] }));
        localEventListeners.forEach((fn) => fn(stamped));
      };

      const replaceTask = (id: string, fn: (t: Task) => Task) =>
        set((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? fn(t) : t)) }));

      /** Reorder tasks. A manual reorder makes the order the user's own again. */
      const applyOrder = (order: Map<string, number>, aiPlanned = false) =>
        set((s) => ({
          tasks: s.tasks.map((t) =>
            order.has(t.id) ? { ...t, order: order.get(t.id)!, aiPlanned, updatedAt: now() } : t,
          ),
        }));

      /** Add a resource entry, and nothing else (logResource also answers a medicine's dose). */
      const addEntry = (itemId: string, opts: { at?: ISODateTime; hours?: number; count?: number } = {}): ResourceEntry => {
        const entry: ResourceEntry = {
          id: uid(),
          itemId,
          at: notLater(opts.at),
          ...(opts.hours !== undefined ? { hours: opts.hours } : {}),
          ...(opts.count !== undefined ? { count: opts.count } : {}),
        };
        set((s) => ({
          resourceEntries: pruneEntries([...s.resourceEntries, entry], Date.now()).sort((a, b) => a.at.localeCompare(b.at)),
        }));
        return entry;
      };

      /** A scheduled dose taken: its one answer for the day (a shared id, so devices agree). */
      const answerDose = (med: DailyMed, dose: MedDose, day: string, at: ISODateTime, entryId?: string): MedLog => {
        const startHour = get().settings.medDayStartHour ?? 0;
        const log: MedLog = {
          id: doseLogId(med.id, dose.id, day),
          medId: med.id,
          doseId: dose.id,
          day,
          at,
          status: "taken",
          ...(entryId ? { entryId } : {}),
          savedAt: now(),
        };
        set((s) => ({ medLogs: [...s.medLogs.filter((l) => !(l.medId === med.id && l.doseId === dose.id && l.day === day)), log] }));
        pushEvents({ type: "med_logged", scheduled: true, lateMinutes: minutesLate(dose.trigger, day, Date.parse(at), get().resourceEntries, startHour) });
        return log;
      };

      /** An extra or as-needed dose: it can happen many times a day. */
      const extraDose = (med: DailyMed, day: string, at: ISODateTime, entryId?: string): MedLog => {
        const log: MedLog = { id: uid(), medId: med.id, day, at, status: "taken", ...(entryId ? { entryId } : {}), savedAt: now() };
        set((s) => ({ medLogs: [...s.medLogs, log] }));
        pushEvents({ type: "med_logged", scheduled: false, lateMinutes: null });
        return log;
      };

      const queueFor = (mode: ModeId) =>
        readyQueue(mode === "general" ? get().tasks : get().tasks.filter((t) => t.mode === mode));

      /**
       * A calendar item becomes a task exactly as if the user typed it: same
       * defaults, same event log. The time comes from their own calendar, so
       * landing in protected time counts as approved (and is logged).
       */
      const createFromEvent = (
        e: CalendarEvent,
        mode: TaskModeId,
        details?: CalendarTaskDetails,
        priority: Priority = 3,
        timing?: RepeatTiming,
        id?: string,
      ): Task => {
        const input = details
          ? {
              title: details.title.trim() || e.title,
              deadline: details.deadline,
              scheduledStart: details.scheduledStart,
              estimateMinutes: details.estimateMinutes,
            }
          : taskInputFromEvent(e, timing);
        const inProtected = taskProtectedConflicts(input, get().settings).length > 0;
        return get().addTask({
          ...input,
          mode,
          priority: details?.priority ?? priority,
          protectedOverride: inProtected || undefined,
          source: { kind: "calendar", eventKey: e.key, uid: e.uid, ...(e.recurring ? { recurring: true } : {}) },
        }, { id });
      };

      /**
       * A new day of a repeating task replaces earlier days nobody touched
       * (see keepReason): started, paused, blocked, reopened, edited and
       * not-yet-due days stay. A
       * replaced day is removed (never marked done, so stats stay honest) and
       * logged. Its Google event is kept as history.
       */
      const replaceStale = (arrived: readonly Task[]) => {
        const removed = new Map<string, string>();
        for (const t of arrived) for (const old of staleOccurrences(get().tasks, t, Date.now())) removed.set(old.id, t.id);
        if (!removed.size) return;
        const at = now();
        set((s) => {
          const links = { ...s.google.links };
          for (const [id, link] of Object.entries(links)) if (removed.has(link.taskId)) delete links[id];
          return {
            archive: [
              ...s.archive,
              ...s.tasks.filter((t) => removed.has(t.id)).map((task) => ({ task, reason: "replaced" as const, at })),
            ],
            tasks: wakeUnblocked(
              s.tasks
                .filter((t) => !removed.has(t.id))
                .map((t) => ({ ...t, blockedBy: t.blockedBy.filter((b) => !(b.kind === "task" && removed.has(b.taskId))) })),
              now(),
            ),
            google: { ...s.google, links },
          };
        });
        pushEvents(...[...removed].map(([taskId, byTaskId]) => ({ type: "repeat_replaced" as const, taskId, byTaskId })));
      };

      /**
       * An extra copy of one day of a repeat (made at once in two tabs or on
       * two devices) should never have existed, so it's removed outright, not
       * archived or logged. Anything waiting on it waits on the kept copy, and
       * its Google event (if any) is deleted on the next push.
       */
      const dropDuplicates = () => {
        const extra = duplicateOccurrences(get().tasks);
        // A day deleted on another device, made again here before that reached this device: it stays deleted.
        const deleted = deletedCopies(get().tasks, get().archive.map((a) => a.task));
        if (!extra.size && !deleted.size) return;
        const kept = (id: string) => extra.get(id) ?? id;
        const gone = (id: string) => extra.has(id) || deleted.has(id);
        set((s) => ({
          tasks: s.tasks
            .filter((t) => !gone(t.id))
            .map((t) => {
              if (!t.blockedBy.some((b) => b.kind === "task" && gone(b.taskId))) return t;
              const seen = new Set<string>();
              const blockedBy = t.blockedBy
                .filter((b) => b.kind !== "task" || !deleted.has(b.taskId))
                .map((b) => (b.kind === "task" ? { ...b, taskId: kept(b.taskId) } : b))
                .filter((b) => b.kind !== "task" || (b.taskId !== t.id && !seen.has(b.taskId) && !!seen.add(b.taskId)));
              return { ...t, blockedBy };
            }),
        }));
      };

      return {
        ...initialData(),

        addTask(input, opts) {
          const at = now();
          const task: Task = {
            id: opts?.id ?? uid(),
            title: input.title.trim(),
            mode: input.mode,
            state: "ready",
            priority: input.priority,
            order: nextOrder(get().tasks),
            deadline: input.deadline,
            scheduledStart: input.scheduledStart,
            protectedOverride: input.protectedOverride,
            estimateMinutes: input.estimateMinutes,
            isInterrupt: input.isInterrupt ?? false,
            blockedBy: [],
            actualMinutes: 0,
            createdAt: at,
            updatedAt: at,
            stateChangedAt: at,
            ...(input.source ? { source: input.source } : {}),
          };
          set((s) => ({ tasks: [...s.tasks, task] }));
          pushEvents({ type: "task_created", taskId: task.id, mode: task.mode, isInterrupt: task.isInterrupt });
          // A9: a guess typed when the task is made is a guess too (B8 counts it as a cognitive action).
          if (task.estimateMinutes) pushEvents({ type: "time_guess", taskId: task.id, minutes: task.estimateMinutes });
          if (input.protectedOverride) {
            pushEvents({ type: "referee_override", taskId: task.id, blockLabel: "protected time" });
          }
          // Planned by hand: not a calendar item's time, and not a repeat's own day.
          if (task.scheduledStart && !input.source && !opts?.id) pushEvents({ type: "task_scheduled", taskId: task.id, change: "set" });
          return task;
        },

        updateTask(id, patch) {
          const before = get().tasks.find((t) => t.id === id);
          // Changing what or when on one day of a repeating task makes that day its own.
          const oneOff =
            !!before &&
            !!seriesKeyOf(before) &&
            ONE_OFF_FIELDS.some((k) => k in patch && (patch[k] ?? undefined) !== (before[k] ?? undefined));
          replaceTask(id, (t) => ({ ...t, ...patch, ...(oneOff ? { oneOff: true } : {}), updatedAt: now() }));
          if (before && patch.protectedOverride && !before.protectedOverride) {
            pushEvents({ type: "referee_override", taskId: id, blockLabel: "protected time" });
          }
          if (patch.priority !== undefined && patch.priority !== before?.priority) {
            pushEvents({ type: "decision_made", usedAi: false, feature: "priority" });
          }
          if (patch.estimateMinutes && patch.estimateMinutes !== before?.estimateMinutes) {
            pushEvents({ type: "time_guess", taskId: id, minutes: patch.estimateMinutes });
          }
          if (before && "scheduledStart" in patch && (patch.scheduledStart ?? "") !== (before.scheduledStart ?? "")) {
            pushEvents({ type: "task_scheduled", taskId: id, change: !patch.scheduledStart ? "cleared" : before.scheduledStart ? "moved" : "set" });
          }
        },

        deleteTask(id) {
          const at = now();
          const gone = get().tasks.find((t) => t.id === id);
          // A Running task's current run (a paused one's last run) leaves the time log (see core/runningTime).
          if (gone) pushEvents({ type: "task_deleted", taskId: id, wasRunning: gone.state === "running" });
          set((s) => ({
            archive: gone ? [...s.archive, { task: gone, reason: "deleted" as const, at }] : s.archive,
            tasks: wakeUnblocked(
              s.tasks
                .filter((t) => t.id !== id)
                .map((t) => ({ ...t, blockedBy: t.blockedBy.filter((b) => !(b.kind === "task" && b.taskId === id)) })),
              at,
            ),
          }));
        },

        setTaskState(id, to) {
          const { tasks, settings } = get();
          const task = tasks.find((t) => t.id === id);
          if (!task) return err("Task not found.");
          const at = now();
          const r = to === "running" ? startTask(task, tasks, settings, at) : transition(task, to, at);
          if (!r.ok) return r;

          const updated = r.value;
          set((s) => {
            const next = s.tasks.map((t) => (t.id === id ? updated : t));
            // Finishing a task can clear other tasks' blockers.
            return { tasks: to === "done" ? wakeUnblocked(next, at) : next };
          });

          pushEvents({ type: "task_state_changed", taskId: id, from: task.state, to });
          if (to === "done") {
            pushEvents({
              type: "task_completed",
              taskId: id,
              onTime: finishedOnTime(updated),
              // Not their own choice when the order or start time came from an accepted AI suggestion.
              ownChoice: !updated.aiPlanned,
            });
            get().checkStageUp();
          }
          return ok(updated);
        },

        pauseTask(id) {
          const task = get().tasks.find((t) => t.id === id);
          if (!task) return err("Task not found.");
          if (task.pausedAt) return ok(task);
          const r = pauseTask(task, now());
          if (!r.ok) return r;
          replaceTask(id, () => r.value);
          pushEvents({ type: "task_paused", taskId: id });
          return r;
        },

        resumeTask(id) {
          const task = get().tasks.find((t) => t.id === id);
          if (!task) return err("Task not found.");
          if (!task.pausedAt) return ok(task);
          const r = resumeTask(task, now());
          if (!r.ok) return r;
          replaceTask(id, () => r.value);
          pushEvents({ type: "task_resumed", taskId: id });
          return r;
        },

        addBlocker(taskId, input) {
          const at = now();
          const blocker: Blocker =
            input.kind === "task"
              ? { id: uid(), kind: "task", taskId: input.taskId }
              : { id: uid(), kind: input.kind, label: input.label.trim(), resolved: false };
          set((s) => {
            const tasks = s.tasks.map((t) => (t.id === taskId ? { ...t, blockedBy: [...t.blockedBy, blocker] } : t));
            const byId = new Map(tasks.map((t) => [t.id, t]));
            return {
              tasks: tasks.map((t) => {
                if (t.id !== taskId || t.state === "blocked" || t.state === "done") return t;
                if (!hasActiveBlockers(t, byId)) return t;
                const r = transition(t, "blocked", at);
                return r.ok ? r.value : t;
              }),
            };
          });
          pushEvents({ type: "blocker_added", taskId, kind: input.kind });
        },

        removeBlocker(taskId, blockerId, opts) {
          set((s) => ({
            tasks: wakeUnblocked(
              s.tasks.map((t) =>
                t.id === taskId ? { ...t, blockedBy: t.blockedBy.filter((b) => b.id !== blockerId) } : t,
              ),
              now(),
            ),
          }));
          if (opts?.breakingDeadlock) {
            pushEvents(
              { type: "deadlock_broken", cycleLength: opts.breakingDeadlock },
              { type: "decision_made", usedAi: false, feature: "deadlock" },
            );
          }
        },

        resolveBlocker(taskId, blockerId) {
          set((s) => ({
            tasks: wakeUnblocked(
              s.tasks.map((t) =>
                t.id === taskId
                  ? {
                      ...t,
                      blockedBy: t.blockedBy.map((b) => (b.id === blockerId && b.kind !== "task" ? { ...b, resolved: true } : b)),
                    }
                  : t,
              ),
              now(),
            ),
          }));
        },

        moveTask(id, direction, mode) {
          // Moves stay inside the task's own section (with or without a deadline).
          const { timed, untimed } = splitByDeadline(queueFor(mode));
          const section = timed.some((t) => t.id === id) ? timed : untimed;
          const order = moveInQueue(section, id, direction);
          if (!order.size) return;
          applyOrder(order);
          pushEvents({ type: "decision_made", usedAi: false, feature: "order" });
        },

        moveToTop(id, { restWaiting = true } = {}) {
          // Ahead of every other task without renumbering the rest.
          const first = Math.min(0, ...get().tasks.map((t) => t.order));
          applyOrder(new Map([[id, first - 1]]));
          if (restWaiting) get().snoozeWaiting(id, MOVE_TO_TOP_REST_DAYS);
          pushEvents({ type: "decision_made", usedAi: false, feature: "order" });
        },

        snoozeWaiting(id, days) {
          const until = new Date(Date.now() + Math.max(1, days) * 86_400_000).toISOString();
          replaceTask(id, (t) => ({ ...t, waitingSnoozedUntil: until, updatedAt: now() }));
        },

        sortByPriority(mode) {
          const sorted = readyQueue(
            mode === "general" ? get().tasks : get().tasks.filter((t) => t.mode === mode),
            "priority-deadline",
          );
          // Keep sorted tasks in the same slots they held in the global order.
          const slots = sorted.map((t) => t.order).sort((a, b) => a - b);
          applyOrder(new Map(sorted.map((t, i) => [t.id, slots[i]])));
          pushEvents({ type: "decision_made", usedAi: false, feature: "order" });
        },

        decideInterrupt(id, decision, usedAi = false) {
          if (decision === "run_first") {
            // Put it ahead of every other task without renumbering the rest.
            const first = Math.min(0, ...get().tasks.map((t) => t.order));
            applyOrder(new Map([[id, first - 1]]));
          }
          pushEvents(
            { type: "interrupt_previewed", taskId: id, decision },
            { type: "decision_made", usedAi, feature: "interrupt" },
          );
        },

        resolveAiOrder(order, outcome) {
          if (outcome === "accepted") {
            const byId = new Map(get().tasks.map((t) => [t.id, t]));
            const tasks = order.map((id) => byId.get(id)).filter((t): t is Task => !!t && t.state === "ready");
            // Same slots as before, new sequence, so tasks in other modes don't move.
            const slots = tasks.map((t) => t.order).sort((a, b) => a - b);
            applyOrder(new Map(tasks.map((t, i) => [t.id, slots[i]])), true);
          }
          pushEvents(
            { type: "ai_suggestion", feature: "priority", outcome },
            { type: "decision_made", usedAi: true, feature: "order" },
          );
        },

        resolveAiSchedule(starts, outcome) {
          const at = now();
          const byTask = new Map(starts.map((s) => [s.taskId, s.start]));
          set((s) => ({
            tasks: s.tasks.map((t) =>
              byTask.has(t.id)
                ? { ...t, scheduledStart: byTask.get(t.id), aiPlanned: outcome === "accepted", updatedAt: at }
                : t,
            ),
          }));
          // The queue follows the schedule: earliest start first, in the same
          // slots as before, so tasks outside the schedule don't move.
          const scheduled = get()
            .tasks.filter((t) => byTask.has(t.id) && t.state === "ready")
            .sort((a, b) => Date.parse(byTask.get(a.id)!) - Date.parse(byTask.get(b.id)!));
          const slots = scheduled.map((t) => t.order).sort((a, b) => a - b);
          if (scheduled.length > 1) applyOrder(new Map(scheduled.map((t, i) => [t.id, slots[i]])), outcome === "accepted");
          pushEvents(
            { type: "ai_suggestion", feature: "schedule", outcome },
            { type: "decision_made", usedAi: true, feature: "schedule" },
          );
        },

        logAiUse(feature) {
          pushEvents({ type: "ai_used", feature });
        },

        logPopup(feature, outcome) {
          pushEvents({ type: "popup_question", feature, outcome });
        },

        setSteps(taskId, titles, own) {
          const task = get().tasks.find((t) => t.id === taskId);
          if (!task) return;
          const clean = cleanSteps(titles);
          const before = new Map((task.steps ?? []).map((st) => [st.title.toLowerCase(), st]));
          const steps = clean.map((title) => {
            const old = before.get(title.toLowerCase());
            return { id: old?.id ?? uid(), title, done: old?.done ?? false };
          });
          replaceTask(taskId, (t) => ({ ...t, steps: steps.length ? steps : undefined, ...worked(t), updatedAt: now() }));
          if (own && steps.length) pushEvents({ type: "own_work", taskId, kind: "steps" });
        },

        toggleStep(taskId, stepId) {
          replaceTask(taskId, (t) => ({
            ...t,
            steps: t.steps?.map((st) => (st.id === stepId ? { ...st, done: !st.done } : st)),
            ...worked(t),
            updatedAt: now(),
          }));
        },

        addResearch(taskId, entry) {
          if (!get().tasks.some((t) => t.id === taskId)) return null;
          const item: TaskResearch = { id: uid(), at: now(), ...entry };
          replaceTask(taskId, (t) => ({ ...t, research: [item, ...(t.research ?? [])].slice(0, 10), ...worked(t), updatedAt: now() }));
          return item;
        },

        setResearchSummary(taskId, researchId, mine) {
          const text = mine.trim().slice(0, 4000);
          replaceTask(taskId, (t) => ({
            ...t,
            research: t.research?.map((r) => (r.id === researchId ? { ...r, mine: text || undefined } : r)),
            updatedAt: now(),
          }));
          if (text) pushEvents({ type: "own_work", taskId, kind: "summary" });
        },

        removeResearch(taskId, researchId) {
          replaceTask(taskId, (t) => {
            const research = t.research?.filter((r) => r.id !== researchId);
            return { ...t, research: research?.length ? research : undefined, updatedAt: now() };
          });
        },

        saveReview(taskId, review) {
          const answers = review.answers.map((a) => ({ question: a.question, answer: a.answer.trim().slice(0, 2000) }));
          const saved: TaskReview = { ...review, answers, at: now() };
          replaceTask(taskId, (t) => ({ ...t, review: saved }));
          if (reviewAnswered(saved)) pushEvents({ type: "own_work", taskId, kind: "review" });
        },

        checkTaskTime(taskId, minutes, where) {
          const task = get().tasks.find((t) => t.id === taskId);
          if (!task) return err("Task not found.");
          if (task.state !== "done") return err("Only a finished task's time can be corrected.");
          const from = Math.round(task.actualMinutes);
          const to = minutes === null ? from : cleanMinutes(minutes);
          if (to === null) return err(`Enter a time between 1 minute and ${MAX_ACTUAL_MINUTES / 60 / 24} days.`);
          const outcome = minutes === null ? "skipped" : to === from ? "kept" : "corrected";
          const at = now();
          const updated: Task = {
            ...task,
            ...(outcome === "corrected" ? { actualMinutes: to } : {}),
            timeCheckedAt: at,
            updatedAt: at,
          };
          replaceTask(taskId, () => updated);
          pushEvents({ type: "time_checked", taskId, outcome, fromMinutes: from, toMinutes: to, where });
          return ok(updated);
        },

        setStage(stage, reason = "manual") {
          const from = get().settings.stage;
          if (from === stage) return;
          // Log at the old stage, then switch: progress for the new stage starts fresh.
          pushEvents({ type: "stage_changed", from, to: stage, reason });
          set((s) => ({ settings: { ...s.settings, stage } }));
        },

        checkStageUp() {
          const { events, tasks, archive, meds, settings, startedAt } = get();
          const { ready, sealed } = sealedNowFor({ events, tasks, archive, meds, startedAt, now: Date.now() });
          // Not before sealed months are known: the counts would be partial.
          if (!ready) return null;
          const gate = gateWith(recentEvents(events, sealed), settings.stage, startedAt, now(), sealed);
          if (gate.ready && gate.to) {
            get().setStage(gate.to, "auto");
            return gate.to;
          }
          return null;
        },

        updateSettings(patch) {
          set((s) => ({ settings: { ...s.settings, ...patch } }));
        },

        resetDrain() {
          const keep = Date.now() - 30 * 86_400_000;
          set((s) => ({
            settings: { ...s.settings, drainResets: [...(s.settings.drainResets ?? []).filter((r) => Date.parse(r) > keep), now()] },
          }));
        },

        log(event) {
          pushEvents(event);
        },

        importData(json) {
          try {
            const parsed = migrateModeIds(JSON.parse(json)) as Partial<Data> & { version?: number };
            if (!Array.isArray(parsed.tasks) || !Array.isArray(parsed.events) || !parsed.settings) {
              return err("That file isn't a MiOS export.");
            }
            set({
              tasks: parsed.tasks,
              events: parsed.events,
              settings: { ...DEFAULT_SETTINGS, ...parsed.settings },
              startedAt: parsed.startedAt ?? now(),
              resourceEntries: Array.isArray(parsed.resourceEntries) ? parsed.resourceEntries : [],
              tolerances: parsed.tolerances ?? {},
              celebrated: parsed.celebrated ?? {},
              wraps: Array.isArray(parsed.wraps) ? parsed.wraps : [],
              calendarSources: fillCalendarColors(Array.isArray(parsed.calendarSources) ? parsed.calendarSources : []),
              calendarEvents: Array.isArray(parsed.calendarEvents) ? parsed.calendarEvents : [],
              calendarDecisions: parsed.calendarDecisions ?? {},
              // A different browser has no Google sign-in; keep only the MiOS calendar id so it's reused.
              google: { ...GOOGLE_INITIAL, ...(parsed.google?.calendarId ? { calendarId: parsed.google.calendarId } : {}) },
              repeats: Array.isArray(parsed.repeats) ? parsed.repeats : [],
              archive: Array.isArray(parsed.archive) ? parsed.archive : [],
              meds: Array.isArray(parsed.meds) ? parsed.meds : [],
              medLogs: Array.isArray(parsed.medLogs) ? parsed.medLogs : [],
            });
            return ok(undefined);
          } catch {
            return err("Couldn't read that file.");
          }
        },

        loadSample(tasks) {
          set((s) => ({ tasks: [...s.tasks, ...tasks] }));
        },

        logResource(itemId, opts = {}) {
          const entry = addEntry(itemId, opts);
          const kind = PRESETS_BY_ID.get(itemId)?.kind;
          pushEvents({ type: "resource_logged", kind: kind === "food" || kind === "drink" || kind === "sleep" ? kind : "other" });
          // A daily medicine that is this preset: logging it here answers its dose, so the reminder goes away.
          const startHour = get().settings.medDayStartHour ?? 0;
          const day = medDayOf(Date.parse(entry.at), startHour);
          const med = get().meds.find((m) => presetOfMed(m) === itemId && !m.removedAt && openDoseFor(m, day, get().medLogs, startHour));
          if (med) answerDose(med, openDoseFor(med, day, get().medLogs, startHour)!, day, entry.at, entry.id);
          return entry;
        },

        addMed(input) {
          const med: DailyMed = { ...input, name: input.name.trim().slice(0, 80), id: uid(), createdAt: now() };
          set((s) => ({ meds: [...s.meds, med] }));
          return med;
        },

        updateMed(id, patch) {
          set((s) => ({
            meds: s.meds.map((m) => (m.id === id ? { ...m, ...patch, ...(patch.name ? { name: patch.name.trim().slice(0, 80) } : {}) } : m)),
          }));
        },

        setMedPaused(id, paused) {
          set((s) => ({
            meds: s.meds.map((m) => {
              if (m.id !== id) return m;
              if (paused) return { ...m, pausedAt: now() };
              const rest = { ...m };
              delete rest.pausedAt;
              return rest;
            }),
          }));
        },

        removeMed(id) {
          set((s) => ({ meds: s.meds.map((m) => (m.id === id ? { ...m, removedAt: now() } : m)) }));
        },

        takeDose(medId, doseId, at) {
          const med = get().meds.find((m) => m.id === medId);
          if (!med) return null;
          const startHour = get().settings.medDayStartHour ?? 0;
          const takenAt = notLater(at);
          // A reminder answers today's dose; otherwise the dose counts for the day it was taken.
          const day = medDayOf(doseId ? Date.now() : Date.parse(takenAt), startHour);
          // Without a dose (Log a dose, Taken earlier): it answers that day's open dose first, and is extra only after.
          const dose = doseId ? med.doses.find((d) => d.id === doseId) : openDoseFor(med, day, get().medLogs, startHour);
          // A preset medicine also moves the charts, like logging it in Resources.
          const presetId = presetOfMed(med);
          const entry = presetId ? addEntry(presetId, { at: takenAt }) : undefined;
          return dose ? answerDose(med, dose, day, takenAt, entry?.id) : extraDose(med, day, takenAt, entry?.id);
        },

        dismissDose(medId, doseId) {
          const day = medDayOf(Date.now(), get().settings.medDayStartHour ?? 0);
          const log: MedLog = { id: doseLogId(medId, doseId, day), medId, doseId, day, at: now(), status: "dismissed", savedAt: now() };
          set((s) => ({ medLogs: [...s.medLogs.filter((l) => !(l.medId === medId && l.doseId === doseId && l.day === day)), log] }));
          pushEvents({ type: "med_dismissed" });
        },

        undoMedLog(logId) {
          const log = get().medLogs.find((l) => l.id === logId);
          if (!log) return;
          set((s) => ({
            medLogs: s.medLogs.filter((l) => l.id !== logId),
            resourceEntries: log.entryId ? s.resourceEntries.filter((e) => e.id !== log.entryId) : s.resourceEntries,
          }));
        },

        moveResource(entryId, at) {
          const when = notLater(at);
          set((s) => ({
            resourceEntries: s.resourceEntries.map((e) => (e.id === entryId ? { ...e, at: when } : e)).sort((a, b) => a.at.localeCompare(b.at)),
            // A medicine logged from Daily medicines keeps its log in step.
            medLogs: s.medLogs.map((l) => (l.entryId === entryId ? { ...l, at: when } : l)),
          }));
        },

        removeResource(entryId) {
          // A medicine removed here takes its dose answer with it, so the reminder comes back.
          set((s) => ({
            resourceEntries: s.resourceEntries.filter((e) => e.id !== entryId),
            medLogs: s.medLogs.filter((l) => l.entryId !== entryId),
          }));
        },

        setTolerance(itemId, tolerance) {
          set((s) => {
            const next = { ...s.tolerances };
            if (tolerance) next[itemId] = tolerance;
            else delete next[itemId];
            return { tolerances: next };
          });
        },

        saveWrap(wrap) {
          set((s) => ({
            celebrated: { ...s.celebrated, [wrap.key]: now() },
            wraps: [wrap, ...s.wraps.filter((w) => w.key !== wrap.key)].slice(0, 30),
          }));
        },

        importCalendar({ fileName, name, color, events }) {
          const at = now();
          const others = get().calendarSources;
          const existing = others.find((c) => c.kind === "ics" && c.fileName === fileName);
          // A colour the user picked stays; otherwise the file's own, otherwise the next free one.
          const fileColor = normalizeColor(color);
          const source: CalendarSource = existing
            ? { ...existing, name: name ?? existing.name, importedAt: at, color: existing.color ?? fileColor ?? nextCalendarColor(others) }
            : {
                id: uid(),
                kind: "ics",
                name: name ?? fileName.replace(/\.ics$/i, ""),
                fileName,
                importedAt: at,
                color: fileColor ?? nextCalendarColor(others),
              };
          const { events: merged, report } = mergeEvents(
            get().calendarEvents,
            events.map((e) => ({ ...e, sourceId: source.id })),
            get().tasks,
            Date.now(),
          );
          // A file whose items were all already here (e.g. MiOS's own export) leaves no empty calendar behind.
          const keep = !!existing || merged.some((e) => e.sourceId === source.id);
          set((s) => ({
            calendarEvents: merged,
            calendarSources: keep ? [...s.calendarSources.filter((c) => c.id !== source.id), source] : s.calendarSources,
          }));
          return report;
        },

        setCalendarColor(sourceId, color) {
          const c = normalizeColor(color);
          if (!c) return;
          set((s) => ({ calendarSources: s.calendarSources.map((x) => (x.id === sourceId ? { ...x, color: c } : x)) }));
        },

        removeCalendar(sourceId) {
          set((s) => {
            const left = s.calendarEvents.filter((e) => e.sourceId !== sourceId);
            const pruned = pruneCalendar(left, s.calendarDecisions, Date.now());
            return {
              calendarSources: s.calendarSources.filter((c) => c.id !== sourceId),
              calendarEvents: pruned.events,
              calendarDecisions: pruned.decisions,
            };
          });
        },

        sortCalendarItems(answers) {
          const at = now();
          let added = 0;
          const decisions: Record<string, CalendarDecision> = {};
          const made: Task[] = [];
          for (const a of answers) {
            const e = get().calendarEvents.find((x) => x.key === a.eventKey);
            if (!e) continue;
            const scope = e.recurring && a.choice !== "skip" ? a.scope : "once";
            const key = scope === "series" ? decisionKey.series(e) : decisionKey.once(e);
            if (a.choice === "task") {
              // Never make a second task for the same item, however often this runs.
              const already = get().tasks.find((t) => t.source?.eventKey === e.key);
              const timing = scope === "series" ? a.timing : undefined;
              const task = already ?? createFromEvent(e, a.mode, a.details, 3, timing);
              if (!already) {
                added++;
                made.push(task);
              }
              decisions[key] = { choice: "task", taskId: task.id, mode: a.mode, priority: task.priority, ...(timing ? { timing } : {}), at };
              if (scope === "series") decisions[decisionKey.once(e)] = { choice: "task", taskId: task.id, at };
            } else {
              decisions[key] = { choice: "busy", ...(a.choice === "skip" ? { skipped: true } : {}), at };
            }
          }
          set((s) => ({ calendarDecisions: { ...s.calendarDecisions, ...decisions } }));
          replaceStale(made);
          return { added };
        },

        forgetCalendarDecision(key) {
          set((s) => {
            const next = { ...s.calendarDecisions };
            delete next[key];
            return { calendarDecisions: next };
          });
        },

        addRepeatingTask(input, pattern, until) {
          const series = makeSeries({ ...input, title: input.title.trim() }, pattern, { id: uid(), now: Date.now(), until });
          // The first day follows the same rule as every later one: one id per series and day.
          const task = get().addTask(input, { id: occurrenceTaskId(series.id, series.anchorDay) });
          set((s) => ({
            repeats: [...s.repeats, series],
            tasks: s.tasks.map((t) => (t.id === task.id ? { ...t, repeat: { seriesId: series.id, day: series.anchorDay } } : t)),
          }));
          // The start time of the whole repeat, set by hand once.
          if (task.scheduledStart) pushEvents({ type: "task_scheduled", taskId: task.id, change: "set" });
          return get().tasks.find((t) => t.id === task.id)!;
        },

        stopRepeating(seriesId) {
          set((s) => ({ repeats: s.repeats.map((r) => (r.id === seriesId && !r.stoppedAt ? { ...r, stoppedAt: now() } : r)) }));
        },

        restoreTask(id) {
          const entry = get().archive.find((a) => a.task.id === id);
          if (!entry || get().tasks.some((t) => t.id === id)) return;
          const at = now();
          set((s) => {
            const byId = new Map(s.tasks.map((t) => [t.id, t]));
            // Task blockers pointing at tasks that are gone are dropped.
            const blockedBy = entry.task.blockedBy.filter((b) => b.kind !== "task" || byId.has(b.taskId));
            const base: Task = { ...entry.task, blockedBy, runningSince: undefined, pausedAt: undefined, updatedAt: at };
            // A finished task comes back finished; anything else comes back to Ready (or Blocked).
            // The state change marks it as touched, so a restored repeat day isn't replaced again.
            const restored: Task =
              base.state === "done"
                ? base
                : {
                    ...base,
                    state: hasActiveBlockers(base, byId) ? "blocked" : "ready",
                    completedAt: undefined,
                    stateChangedAt: at,
                  };
            return { tasks: [...s.tasks, restored], archive: s.archive.filter((a) => a.task.id !== id) };
          });
        },

        purgeArchived(id) {
          set((s) => ({ archive: s.archive.filter((a) => a.task.id !== id) }));
        },

        dropDuplicateDays() {
          dropDuplicates();
        },

        runDaily() {
          const nowMs = Date.now();
          // Calendars saved before colours existed get one here.
          set((s) => ({ archive: pruneArchive(s.archive, nowMs), calendarSources: fillCalendarColors(s.calendarSources) }));
          const pruned = pruneCalendar(get().calendarEvents, get().calendarDecisions, nowMs);
          set({ calendarEvents: pruned.events, calendarDecisions: pruned.decisions });
          const due = autoTasksToday(get().calendarEvents, get().calendarDecisions, get().tasks, nowMs);
          const at = now();
          const decisions: Record<string, CalendarDecision> = {};
          const made: Task[] = [];
          for (const e of due) {
            if (get().tasks.some((t) => t.source?.eventKey === e.key)) continue;
            const series = get().calendarDecisions[decisionKey.series(e)];
            // Shared id: two tabs or devices adding today's occurrence make one task, not two.
            const task = createFromEvent(e, series?.mode ?? "daily-life", undefined, series?.priority, series?.timing, calendarTaskId(e.key));
            decisions[decisionKey.once(e)] = { choice: "task", taskId: task.id, at };
            made.push(task);
          }
          if (due.length) set((s) => ({ calendarDecisions: { ...s.calendarDecisions, ...decisions } }));

          // Two copies of one day (made at once in two tabs or on two devices): keep one.
          get().dropDuplicateDays();

          // Repeating tasks made in MiOS: today's occurrence, once (a deleted one stays deleted).
          const archived = get().archive.map((a) => a.task);
          const occurrences = dueOccurrences(get().repeats, get().tasks, nowMs, archived);
          for (const o of occurrences) {
            const task = get().addTask(
              {
                title: o.title,
                mode: o.mode,
                priority: o.priority,
                scheduledStart: o.scheduledStart,
                deadline: o.deadline,
              },
              { id: occurrenceTaskId(o.seriesId, o.day) },
            );
            set((s) => ({ tasks: s.tasks.map((t) => (t.id === task.id ? { ...t, repeat: { seriesId: o.seriesId, day: o.day } } : t)) }));
            made.push(get().tasks.find((t) => t.id === task.id)!);
          }
          replaceStale(made);
          return due.length + occurrences.length;
        },

        applyGoogleItems({ sourceId, name, mios, color, items, removedIds, full }) {
          set((s) => {
            const removed = new Set(removedIds);
            const kept = s.calendarEvents.filter((e) =>
              full ? e.sourceId !== sourceId : !(e.externalId && removed.has(e.externalId)),
            );
            const { events } = mergeEvents(kept, items.map((e) => ({ ...e, sourceId })), s.tasks, Date.now());
            const old = s.calendarSources.find((c) => c.id === sourceId);
            const has = !!old;
            const source: CalendarSource = {
              id: sourceId,
              kind: "google",
              name,
              importedAt: now(),
              ...(mios ? { mios: true } : { color: old?.color ?? color ?? nextCalendarColor(s.calendarSources) }),
              ...(old?.hidden ? { hidden: true } : {}),
            };
            return {
              calendarEvents: events,
              calendarSources: has ? s.calendarSources.map((c) => (c.id === sourceId ? source : c)) : [...s.calendarSources, source],
            };
          });
        },

        applyGoogleTaskChanges(moves, cleared) {
          if (!moves.length && !cleared.length) return;
          const at = now();
          const startById = new Map(moves.map((m) => [m.taskId, m.start]));
          const clear = new Set(cleared);
          set((s) => ({
            tasks: s.tasks.map((t) => {
              // Moving or deleting one day of a repeat in Google makes that day its own, as an edit in MiOS would.
              const oneOff = seriesKeyOf(t) ? { oneOff: true } : {};
              if (clear.has(t.id)) return { ...t, scheduledStart: undefined, protectedOverride: undefined, ...oneOff, updatedAt: at };
              // Moved by the user in their own calendar: their own plan now.
              if (startById.has(t.id)) return { ...t, scheduledStart: startById.get(t.id), aiPlanned: false, ...oneOff, updatedAt: at };
              return t;
            }),
          }));
        },

        updateGoogle(patch) {
          set((s) => ({ google: { ...s.google, ...(typeof patch === "function" ? patch(s.google) : patch) } }));
        },

        dropGoogleSources(sourceIds) {
          if (!sourceIds.length) return;
          const drop = new Set(sourceIds);
          set((s) => {
            const left = s.calendarEvents.filter((e) => !drop.has(e.sourceId));
            const pruned = pruneCalendar(left, s.calendarDecisions, Date.now());
            const syncTokens = { ...s.google.syncTokens };
            for (const id of drop) delete syncTokens[id];
            return {
              calendarEvents: pruned.events,
              calendarDecisions: pruned.decisions,
              calendarSources: s.calendarSources.filter((c) => !drop.has(c.id)),
              google: { ...s.google, syncTokens },
            };
          });
        },

        setCalendarHidden(sourceId, hidden) {
          set((s) => ({
            calendarSources: s.calendarSources.map((c) => {
              if (c.id !== sourceId) return c;
              const next: CalendarSource = { ...c, hidden: true };
              if (!hidden) delete next.hidden;
              return next;
            }),
          }));
        },

        disconnectGoogle() {
          set((s) => {
            const left = s.calendarEvents.filter((e) => !e.sourceId.startsWith("google:"));
            const pruned = pruneCalendar(left, s.calendarDecisions, Date.now());
            return {
              calendarEvents: pruned.events,
              calendarDecisions: pruned.decisions,
              calendarSources: s.calendarSources.filter((c) => c.kind !== "google"),
              // Keep the calendar id: reconnecting the same account reuses the same MiOS calendar instead of making another.
              google: { ...GOOGLE_INITIAL, calendarId: s.google.calendarId, tasksAccount: s.google.tasksAccount },
            };
          });
        },

        reset() {
          set(initialData());
        },
      };
    },
    {
      name: STORAGE_KEY,
      version: SCHEMA_VERSION,
      // `window.localStorage` throws on the server, which tells persist to skip storage there.
      // When the browser's storage is full, saving is skipped and the app says so (see storageHealth).
      // The demo keeps its own copy in its tab, starting from made-up data.
      storage: createJSONStorage(() =>
        safeStorage(appStorage({ [STORAGE_KEY]: () => JSON.stringify({ state: buildDemoData(initialData(), Date.now(), demoLang()), version: SCHEMA_VERSION }) })),
      ),
      partialize: ({
        tasks,
        events,
        settings,
        startedAt,
        resourceEntries,
        tolerances,
        celebrated,
        wraps,
        calendarSources,
        calendarEvents,
        calendarDecisions,
        google,
        repeats,
        archive,
        meds,
        medLogs,
      }) => ({
        tasks,
        events,
        settings,
        startedAt,
        resourceEntries,
        tolerances,
        celebrated,
        wraps,
        calendarSources,
        calendarEvents,
        calendarDecisions,
        google,
        repeats,
        archive,
        meds,
        medLogs,
      }),
      // Bump SCHEMA_VERSION and migrate here when the stored shape changes.
      migrate: (persisted) => migrateModeIds(persisted) as Data,
    },
  ),
);

followOtherTabs(STORAGE_KEY, () => useMios.persist.rehydrate());

/** Serialize everything for a JSON export. */
export const exportSnapshot = (): string => {
  const s = useMios.getState();
  const { tasks, events, settings, startedAt, resourceEntries, tolerances, celebrated, wraps } = s;
  const { calendarSources, calendarEvents, calendarDecisions, google, repeats, archive, meds, medLogs } = s;
  return JSON.stringify(
    {
      version: SCHEMA_VERSION,
      exportedAt: now(),
      tasks,
      events,
      settings,
      startedAt,
      resourceEntries,
      tolerances,
      celebrated,
      wraps,
      calendarSources,
      calendarEvents,
      calendarDecisions,
      google: { calendarId: google.calendarId },
      repeats,
      archive,
      meds,
      medLogs,
    },
    null,
    2,
  );
};
