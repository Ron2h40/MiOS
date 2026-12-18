import {
  addLocalDays,
  dayKey,
  dueRewards,
  startOfLocalDay,
  type CalendarDecision,
  type CalendarEvent,
  type CalendarSource,
  type DailyMed,
  type MedLog,
  type MiosEvent,
  type Priority,
  type RepeatSeries,
  type ResourceEntry,
  type Task,
  type TaskModeId,
} from "@/core";
import type { DemoLang } from "./demo";
import { demoDataInChinese } from "./demoDataZh";
import { buildSampleTasks } from "./sampleData";
import type { Data } from "./store";

/**
 * The demo's made-up person: about three weeks into MiOS at child stage, with
 * a task running, a full queue (one pair blocking each other, one waiting too
 * long), calendar items today, a vitamin due, and three weeks of finished
 * tasks, decisions, sleep and logs behind them. Every time is set from `now`,
 * so it always looks like today. Nothing here is anyone's real data.
 */

/** An event before its stage is added (each kind keeps its own fields). */
type Unstaged<T> = T extends unknown ? Omit<T, "stage"> : never;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAYS_IN = 23;
/** Days with nothing done, so the streak and Activity look lived in. */
const DAYS_OFF = new Set([17, 9]);

const DONE_TITLES: Record<TaskModeId, string[]> = {
  work: ["Answer client emails", "Review Kim's draft", "Prepare meeting notes", "Fix the budget sheet", "Plan next sprint", "Write project update", "Call the supplier", "Read the onboarding doc"],
  "daily-life": ["Pick up a package", "Pay the electricity bill", "Call grandma", "Cook dinner", "Renew library books", "Book a haircut"],
  chores: ["Take out the recycling", "Vacuum the living room", "Water the plants", "Wash the dishes", "Change the bed sheets", "Clean the bathroom"],
};
const MODES: TaskModeId[] = ["work", "work", "daily-life", "chores"];

/** Same numbers every run, so the demo tells the same story. */
const random = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export const buildDemoData = (base: Data, now = Date.now(), lang: DemoLang = "en"): Data => {
  const data = buildEnglish(base, now);
  return lang === "zh" ? demoDataInChinese(data) : data;
};

