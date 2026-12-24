import type { ISODateTime, ProcessState, Stage, TaskModeId } from "./types";

/**
 * Metrics event log.
 *
 * Metrics are tracked from day one: overrides, pop-up answers vs skips,
 * on-time finishes, stage-ups, streaks and retention.
 * Every user action that feeds the progress gate or a success metric is
 * appended here. Events are never edited or deleted, so all-time stats survive
 * stage changes.
 */
export type MiosEvent =
  | { type: "task_created"; at: ISODateTime; stage: Stage; taskId: string; mode: TaskModeId; isInterrupt: boolean }
  | { type: "task_state_changed"; at: ISODateTime; stage: Stage; taskId: string; from: ProcessState; to: ProcessState }
  /** A Running task was paused (timer off, still Running) or resumed. */
  | { type: "task_paused"; at: ISODateTime; stage: Stage; taskId: string }
  | { type: "task_resumed"; at: ISODateTime; stage: Stage; taskId: string }
  /** A task was deleted. One in Running (running or paused) loses its current or last run from the time log. */
  | { type: "task_deleted"; at: ISODateTime; stage: Stage; taskId: string; wasRunning: boolean }
  | {
      type: "task_completed";
      at: ISODateTime;
      stage: Stage;
      taskId: string;
      /** null when the task had no deadline: its own type, left out of the on-time rate. */
      onTime: boolean | null;
      /** True when the user ordered/scheduled it without AI help. */
      ownChoice: boolean;
    }
  | { type: "decision_made"; at: ISODateTime; stage: Stage; usedAi: boolean; feature: string }
  | { type: "ai_suggestion"; at: ISODateTime; stage: Stage; feature: string; outcome: "accepted" | "overridden" }
  | { type: "popup_question"; at: ISODateTime; stage: Stage; feature: string; outcome: "answered" | "skipped" }
  | { type: "interrupt_previewed"; at: ISODateTime; stage: Stage; taskId: string; decision: "run_first" | "queue" }
  | { type: "deadlock_broken"; at: ISODateTime; stage: Stage; cycleLength: number }
  | { type: "referee_override"; at: ISODateTime; stage: Stage; taskId: string; blockLabel: string }
  | { type: "stage_changed"; at: ISODateTime; stage: Stage; from: Stage; to: Stage; reason: "auto" | "manual" }
  | { type: "time_guess"; at: ISODateTime; stage: Stage; taskId: string; minutes: number }
  | { type: "blocker_added"; at: ISODateTime; stage: Stage; taskId: string; kind: "task" | "person" | "event" }
  | { type: "ai_used"; at: ISODateTime; stage: Stage; feature: string }
  /** An unfinished, untouched day of a repeating task was replaced by the next one. */
  | { type: "repeat_replaced"; at: ISODateTime; stage: Stage; taskId: string; byTaskId: string }
  /** B5–B7: the user did the thinking: wrote a summary, wrote steps, or answered a review. */
  | { type: "own_work"; at: ISODateTime; stage: Stage; taskId: string; kind: "summary" | "steps" | "review" }
  /**
   * Daily medicines. Habits only: never which medicine. `lateMinutes` is null
   * when the dose had no due time; `scheduled` is false for an extra or
   * as-needed dose.
   */
  | { type: "med_logged"; at: ISODateTime; stage: Stage; scheduled: boolean; lateMinutes: number | null }
  | { type: "med_dismissed"; at: ISODateTime; stage: Stage }
  /**
   * The user was shown a finished task's actual time and kept it, corrected it
   * from `fromMinutes` to `toMinutes`, or skipped the question. The task's
   * on-time result never changes.
   */
  | {
      type: "time_checked";
      at: ISODateTime;
      stage: Stage;
      taskId: string;
      outcome: "kept" | "corrected" | "skipped";
      fromMinutes: number;
      toMinutes: number;
      where: "finish_check" | "review" | "history";
    }
  | CountOnlyEvent;

/**
 * Kept only to count which features get used. They change nothing the user
 * sees (streaks, records, stages, summaries) and never go to the AI: check
 * with `isCountOnly` anywhere that reads every event.
 */
export type CountOnlyEvent =
  /** A planned start set, moved or cleared by hand. Plans from the AI, a calendar or a repeat aren't logged here. */
  | { type: "task_scheduled"; at: ISODateTime; stage: Stage; taskId: string; change: "set" | "moved" | "cleared" }
  /** Something logged in Resources: only the broad kind, never the item. Medicine and nicotine are both "other". */
  | { type: "resource_logged"; at: ISODateTime; stage: Stage; kind: "food" | "drink" | "sleep" | "other" };

export const isCountOnly = (e: MiosEvent): e is CountOnlyEvent => e.type === "task_scheduled" || e.type === "resource_logged";

export type MiosEventType = MiosEvent["type"];

/** Distributive Omit so each union member keeps its own fields. */
type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

/** An event before the store stamps it with time and stage. */
export type MiosEventInput = DistributiveOmit<MiosEvent, "at" | "stage">;
