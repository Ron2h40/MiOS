/**
 * Shared types for the AI assistant.
 *
 * Used by both the browser and the server route, so this file holds types and
 * plain data only. The OS core in `src/core` never imports from here: MiOS
 * must keep working with AI turned off.
 */
import type { ConclusionNumbers, EstimateExample, ISODateTime, ModeHabit, Priority, ProcessState, ProgressNote, ProgressNumbers, ProtectedBlock, ResearchSource, Stage, TaskModeId } from "@/core";

/** The P0 AI features. Each one follows the stage rules in `STAGE_POLICY`. */
export type AiFeature = "priority" | "schedule" | "interrupt" | "estimate";

export const AI_FEATURES: Record<AiFeature, { code: string; label: string; skill: string }> = {
  priority: { code: "B1", label: "Priority help", skill: "deciding what to do first when several things compete" },
  schedule: { code: "B2", label: "Scheduling help", skill: "laying tasks out in time around fixed commitments" },
  interrupt: { code: "B3", label: "Interrupt warning", skill: "judging what an unexpected request would push back" },
  estimate: { code: "B4", label: "Task load estimate", skill: "guessing how long and how hard a task will be" },
};

// ---------------------------------------------------------------------------
// Context sent to the model (kept small to save tokens)
// ---------------------------------------------------------------------------

export interface AiTask {
  id: string;
  title: string;
  mode: TaskModeId;
  state: ProcessState;
  priority: Priority;
  deadline?: ISODateTime;
  estimateMinutes?: number;
  actualMinutes: number;
  scheduledStart?: ISODateTime;
  blocked: boolean;
}

export interface AiContext {
  stage: Stage;
  /** The user's local time, so the model reasons about "today" correctly. */
  now: ISODateTime;
  timeZone: string;
  /** Latest notes from the background analysis log (B8). */
  notes: string[];
}

// ---------------------------------------------------------------------------
// Requests and responses, one pair per kind
// ---------------------------------------------------------------------------

export interface PriorityRequest {
  tasks: AiTask[];
}
export interface PriorityResult {
  order: string[];
  reasons: { taskId: string; why: string }[];
  why: string;
}

export interface ScheduleRequest {
  tasks: AiTask[];
  protectedBlocks: ProtectedBlock[];
  defaultEstimateMinutes: number;
}
/**
 * B2: the AI only suggests the order for today, with a reason per task. MiOS
 * works out the start times itself (layoutSchedule in core), so every time is
 * valid: after now, around protected and busy time, before midnight.
 */
export interface ScheduleResult {
  order: string[];
  reasons: { taskId: string; why: string }[];
  why: string;
}

export interface InterruptRequest {
  interrupt: AiTask;
  interruptMinutes: number;
  pushedBack: { title: string; delayMinutes: number; newlyLate: boolean; deadline?: ISODateTime }[];
}
export interface InterruptResult {
  severity: "none" | "low" | "high";
  warning: string;
  why: string;
}

export interface EstimateRequest {
  /** The task, with its steps (the user's guess is `guess`, not in here). */
  task: AiTask & { steps?: { title: string; done: boolean }[] };
  /** The user's own guess, in minutes. */
  guess?: number;
  /** Past timed tasks most like this one, closest first. */
  history: EstimateExample[];
  /** The user's guessing habit in each mode, counted by MiOS. */
  habits: ModeHabit[];
  /** Focus and Energy right now (0–100, MiOS's own model): a hint only. */
  levels?: { focus: number; energy: number };
}
export interface EstimateResult {
  minutes: number;
  effort: "low" | "medium" | "high";
  why: string;
}

/** B8: background analysis of recent activity. */
export interface AnalyzeRequest {
  triggers: string[];
  recentEvents: string[];
  tasks: AiTask[];
  previousSummary: string;
  /** Habit summaries with nothing identifying (e.g. daily medicine doses, never which medicine). */
  habits?: string[];
}
export interface AnalyzeResult {
  summary: string;
  notes: string[];
}

// ---------------------------------------------------------------------------
// P1 features (B5–B7). No teen pop-ups: their teen versions are the friction.
// ---------------------------------------------------------------------------

export const ASSIST_CODES = { research: "B5", breakdown: "B6", review: "B7" } as const;

/** B5: child gets a summary with sources; teen gets sources and what to look for, never an answer. */
export interface ResearchRequest {
  question: string;
  task: { title: string; mode: TaskModeId };
}
export interface ResearchResult {
  summary?: string;
  guide?: string;
  /** Always from search results (Google, or Wikipedia as a fallback), never written by the model. */
  sources: ResearchSource[];
  why: string;
  provider: "google" | "wikipedia";
  /** Google's search suggestions, which must be shown with grounded answers. Not saved. */
  searchWidget?: string;
}

/** B6, child: the AI splits a big task into steps. */
export interface BreakdownRequest {
  task: AiTask;
}
export interface BreakdownResult {
  steps: string[];
  why: string;
}

