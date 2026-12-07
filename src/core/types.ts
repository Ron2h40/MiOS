/**
 * Domain types for the MiOS core.
 *
 * Everything in `src/core` is plain TypeScript: no React, no Next.js, no AI.
 * The OS core must work with AI fully turned off,
 * so UI and AI layers depend on this module, never the other way round.
 */

/** ISO-8601 timestamp, e.g. "2026-11-05T14:00:00.000Z". */
export type ISODateTime = string;

/** A1: every task is in exactly one process state. */
export type ProcessState = "ready" | "running" | "blocked" | "done";

export const PROCESS_STATES: readonly ProcessState[] = ["ready", "running", "blocked", "done"];

/** 1 = highest priority, 4 = lowest. */
export type Priority = 1 | 2 | 3 | 4;

/** Concrete life areas a task can belong to. "general" is a view, not a home for tasks. */
export type TaskModeId = "work" | "daily-life" | "chores";
export type ModeId = TaskModeId | "general";

/** A4: what a task can be blocked by. */
export type Blocker =
  | { id: string; kind: "task"; taskId: string }
  | { id: string; kind: "person"; label: string; resolved: boolean }
  | { id: string; kind: "event"; label: string; resolved: boolean };

export interface Task {
  id: string;
  title: string;
  mode: TaskModeId;
  state: ProcessState;
  priority: Priority;
  /** Manual position in the user's queue (lower runs first). */
  order: number;
  deadline?: ISODateTime;
  /** Optional planned start, used by the referee (A6) to check protected time. */
  scheduledStart?: ISODateTime;
  /** User approved scheduling into protected time (A6). */
  protectedOverride?: boolean;
  blockedBy: Blocker[];
  /** The task's order or start time came from an accepted AI suggestion (B1/B2). */
  aiPlanned?: boolean;
  /** A3: flagged as an incoming interrupt. */
  isInterrupt: boolean;
  /** A9: user's guess, in minutes, made before starting. */
  estimateMinutes?: number;
  /** A9: accumulated running time, in minutes. */
  actualMinutes: number;
  /** Set while the task is Running and its timer is on; used to accumulate actual time. */
  runningSince?: ISODateTime;
  /**
   * Set while a Running task is paused: it stays in Running (and counts
   * toward the cap), but its timer is off until it's resumed.
   */
  pausedAt?: ISODateTime;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  /** When the task last changed state (used by starvation, A5). */
  stateChangedAt: ISODateTime;
  completedAt?: ISODateTime;
  /** "Waiting too long" is hidden until then ("Remind me in 3 days"). */
  waitingSnoozedUntil?: ISODateTime;
  /** When the user last checked or corrected the actual time (kept or changed). */
  timeCheckedAt?: ISODateTime;
  /** E1/E2: the calendar item this task was made from, so it's never added twice. */
  source?: { kind: "calendar"; eventKey: string; uid: string; recurring?: boolean };
  /** A repeating task made in MiOS: which series and which local day ("YYYY-MM-DD"). */
  repeat?: { seriesId: string; day: string };
  /** One day of a repeating series that the user changed by hand; it is never replaced by the next one. */
  oneOff?: boolean;
  /** B6: a big task split into steps, ticked off inside the task. */
  steps?: TaskStep[];
  /** B5: research saved with the task, newest first. */
  research?: TaskResearch[];
  /** B7: the review after finishing a big task (answered or skipped). */
  review?: TaskReview;
}

export interface TaskStep {
  id: string;
  title: string;
  done: boolean;
}

export interface ResearchSource {
  title: string;
  url: string;
}

export interface TaskResearch {
  id: string;
  at: ISODateTime;
  question: string;
  sources: ResearchSource[];
  /** Child stage: the AI's summary of the sources. */
  summary?: string;
  /** Teen stage: what the AI said to look for (never an answer). */
  guide?: string;
  /** The user's own summary, in their words. */
  mine?: string;
  /** How the sources were chosen, for "Why?". */
  why?: string;
  /** Where the sources came from: Google Search, or Wikipedia when Google Search isn't available. */
  provider?: "google" | "wikipedia";
}

export interface TaskReview {
  at: ISODateTime;
  /** Questions and the user's answers; empty answers mean the question was left blank. */
  answers: { question: string; answer: string }[];
  /** The questions came from AI (child and teen) rather than MiOS's fixed list. */
  ai: boolean;
  skipped?: boolean;
}

/** A6: recurring protected time, e.g. sleep or gym. Times are local "HH:MM". */
export interface ProtectedBlock {
  id: string;
  label: string;
  /** 0 = Sunday … 6 = Saturday. Empty means every day. */
  days: number[];
  start: string;
  end: string;
}

/** Assistant stages (Core concepts). */
export type Stage = "child" | "teen" | "adult";
export const STAGES: readonly Stage[] = ["child", "teen", "adult"];

export interface Settings {
  stage: Stage;
  /** A6: max tasks Running at once, 1 to 3. */
  runningCap: 1 | 2 | 3;
  /** A5: days before a blocked or waiting task is flagged. */
  starvationDays: number;
  protectedBlocks: ProtectedBlock[];
  /** Default estimate used for projections when a task has none. */
  defaultEstimateMinutes: number;
  /** When the user finished onboarding and saw the AI disclosure. */
  onboardedAt?: ISODateTime;
  /** Daily medicines: the hour a new medicine day starts (0 = midnight). */
  medDayStartHour?: number;
  /** "Reset the drain" (Resources): running-task drain before each of these times that day stops counting. Last 30 days. */
  drainResets?: ISODateTime[];
  /** "I use nicotine most days": the dip between doses, and repeat doses counting for less. */
  dailyNicotine?: boolean;
  /** Nicotine presets the person put on the Focus card and the phone's log sheet. */
  nicotineShortcuts?: string[];
  /** The puff count last used for a vape session. */
  vapePuffs?: number;
}
