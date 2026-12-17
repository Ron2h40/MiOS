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
  /** The layout this step is about; without one, the current layout stays. */
  device?: "phone" | "computer";
}

/** The demo's order. Change it here. */
export const DEMO_STEPS: DemoStep[] = [
  {
    title: "Welcome to MiOS",
    say: "MiOS runs your day like an operating system: tasks have states, you set the order, and a referee guards your time. AI helps at first and steps back as you get better at planning.",
    device: "phone",
    path: "/m/general",
    tab: "home",
  },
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
  {
    title: "On a computer",
    say: "The same MiOS with everything on one screen: Running, the queue, Blocked, AI buttons and resources. Calendar setup and research live here.",
    device: "computer",
    path: "/m/general",
  },
  {
    title: "Focus view",
    say: "One task, its steps and its timer, and nothing else.",
    device: "computer",
    path: "/focus",
  },
];
