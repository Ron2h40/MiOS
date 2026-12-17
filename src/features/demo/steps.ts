import type { PhoneFilter, PhoneTab } from "@/features/phone/phoneUi";

/** What to point at: an element matching `css` (or its parent), or the smallest element showing `text` (or its closest `closest`). */
export type Spot = { css: string; parent?: boolean } | { text: string; closest?: string };

/** What the demo's screen shows for a step. */
export interface DemoView {
  path: string;
  /** Phone layout only. */
  tab?: PhoneTab;
  filter?: PhoneFilter;
  spot?: Spot;
}

export interface DemoStep extends DemoView {
  title: string;
  /** One or two lines: what to show and say. */
  say: string;
}

export type DemoDevice = "phone" | "computer";

const WELCOME =
  "MiOS runs your day like an operating system: tasks have states, you set the order, and a referee guards your time. AI helps at first and steps back as you get better at planning.";

/** The walkthrough of the phone layout, in order. Change it here. */
const PHONE_STEPS: DemoStep[] = [
  { title: "Welcome to MiOS", say: WELCOME, path: "/m/general", tab: "home" },
  {
    title: "What's running now",
    say: "The task you're on, with its timer and steps. Tap Done when it's finished, or Pause: paused time isn't counted.",
    path: "/m/general",
    tab: "home",
    spot: { text: "Write the weekly report", closest: "section" },
  },
  {
    title: "A medicine reminder",
    say: "Daily medicines show a note when they're due: Log, Taken earlier, or Dismiss. MiOS keeps the habit, and never sends medicine names to the AI.",
    path: "/m/general",
    tab: "home",
    spot: { text: "Take Vitamin D", closest: "section" },
  },
  {
    title: "Running, Ready, Blocked",
    say: "Every task is in one state, like a process. Tap a count to see those tasks. The running cap (2 here) keeps you from juggling too much.",
    path: "/m/general",
    tab: "home",
    spot: { text: "Ready", closest: "div" },
  },
  {
    title: "Focus, Energy, Hydration",
    say: "Sleep, food, drinks and medicine move these through the day; running tasks drain them. Tap a ring to log something.",
    path: "/m/general",
    tab: "home",
    spot: { css: '[aria-label$="Log something"]', parent: true },
  },
  {
    title: "Modes",
    say: "Work, Daily life and Chores each show only their tasks. General shows everything in one place.",
    path: "/m/general",
    tab: "home",
    spot: { css: '[aria-label^="Mode:"]' },
  },
  {
    title: "One thing at a time",
    say: "Anything that needs you waits here, most important first: a task waiting too long, two tasks blocking each other, a stats card. Swipe for the next.",
    path: "/m/general",
    tab: "home",
    spot: { css: '[aria-label*="you. Showing"]' },
  },
  {
    title: "Schedule and free time",
    say: "Today's calendar items and planned tasks, with the free time between them. Tap a free gap to add a task right there.",
    path: "/m/general",
    tab: "schedule",
  },
  {
    title: "Add a task: guess first",
    say: "Every task starts with your own guess of how long it takes. MiOS compares it with the real time, so your guesses get better.",
    path: "/m/general",
    tab: "schedule",
    spot: { css: '[aria-label="Add a task"]' },
  },
  {
    title: "Your queue, your order",
    say: "Two Ready lists: tasks with a deadline and tasks without. Move one to the top in one tap. The order is yours to decide.",
    path: "/m/general",
    tab: "schedule",
    spot: { text: "Pay the phone bill", closest: "li" },
  },
  {
    title: "AI help that steps back",
    say: "At child stage, AI suggests an order or drafts your day, and you decide. At teen stage it asks you to think first; at adult stage it's gone. (The demo gives built-in demo answers.)",
    path: "/m/general",
    tab: "schedule",
    spot: { css: '[aria-label="AI help"]' },
  },
  {
    title: "Blocked, and deadlocks",
    say: "A task can wait on another task, a person or an event. These two wait on each other: MiOS shows the loop, and you break it.",
    path: "/m/general",
    tab: "schedule",
    filter: "blocked",
    spot: { text: "Update the project plan", closest: "li" },
  },
  {
    title: "Me",
    say: "The resources chart for today, and everything about you: Activity, History, Progress, Medicines, Settings.",
    path: "/m/general",
    tab: "me",
  },
  {
    title: "Activity",
    say: "Your days and weeks: time on tasks, your own thinking versus AI, sleep and medicine, and the full timeline.",
    path: "/activity",
  },
  {
    title: "Progress and stages",
    say: "Child, teen, adult. The gate shows what's left before AI steps back: here 3 of 4 are met. Streaks and stats cards live here too.",
    path: "/progress",
    spot: { text: "Road to Teen", closest: "section" },
  },
  {
    title: "History",
    say: "Finished tasks with your guess next to the real time. Forgot to click finish? Fix the time here.",
    path: "/history",
  },
  {
    title: "Help, any time",
    say: "Ask how anything in MiOS works. The helper knows MiOS and the page you're on, never your data.",
    path: "/m/general",
    tab: "home",
    spot: { css: '[aria-label="Open MiOS help"]' },
  },
];

