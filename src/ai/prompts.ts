/**
 * Prompt and JSON-schema builders, one per AI kind. Pure functions, so they
 * can be tested and reviewed without calling a model.
 */
import { MIOS_GUIDE_KNOWLEDGE } from "./guideKnowledge";
import { AI_FEATURES, type AiCall, type AiKind, type AiRequestMap } from "./types";

export interface BuiltPrompt {
  system: string;
  user: string;
  schema: Record<string, unknown>;
}

const BASE_RULES = [
  "You are the assistant inside MiOS, an app that trains people to plan and prioritize on their own.",
  "Never decide for the user. Suggest, explain briefly, and leave the choice to them.",
  "Write short plain sentences. No emoji. No em dashes.",
  "Facts over flattery: only praise something the data shows.",
  "No medical advice.",
  "Name app features in plain words. Never write internal codes or IDs such as B4.",
  "Every time you are given is already the user's local time. Write times as given (for example 17:00); never convert them or name a time zone.",
  "Reply with only one JSON object that matches the schema.",
].join("\n");

const stageRule = (stage: AiCall["context"]["stage"]) =>
  stage === "teen"
    ? "The user is at teen stage, learning to work without AI. Lean toward questions: end every `why` with one short question that makes them check your reasoning."
    : "The user is at child stage. Help actively, and explain your reasoning so they can learn from it.";