const buildEnglish = (base: Data, now: number): Data => {
  const rnd = random(7);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
  const iso = (ms: number) => new Date(ms).toISOString();
  const id = () => crypto.randomUUID();
  const today = startOfLocalDay(now);
  const at = (daysAgo: number, hours: number) => addLocalDays(now, -daysAgo) + hours * HOUR;
  const stage = "child" as const;

  const events: MiosEvent[] = [];
  const tasks: Task[] = [];
  const resourceEntries: ResourceEntry[] = [];
  const medLogs: MedLog[] = [];
  const ev = (e: Unstaged<MiosEvent>) => events.push({ ...e, stage } as MiosEvent);
  let order = 0;

  const task = (t: Partial<Task> & Pick<Task, "title" | "mode">, created: number): Task => ({
    id: id(),
    state: "ready",
    priority: 2,
    order: order++,
    blockedBy: [],
    isInterrupt: false,
    actualMinutes: 0,
    createdAt: iso(created),
    updatedAt: iso(created),
    stateChangedAt: iso(created),
    ...t,
  });

  // The vitamin: one dose a day, due half an hour before the demo opens (so its note shows).
  const doseTime = now - today >= 45 * MIN ? hhmm(now - 30 * MIN) : "00:05";
  const vitamin: DailyMed = {
    id: id(),
    name: "Vitamin D",
    doses: [{ id: id(), trigger: { kind: "time", at: doseTime } }],
    days: { kind: "daily" },
    remind: true,
    createdAt: iso(at(DAYS_IN, 9)),
  };

  // ---- Three weeks behind them ----------------------------------------------
  for (let d = DAYS_IN; d >= 1; d--) {
    // Sleep (logged on waking) and the morning coffee, every day.
    const woke = at(d, 7 + rnd() * 1.2);
    resourceEntries.push({ id: id(), itemId: "sleep", at: iso(woke), hours: Math.round((6.2 + rnd() * 2) * 4) / 4 });
    resourceEntries.push({ id: id(), itemId: "coffee", at: iso(woke + 50 * MIN) });
    if (rnd() < 0.6) resourceEntries.push({ id: id(), itemId: "water", at: iso(at(d, 11)) });

    // The vitamin, most days.
    if (rnd() < 0.85) {
      const late = Math.round(rnd() * 50);
      const takenAt = at(d, 9) + late * MIN;
      medLogs.push({ id: id(), medId: vitamin.id, doseId: vitamin.doses[0].id, day: dayKey(at(d, 12)), at: iso(takenAt), status: "taken", savedAt: iso(takenAt) });
      ev({ type: "med_logged", at: iso(takenAt), scheduled: true, lateMinutes: late });
    }

    if (DAYS_OFF.has(d)) continue;

    // Two or three finished tasks, guessed first, with a few deadlines.
    const count = 2 + (rnd() < 0.5 ? 1 : 0);
    let clock = at(d, 9.5);
    for (let i = 0; i < count; i++) {
      const mode = pick(MODES);
      const estimate = pick([15, 20, 30, 30, 45, 60, 90]);
      const actual = Math.max(5, Math.round(estimate * (0.75 + rnd() * 0.85)));
      const created = at(d + (rnd() < 0.4 ? 1 : 0), 8);
      const start = clock;
      const end = start + actual * MIN;
      const late = rnd() < 0.15;
      const deadline = rnd() < 0.5 ? (late ? end - 30 * MIN : at(d, 18)) : undefined;
      const onTime = deadline === undefined ? null : end <= deadline;
      const ownChoice = rnd() < 0.8;
      const t = task(
        {
          title: pick(DONE_TITLES[mode]),
          mode,
          priority: pick([1, 2, 2, 3] as Priority[]),
          state: "done",
          estimateMinutes: estimate,
          actualMinutes: actual,
          deadline: deadline === undefined ? undefined : iso(deadline),
          completedAt: iso(end),
          updatedAt: iso(end),
          stateChangedAt: iso(end),
          aiPlanned: !ownChoice || undefined,
        },
        created,
      );
      tasks.push(t);
      ev({ type: "task_created", at: iso(created), taskId: t.id, mode, isInterrupt: false });
      ev({ type: "time_guess", at: iso(created + MIN), taskId: t.id, minutes: estimate });
      ev({ type: "task_state_changed", at: iso(start), taskId: t.id, from: "ready", to: "running" });
      ev({ type: "task_state_changed", at: iso(end), taskId: t.id, from: "running", to: "done" });
      ev({ type: "task_completed", at: iso(end), taskId: t.id, onTime, ownChoice });
      clock = end + (60 + rnd() * 120) * MIN;
    }

    // Their own decisions, and some AI help. Few AI suggestions are overridden, so the stage gate isn't passed yet.
    ev({ type: "decision_made", at: iso(at(d, 9)), usedAi: false, feature: pick(["order", "priority", "order"]) });
    if (rnd() < 0.5) ev({ type: "decision_made", at: iso(at(d, 14)), usedAi: false, feature: "order" });
    if (d % 2 === 0) {
      ev({ type: "ai_used", at: iso(at(d, 8.75)), feature: "B1" });
      ev({ type: "ai_suggestion", at: iso(at(d, 8.8)), feature: "B1", outcome: d === 14 ? "overridden" : "accepted" });
      ev({ type: "decision_made", at: iso(at(d, 8.8)), usedAi: true, feature: "order" });
    }
  }

  // ---- Today --------------------------------------------------------------
  const woke = Math.min(now - 2 * HOUR, today + 7.5 * HOUR);
  if (woke > today) {
    resourceEntries.push({ id: id(), itemId: "sleep", at: iso(woke), hours: 7.5 });
    resourceEntries.push({ id: id(), itemId: "coffee", at: iso(woke + 40 * MIN) });
    resourceEntries.push({ id: id(), itemId: "meal", at: iso(woke + 55 * MIN) });
  }
  ev({ type: "decision_made", at: iso(Math.max(today, now - 50 * MIN)), usedAi: false, feature: "order" });

  // Running now, started 18 minutes ago.
  const started = now - 18 * MIN;
  const running = task(
    {
      title: "Write the weekly report",
      mode: "work",
      state: "running",
      estimateMinutes: 45,
      runningSince: iso(started),
      stateChangedAt: iso(started),
      steps: [
        { id: id(), title: "List what got done", done: true },
        { id: id(), title: "Note what's blocked", done: false },
        { id: id(), title: "Send it to the team", done: false },
      ],
    },
    now - 2 * HOUR,
  );
  ev({ type: "task_created", at: running.createdAt, taskId: running.id, mode: "work", isInterrupt: false });
  ev({ type: "time_guess", at: running.createdAt, taskId: running.id, minutes: 45 });
  ev({ type: "task_state_changed", at: iso(started), taskId: running.id, from: "ready", to: "running" });

  // The queue: the example tasks (with the pair blocking each other), plus a few more.
  // They're made for the real clock; set them from `now`, added yesterday evening.
  const shift = now - Date.now();
  const added = iso(at(1, 20));
  const examples = buildSampleTasks(order).map((t) => ({
    ...t,
    createdAt: added,
    updatedAt: added,
    stateChangedAt: added,
    deadline: t.deadline && iso(Date.parse(t.deadline) + shift),
  }));
  order += examples.length;
  const waitingSince = at(16, 19);
  const queue = [
    task({ title: "Pay the phone bill", mode: "daily-life", priority: 1, deadline: iso(now + 6 * HOUR), estimateMinutes: 5 }, now - 3 * HOUR),
    task({ title: "Clean the kitchen", mode: "chores", priority: 3, estimateMinutes: 30 }, at(2, 20)),
    task({ title: "Reply to Alex about the trip", mode: "daily-life", priority: 3, estimateMinutes: 10 }, waitingSince),
    task(
      {
        title: "Submit the expense report",
        mode: "work",
        state: "blocked",
        estimateMinutes: 20,
        blockedBy: [{ id: id(), kind: "person", label: "Receipts from Jordan", resolved: false }],
      },
      at(3, 10),
    ),
  ];
  for (const t of [...examples, ...queue]) {
    ev({ type: "task_created", at: t.createdAt, taskId: t.id, mode: t.mode, isInterrupt: false });
    if (t.estimateMinutes) ev({ type: "time_guess", at: t.createdAt, taskId: t.id, minutes: t.estimateMinutes });
  }

  // A walk every day at 5 PM (today's copy is made when MiOS opens).
  const walk: RepeatSeries = {
    id: id(),
    template: { title: "Take a short walk", mode: "daily-life", priority: 3 },
    pattern: { kind: "daily" },
    anchorDay: dayKey(at(6, 12)),
    startMinutes: 17 * 60,
    createdAt: iso(at(6, 12)),
  };

  // A made-up calendar with three items today, already answered as busy time.
  const source: CalendarSource = { id: "demo-calendar", kind: "ics", name: "Demo calendar", fileName: "demo.ics", importedAt: iso(at(DAYS_IN, 9)), color: "#34a853" };
  const item = (key: string, title: string, fromHour: number, toHour: number, location?: string): CalendarEvent => ({
    key: `demo-${key}-${dayKey(today)}`,
    uid: `demo-${key}`,
    recurring: false,
    title,
    start: iso(today + fromHour * HOUR),
    end: iso(today + toHour * HOUR),
    allDay: false,
    location,
    sourceId: source.id,
  });
  const calendarEvents = [item("standup", "Team stand-up", 10, 10.25), item("lunch", "Lunch with Mia", 12.5, 13.5, "Corner café"), item("study", "Study group", 16, 17)];
  const calendarDecisions: Record<string, CalendarDecision> = Object.fromEntries(
    calendarEvents.map((e) => [`once:${e.key}`, { choice: "busy", at: iso(today) } satisfies CalendarDecision]),
  );

  events.sort((a, b) => a.at.localeCompare(b.at));

  // Only last week's stats drop is waiting, so the demo shows one card instead of a pile.
  const celebrated: Record<string, string> = {};
  for (const r of dueRewards(events, now, {})) if (r.kind !== "weekly") celebrated[r.key] = iso(now);

  return {
    ...base,
    tasks: [...tasks, running, ...examples, ...queue],
    events,
    settings: {
      ...base.settings,
      stage,
      runningCap: 2,
      onboardedAt: iso(at(DAYS_IN, 9)),
      protectedBlocks: [{ id: "demo-sleep", label: "Sleep", days: [], start: "23:00", end: "07:00" }],
    },
    startedAt: iso(at(DAYS_IN, 9)),
    resourceEntries: resourceEntries.filter((e) => Date.parse(e.at) <= now),
    celebrated,
    calendarSources: [source],
    calendarEvents,
    calendarDecisions,
    repeats: [walk],
    meds: [vitamin],
    medLogs,
  };
};