/** The walkthrough of the computer layout, in order. Change it here. */
const COMPUTER_STEPS: DemoStep[] = [
  { title: "Welcome to MiOS", say: WELCOME, path: "/m/general" },
  {
    title: "What's running now",
    say: "The task you're on, with its timer. Done when it's finished, Pause to stop the clock. The running cap (2 here) keeps you from juggling too much.",
    path: "/m/general",
    spot: { text: "The referee holds the rest.", closest: "section" },
  },
  {
    title: "A medicine reminder",
    say: "Daily medicines show a note when they're due: Log, Taken earlier, or Dismiss. MiOS keeps the habit, and never sends medicine names to the AI.",
    path: "/m/general",
    spot: { css: '[aria-label="Medicines today"]' },
  },
  {
    title: "Focus, Energy, Hydration",
    say: "Sleep, food, drinks and medicine move these through the day; running tasks drain them. Log something in one click.",
    path: "/m/general",
    spot: { css: '[aria-label="Resources"]' },
  },
  {
    title: "Deadlocks",
    say: "These two tasks wait on each other, so neither can start. MiOS shows the loop; you choose which link to break.",
    path: "/m/general",
    spot: { text: "These tasks wait on each other", closest: "section" },
  },
  {
    title: "Waiting too long",
    say: "A task untouched for two weeks gets flagged, with buttons for what it needs: start it, move it to the top, or remind me in a few days.",
    path: "/m/general",
    spot: { text: "untouched for", closest: "section" },
  },
  {
    title: "Your queue, your order",
    say: "Two Ready lists: with a deadline and without. Move a task to the top in one click, or sort by priority and deadline. MiOS never reorders on its own.",
    path: "/m/general",
    spot: { css: '[aria-labelledby="ready-queue"]' },
  },
  {
    title: "AI help that steps back",
    say: "At child stage, AI suggests an order or drafts today's schedule, and you decide. At teen stage it asks you to think first; at adult stage it's gone. (The demo gives built-in demo answers.)",
    path: "/m/general",
    spot: { text: "Suggest an order" },
  },
  {
    title: "Blocked",
    say: "Tasks waiting on another task, a person or an event. When what they wait on is done, they wake up into Ready by themselves.",
    path: "/m/general",
    spot: { text: "Waiting on a task, a person or an event.", closest: "section" },
  },
  {
    title: "Add a task: guess first",
    say: "Every task starts with your own guess of how long it takes. MiOS compares it with the real time, so your guesses get better.",
    path: "/m/general",
    spot: { text: "You set the priority. MiOS keeps the rules.", closest: "section" },
  },
  {
    title: "Free time today",
    say: "The gaps between calendar items, planned tasks and protected time, so you can see where a new task fits.",
    path: "/m/general",
    spot: { text: "Free time today", closest: "section" },
  },
  {
    title: "Modes",
    say: "Work, Daily life and Chores each show only their tasks. General shows everything in one place.",
    path: "/m/general",
    spot: { css: '[aria-label="Modes"]' },
  },
  {
    title: "Focus view",
    say: "One task, its steps and its timer, and nothing else.",
    path: "/focus",
  },
  {
    title: "Calendar",
    say: "Your calendars and MiOS's tasks together. Bring in Google Calendar or a calendar file; each morning MiOS asks which items are tasks and which are busy time.",
    path: "/calendar",
    spot: { text: "Next 7 days", closest: "section" },
  },
  {
    title: "Resources",
    say: "Focus, Energy and Hydration through the day, with what moved them. Presets for coffee, meals, sleep and common medicines, each with its source.",
    path: "/resources",
  },
  {
    title: "Progress and stages",
    say: "Child, teen, adult. The gate shows what's left before AI steps back: here 3 of 4 are met. Streaks and stats cards live here too.",
    path: "/progress",
    spot: { text: "Road to Teen", closest: "section" },
  },
  {
    title: "Stats drops",
    say: "Wrapped-style cards with your real numbers: each week, each month and at milestones. Offered, never forced.",
    path: "/m/general",
    spot: { css: '[aria-label="Stats drop ready"]' },
  },
  {
    title: "History",
    say: "Finished tasks with your guess next to the real time. Forgot to click finish? Fix the time here. Deleted tasks can be brought back for 30 days.",
    path: "/history",
  },
  {
    title: "Activity",
    say: "Your days and weeks: time on tasks, your own thinking versus AI, sleep and medicine, and the full timeline.",
    path: "/activity",
  },
  {
    title: "Settings",
    say: "The running cap, protected time like sleep, calendars, and your data: export, import, or erase it.",
    path: "/settings",
    spot: { text: "Limits that keep your day sane.", closest: "section" },
  },
  {
    title: "Help, any time",
    say: "Ask how anything in MiOS works. The helper knows MiOS and the page you're on, never your data.",
    path: "/m/general",
    spot: { css: '[aria-label="Open MiOS help"]' },
  },
];