/** B6, teen: the user splits it; the AI only comments. `step` is 1-based, 0 = the plan as a whole. */
export interface CheckStepsRequest {
  task: AiTask;
  steps: string[];
}
export interface CheckStepsResult {
  notes: { step: number; note: string }[];
  why: string;
}

/** B7: 2 or 3 reflection questions after a big task. No judgment. */
export interface ReviewRequest {
  task: AiTask & { stepsDone: number; stepsTotal: number; onTime: boolean | null };
}
export interface ReviewResult {
  questions: string[];
  why: string;
}

/**
 * Activity page: a note on progress with one supportive tip, written from
 * anonymous numbers only (no task titles, no medicine names).
 */
export type ProgressRequest = ProgressNumbers;
export type ProgressResult = ProgressNote;

/**
 * History in chunks: one or two sentences on a sealed month that stood out,
 * saved in its chunk for MiOS's own reading of history (not shown for now).
 * From the month's numbers and moments only: no task text, no medicine names,
 * no learned notes.
 */
export type ConclusionRequest = ConclusionNumbers;
export interface ConclusionResult {
  conclusion: string;
}

/**
 * The in-app guide: answers questions about using MiOS. It gets the open page
 * and the conversation so far, never the user's tasks, logs or medicines.
 */
export interface GuideRequest {
  question: string;
  /** The page the user is on, e.g. "Calendar" or "Phone · Home". */
  page: string;
  /** Earlier turns of this conversation, oldest first (kept short). */
  history: { from: "you" | "guide"; text: string }[];
}
export interface GuideResult {
  answer: string;
}

// ---------------------------------------------------------------------------
// Teen-stage pop-up questions
// ---------------------------------------------------------------------------

export type PopupFormat = "choice" | "text" | "order" | "number";
export const POPUP_FORMATS: readonly PopupFormat[] = ["choice", "text", "order", "number"];

export interface PopupQuestion {
  id: string;
  feature: AiFeature;
  format: PopupFormat;
  /** A short made-up scenario, never about the user's real tasks. */
  prompt: string;
  /** "choice": the options. "order": the items to arrange. */
  options?: string[];
  /** "number": the unit, e.g. "minutes". */
  unit?: string;
  /** A suggested way to think about it. Shown after the user answers; never graded. */
  suggested: string;
}

export interface PopupRequest {
  feature: AiFeature;
  formats: PopupFormat[];
  /** Prompts already used, so the model doesn't repeat them. */
  avoid: string[];
}
export interface PopupResult {
  questions: Omit<PopupQuestion, "id" | "feature">[];
}

// ---------------------------------------------------------------------------
// Wire format of POST /api/ai
// ---------------------------------------------------------------------------

export interface AiRequestMap {
  priority: PriorityRequest;
  schedule: ScheduleRequest;
  interrupt: InterruptRequest;
  estimate: EstimateRequest;
  analyze: AnalyzeRequest;
  popup: PopupRequest;
  research: ResearchRequest;
  breakdown: BreakdownRequest;
  checkSteps: CheckStepsRequest;
  review: ReviewRequest;
  progress: ProgressRequest;
  guide: GuideRequest;
  conclusion: ConclusionRequest;
}
export interface AiResultMap {
  priority: PriorityResult;
  schedule: ScheduleResult;
  interrupt: InterruptResult;
  estimate: EstimateResult;
  analyze: AnalyzeResult;
  popup: PopupResult;
  research: ResearchResult;
  breakdown: BreakdownResult;
  checkSteps: CheckStepsResult;
  review: ReviewResult;
  progress: ProgressResult;
  guide: GuideResult;
  conclusion: ConclusionResult;
}
export type AiKind = keyof AiRequestMap;
export const AI_KINDS: readonly AiKind[] = [
  "priority",
  "schedule",
  "interrupt",
  "estimate",
  "analyze",
  "popup",
  "research",
  "breakdown",
  "checkSteps",
  "review",
  "progress",
  "guide",
  "conclusion",
];

export interface AiCall<K extends AiKind = AiKind> {
  kind: K;
  context: AiContext;
  payload: AiRequestMap[K];
}

export type AiErrorCode =
  | "rate_limited"
  | "unavailable"
  | "bad_response"
  | "bad_request"
  | "no_sources"
  /** This person's daily allowance is used up. */
  | "daily_limit"
  /** The sign-in token was missing parts or expired: sign in again. */
  | "signed_out";

/** Why an answer came from the demo: no API key on the server, or a guest while guests get demo AI. */
export type DemoReason = "no_key" | "guest" | "demo";

export type AiResponse<K extends AiKind = AiKind> =
  | {
      ok: true;
      result: AiResultMap[K];
      /** True when a demo answer was used instead of Gemini. */
      mock: boolean;
      demoReason?: DemoReason;
    }
  | { ok: false; error: AiErrorCode; message: string };