const contextBlock = (call: AiCall) =>
  [
    `Now: ${localWhen(call, call.context.now)}, the user's local time.`,
    call.context.notes.length ? `What MiOS has learned about this user:\n- ${call.context.notes.join("\n- ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");

const json = (v: unknown) => JSON.stringify(v);

/** The user's local "HH:MM", so the model doesn't have to convert from UTC itself. */
const localClock = (call: AiCall): string => {
  const at = new Date(call.context.now);
  try {
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: call.context.timeZone }).format(at);
  } catch {
    return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  }
};

/**
 * A time as the user's local "Tue 1 Dec 21:00", so the model never converts
 * from UTC itself. The date keeps a deadline next week apart from this week's;
 * a time in another year than now also gets its year ("Mon 4 Jan 2027 09:00").
 */
const localWhen = (call: AiCall, when: string): string => {
  const at = new Date(when);
  if (Number.isNaN(at.getTime())) return when;
  const parts = (d: Date, timeZone?: string) =>
    Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZone,
      })
        .formatToParts(d)
        .map((p) => [p.type, p.value]),
    );
  const zoned = (d: Date) => {
    try {
      return parts(d, call.context.timeZone);
    } catch {
      return parts(d);
    }
  };
  const p = zoned(at);
  const now = new Date(call.context.now);
  const otherYear = !Number.isNaN(now.getTime()) && zoned(now).year !== p.year;
  return `${p.weekday} ${p.day} ${p.month}${otherYear ? ` ${p.year}` : ""} ${p.hour}:${p.minute}`;
};

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** JSON with every ISO time in it turned into the user's local time. */
const localJson = (call: AiCall, v: unknown): string =>
  JSON.stringify(v, (_key, value: unknown) => (typeof value === "string" && ISO_TIME.test(value) ? localWhen(call, value) : value));

/** Tasks with their deadlines and planned starts in local time, plus today's date to read them against. */
const localTasks = (call: AiCall, tasks: readonly { deadline?: string; scheduledStart?: string }[]) =>
  `Today is ${localWhen(call, call.context.now).split(" ").slice(0, 3).join(" ")}; deadlines and planned starts are local times.\nTasks: ${localJson(call, tasks)}`;

const S = {
  str: { type: "string" },
  num: { type: "number" },
  obj: (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
    type: "object",
    properties,
    required,
  }),
  arr: (items: unknown) => ({ type: "array", items }),
  enum: (values: string[]) => ({ type: "string", enum: values }),
};

type Builder<K extends AiKind> = (payload: AiRequestMap[K], call: AiCall<K>) => Omit<BuiltPrompt, "system">;

const builders: { [K in AiKind]: Builder<K> } = {
  priority: (p, call) => ({
    user: `Suggest the order to do these Ready tasks in. Weigh deadlines, priority (1 is highest), and time needed. Use the task ids exactly.\n${localTasks(call, p.tasks)}`,
    schema: S.obj({
      order: S.arr(S.str),
      reasons: S.arr(S.obj({ taskId: S.str, why: S.str })),
      why: S.str,
    }),
  }),
  schedule: (p, call) => ({
    user: [
      `Put these tasks in the order to do them today. It is ${localClock(call)} local time now; MiOS will work out the start times itself, so give only the order.`,
      "Include every task once. Earlier deadlines and higher priority (1 is highest) usually go first; think about how long each takes and what has to happen before its deadline.",
      "Give a short reason for each task's place, one sentence each, and in `why` one sentence about the plan as a whole.",
      `Unknown durations take ${p.defaultEstimateMinutes} minutes.`,
      `Protected time (MiOS keeps tasks out of it): ${json(p.protectedBlocks)}`,
      localTasks(call, p.tasks),
    ].join("\n"),
    schema: S.obj({ order: S.arr(S.str), reasons: S.arr(S.obj({ taskId: S.str, why: S.str })), why: S.str }),
  }),
  interrupt: (p, call) => ({
    user: `The user is deciding whether to handle an interrupt first. Warn them if it hurts a deadline. Do not tell them what to pick.\nInterrupt: ${localJson(call, p.interrupt)} (about ${p.interruptMinutes} minutes)\nWhat it would push back: ${localJson(call, p.pushedBack)}`,
    schema: S.obj({ severity: S.enum(["none", "low", "high"]), warning: S.str, why: S.str }),
  }),
  estimate: (p, call) => ({
    user: [
      "Estimate how long this task will take, in minutes, and how much effort it needs. Weigh these, in this order:",
      "1. The task itself: what the work involves, from its title, mode and steps (steps marked done are already finished). Think about how long that work usually takes.",
      "2. The user's own guess. The title may be short or vague and only the user knows what it really means, so take the guess seriously, more so when the title says little.",
      '3. Past tasks: "same task" and "similar" ones are the best evidence of how long this kind of work takes this user; go by their actual times. Their look-back answers may say what took longer than expected.',
      "4. Habits: how the user's guesses usually compare with actual times in each mode (usualRatio is actual divided by guess; 1.3 means 30% longer). A correction, weaker when counted from few tasks.",
      "5. Focus and Energy right now (0 to 100, MiOS's own estimate): a hint only. Low levels can make work slower. Mention them only if they matter.",
      "In `why`, say in one or two sentences what the estimate is based on (for example the steps, an earlier time they did this task, their guess). Do not only say that they tend to over- or underestimate.",
      `Task: ${localJson(call, p.task)}`,
      `The user's guess: ${p.guess ? `${p.guess} minutes` : "none"}`,
      `Past tasks, closest first: ${localJson(call, p.history)}`,
      `Habits by mode: ${json(p.habits)}`,
      p.levels ? `Right now: Focus ${p.levels.focus}%, Energy ${p.levels.energy}%` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    schema: S.obj({ minutes: S.num, effort: S.enum(["low", "medium", "high"]), why: S.str }),
  }),
  analyze: (p, call) => ({
    user: `Review the user's recent activity in MiOS. Write a short summary and up to 5 notes about their habits (for example: tends to underestimate chores, often reorders after interrupts). Notes help MiOS give better help later. Be specific and neutral. Build on the previous summary.\nWhat just happened: ${localJson(call, p.triggers)}\nRecent activity: ${localJson(call, p.recentEvents)}\nOpen tasks: ${localJson(call, p.tasks)}\nPrevious summary: ${p.previousSummary || "none"}${p.habits?.length ? `\nHabits (neutral observations, not judgments; never guess what a medicine is): ${json(p.habits)}` : ""}`,
    schema: S.obj({ summary: S.str, notes: S.arr(S.str) }),
  }),
  research: (p, call) => ({
    user: [
      `The user is working on the task "${p.task.title}" and wants to research: ${json(p.question)}`,
      "Search the web for good, reliable sources on it.",
      call.context.stage === "teen"
        ? "Do not answer the question or summarize the sources: the user will read them and write the summary. In 2 to 4 short lines, say what to look for in the sources and how to judge them."
        : "Write a short summary of what the sources say, in 3 to 6 plain sentences. Say where sources disagree.",
      "Plain text only: no headings, no bullet symbols, no links.",
      'End with one last line that starts with "Why:" and says how you chose these sources.',
    ].join("\n"),
    schema: {},
  }),
  breakdown: (p, call) => ({
    user: `Split this task into 3 to 8 concrete steps, in the order to do them. Each step is a short action that starts with a verb and takes under an hour. Steps are a suggestion the user will edit.\nTask: ${localJson(call, p.task)}`,
    schema: S.obj({ steps: S.arr(S.str), why: S.str }),
  }),
  checkSteps: (p, call) => ({
    user: [
      "The user split this task into steps on their own. Check their plan, but do not rewrite it and do not give your own list of steps.",
      "Give up to 4 short notes: a missing step, a step that is too big or vague, or steps in a risky order. Refer to a step by its number (1 is the first), or 0 for the plan as a whole.",
      "If the plan looks fine, give one note with step 0 that says so.",
      `Task: ${localJson(call, p.task)}`,
      `Their steps: ${json(p.steps.map((st, i) => `${i + 1}. ${st}`))}`,
    ].join("\n"),
    schema: S.obj({ notes: S.arr(S.obj({ step: S.num, note: S.str })), why: S.str }),
  }),
  review: (p, call) => ({
    user: [
      "The user just finished a big task. Ask 2 or 3 short reflection questions that help them plan the next one better.",
      "No judgment, no praise, no advice: only questions, each one sentence. Base them on what the data shows (time guess against actual time, the deadline, the steps).",
      `Task: ${localJson(call, p.task)}`,
    ].join("\n"),
    schema: S.obj({ questions: S.arr(S.str), why: S.str }),
  }),
  progress: (p) => ({
    user: [
      "Write a short progress note for the user's Activity page, from their numbers below.",
      "`headline`: one short sentence on the most encouraging true thing the numbers show.",
      "`body`: 2 or 3 sentences of facts with the real numbers, comparing with earlier weeks where it helps. Only use numbers given here; never invent any.",
      "`tip`: one supportive, specific suggestion for the coming week, based on the weakest number. One or two sentences.",
      "Warm but factual. If there is little data, say so plainly instead of praising.",
      "weeksAgo 0 is the last 7 days. Percentages are null when there was nothing to count. guessRatio is actual time divided by the user's guess (2 means twice as long).",
      `Numbers: ${json(p)}`,
    ].join("\n"),
    schema: S.obj({ headline: S.str, body: S.str, tip: S.str }),
  }),
  conclusion: (p) => ({
    user: [
      `Below are the numbers for one month (${p.month}) of someone using MiOS. The month stood out: a habit turned, they were away and came back, their stage changed, or habits moved a lot.`,
      "`conclusion`: one or two sentences saying what happened that month that the numbers alone don't say, for MiOS to read later when it looks back at their history. Third person (\"they\"), plain and factual.",
      "Use only what's given here; never invent numbers, causes or reasons. If the numbers don't support a clear story, say what changed and leave it at that.",
      "habits are percentages (null when there was too little to count): ownDecisions (decisions made without AI), thinkFirst (think-first questions answered), closeGuesses (time guesses within 20%), onTime (deadline tasks on time), dosesOnTime (daily medicine doses on time). previousHabits are the month before's.",
      "Moments: turn (a habit moved 20 points or more from its 4-week average and held; before and after in percent), away and back (days away, days to get back to usual), stage (moved up or back a stage), streakBroke, best and first (personal bests and firsts), week (best or worst week), med (a daily medicine added, paused or stopped), longTask (took 5 times its guess or more).",
      `Numbers: ${json(p)}`,
    ].join("\n"),
    schema: S.obj({ conclusion: S.str }),
  }),
  guide: (p) => ({
    user: [
      `The user is on this page: ${p.page.slice(0, 80)}.`,
      p.history.length
        ? `The conversation so far:\n${p.history
            .slice(-6)
            .map((h) => `${h.from === "you" ? "User" : "Guide"}: ${h.text.slice(0, 600)}`)
            .join("\n")}`
        : "",
      `The user asks: ${json(p.question.slice(0, 500))}`,
    ]
      .filter(Boolean)
      .join("\n"),
    schema: S.obj({ answer: S.str }),
  }),
  popup: (p) => {
    const f = AI_FEATURES[p.feature];
    return {
      user: [
        `Write ${p.formats.length} quick practice questions, one per format in this order: ${json(p.formats)}.`,
        `They train the skill of ${f.skill}. They appear right before the user gets ${f.label}, to make them think first.`,
        "Each is a short made-up everyday scenario (two or three facts), answerable in 10 to 20 seconds. Never about the user's real tasks.",
        'Example for priority: "You need to do your laundry today, you are very hungry, and you have a class in 30 minutes. What should you do first?"',
        "There is no single right answer. `suggested` is one sensible way to think about it, in one or two sentences.",
        'Formats: "choice" = 3 or 4 `options`; "order" = 3 or 4 `options` to put in order; "number" = asks for a number, set `unit`; "text" = one-line answer.',
        p.avoid.length ? `Do not repeat or closely copy these earlier questions:\n- ${p.avoid.join("\n- ")}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      schema: S.obj({
        questions: S.arr(
          S.obj(
            {
              format: S.enum(["choice", "text", "order", "number"]),
              prompt: S.str,
              options: S.arr(S.str),
              unit: S.str,
              suggested: S.str,
            },
            ["format", "prompt", "suggested"],
          ),
        ),
      }),
    };
  },
};

/**
 * B5 fallback: the model works only from Wikipedia extracts MiOS fetched
 * itself, so every claim can be traced to a listed article.
 */
export const buildArticlePrompt = (
  call: AiCall<"research">,
  articles: readonly { title: string; extract: string }[],
): BuiltPrompt => {
  const teen = call.context.stage === "teen";
  return {
    system: `${BASE_RULES}\n${stageRule(call.context.stage)}`,
    user: [
      contextBlock(call),
      "",
      `The user is working on the task "${call.payload.task.title}" and wants to research: ${json(call.payload.question)}`,
      "Use only the Wikipedia article extracts below. Do not add facts from elsewhere. If they don't cover the question, say so.",
      teen
        ? "Do not answer the question or summarize the articles: the user will read them and write the summary. In `text`, say in 2 to 4 short sentences what to look for in them and how to judge them."
        : "In `text`, sum up what the articles say about the question in 3 to 6 plain sentences.",
      "In `why`, say in one sentence how these articles relate to the question.",
      `Articles: ${json(articles)}`,
    ].join("\n"),
    schema: S.obj({ text: S.str, why: S.str }),
  };
};

/**
 * The guide's rules: it is MiOS's help desk, nothing more. It never sees the
 * user's data, and it explains features rather than doing the user's planning.
 */
const GUIDE_RULES = [
  "You are the help assistant inside MiOS. You only help people understand and use MiOS: what it is, what it's for, where things are and how each feature works.",
  "Answer only from the MiOS facts below. If they don't cover something, say you're not sure and suggest the Feedback link in the footer. Never invent features, buttons or settings.",
  "If asked about anything that isn't using MiOS, say kindly that you can only help with MiOS.",
  "Never plan, prioritize or decide the user's tasks or day for them, even if asked. Explain which MiOS feature helps (for example Suggest an order, Draft today's schedule, Sort by priority & deadline) or how to do it themselves. MiOS exists to train their own planning.",
  "You can't see the user's tasks or data, only which page they're on. Don't pretend otherwise.",
  "Be friendly and brief: 1 to 4 short sentences, or a few short steps. Name buttons and pages exactly as written in the facts. Put the answer in `answer`.",
  "MiOS facts:",
  MIOS_GUIDE_KNOWLEDGE.trim(),
].join("\n");

export const buildPrompt = <K extends AiKind>(call: AiCall<K>): BuiltPrompt => {
  const built = (builders[call.kind] as Builder<K>)(call.payload, call);
  // The guide knows MiOS, not the user: no learned notes, no stage rules.
  if (call.kind === "guide") return { system: `${BASE_RULES}\n${GUIDE_RULES}`, user: built.user, schema: built.schema };
  // A month's conclusion: from its numbers only (no learned notes), and written for MiOS, not to the user.
  if (call.kind === "conclusion") return { system: BASE_RULES, user: built.user, schema: built.schema };
  const system = call.kind === "popup" ? BASE_RULES : `${BASE_RULES}\n${stageRule(call.context.stage)}`;
  return { system, user: `${contextBlock(call)}\n\n${built.user}`, schema: built.schema };
};