export const DEMO_STEPS: Record<DemoDevice, DemoStep[]> = { phone: PHONE_STEPS, computer: COMPUTER_STEPS };

/** The demo plans, in the order the plan menu shows them. */
export type DemoPlan = "tour" | "sync";

export const DEMO_PLANS: { id: DemoPlan; name: string; blurb: string }[] = [
  { id: "tour", name: "Full tour", blurb: "Every part of MiOS, step by step." },
  { id: "sync", name: "Live sync", blurb: "A computer and a phone on one account, updating each other." },
];

/** A Live sync step: what each screen shows. */
export interface SyncStep {
  title: string;
  say: string;
  computer: DemoView;
  phone: DemoView;
}

const HOME = { path: "/m/general" };
const PHONE_HOME = { path: "/m/general", tab: "home" } as const;
const PHONE_COUNTS: Spot = { text: "Ready", closest: "div" };
const QUEUE: Spot = { css: '[aria-labelledby="ready-queue"]' };

/** The Live sync walkthrough: the computer and the phone side by side, on one made-up account. Change it here. */
export const SYNC_STEPS: SyncStep[] = [
  {
    title: "One account, two screens",
    say: "MiOS on a computer and MiOS on a phone, both signed in to the same made-up account. Whatever you do on one shows on the other straight away. Everything here is clickable.",
    computer: HOME,
    phone: PHONE_HOME,
  },
  {
    title: "Finish on the phone",
    say: "Tap Done on the phone, then answer or skip its look-back. The computer takes the task out of Running at the same moment.",
    computer: { ...HOME, spot: { text: "The referee holds the rest.", closest: "section" } },
    phone: { ...PHONE_HOME, spot: { text: "Write the weekly report", closest: "section" } },
  },
  {
    title: "Start on the computer",
    say: "Press Start on a task in the computer's Ready queue and give your guess. The phone shows it running, with the same timer.",
    computer: { ...HOME, spot: QUEUE },
    phone: { ...PHONE_HOME, spot: PHONE_COUNTS },
  },
  {
    title: "Add a task on the phone",
    say: "Tap + on the phone and add a task. It joins the computer's queue as soon as you save it.",
    computer: { ...HOME, spot: QUEUE },
    phone: { path: "/m/general", tab: "schedule", spot: { css: '[aria-label="Add a task"]' } },
  },
  {
    title: "Pause on the computer",
    say: "Press Pause on the computer. The phone's timer stops at the same moment. Resume it from either one.",
    computer: { ...HOME, spot: { text: "The referee holds the rest.", closest: "section" } },
    phone: { ...PHONE_HOME, spot: { css: '[aria-label="Time spent"]', parent: true } },
  },
  {
    title: "A medicine, logged once",
    say: "Tap Log on the phone's Vitamin D note. The computer's note clears too, so the dose isn't logged twice.",
    computer: { ...HOME, spot: { css: '[aria-label="Medicines today"]' } },
    phone: { ...PHONE_HOME, spot: { text: "Take Vitamin D", closest: "section" } },
  },
  {
    title: "Rules apply everywhere",
    say: "Change “Tasks running at once” in the computer's Settings. The phone's Running count shows the new limit.",
    computer: { path: "/settings", spot: { text: "Limits that keep your day sane.", closest: "section" } },
    phone: { ...PHONE_HOME, spot: PHONE_COUNTS },
  },
  {
    title: "In the real MiOS",
    say: "Here both screens share this browser tab, so no account is needed. In the real MiOS, each device signs in to your account (Google or email) and changes travel through it, usually within a second or two.",
    computer: HOME,
    phone: PHONE_HOME,
  },
];
