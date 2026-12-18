import type { PhoneFilter, PhoneTab } from "@/features/phone/phoneUi";
import type { DemoLang } from "@/state/demo";

/** Text in each of the demo's languages. */
export type Words = Record<DemoLang, string>;

const w = (en: string, zh: string): Words => ({ en, zh });

/** Text in one language (text that's the same in both is a plain string). */
export const inLang = (text: string | Words, lang: DemoLang): string => (typeof text === "string" ? text : text[lang]);

/**
 * What to point at: an element matching `css` (or its parent), or the smallest
 * element showing `text` (or its closest `closest`). MiOS's own labels are in
 * English in both languages; the made-up data's text is in each language.
 */
export type Spot = { css: string; parent?: boolean } | { text: string | Words; closest?: string };

/** What the demo's screen shows for a step. */
export interface DemoView {
  path: string;
  /** Phone layout only. */
  tab?: PhoneTab;
  filter?: PhoneFilter;
  spot?: Spot;
}

export interface DemoStep extends DemoView {
  title: Words;
  /** One or two lines: what to show and say. */
  say: Words;
}

export type DemoDevice = "phone" | "computer";

// The made-up data's text the steps point at.
const REPORT = w("Write the weekly report", "写周报");
const VITAMIN = w("Take Vitamin D", "Take 维生素 D");

const WELCOME = w(
  "MiOS runs your day like an operating system: tasks have states, you set the order, and a referee guards your time. AI helps at first and steps back as you get better at planning.",
  "MiOS 像操作系统一样管理你的一天：任务有状态，顺序由你决定，还有一个“裁判”守护你的时间。AI 一开始会帮你，等你越来越会规划，它就慢慢退后。",
);
const MED_SAY = w(
  "Daily medicines show a note when they're due: Log, Taken earlier, or Dismiss. MiOS keeps the habit, and never sends medicine names to the AI.",
  "每天要吃的药，到点会出现提醒：“Log”（记录）、“Taken earlier”（之前吃过）或“Dismiss”（忽略）。MiOS 帮你保持习惯，而且从不把药名发给 AI。",
);
const MODES_SAY = w(
  "Work, Daily life and Chores each show only their tasks. General shows everything in one place.",
  "Work（工作）、Daily life（日常）和 Chores（家务）各自只显示自己的任务。General（全部）把所有任务放在一起。",
);
const GUESS = w("Add a task: guess first", "添加任务：先猜时间");
const GUESS_SAY = w(
  "Every task starts with your own guess of how long it takes. MiOS compares it with the real time, so your guesses get better.",
  "每个任务都从你自己猜要花多久开始。MiOS 会把它和实际用时对比，让你越猜越准。",
);
const PROGRESS = w("Progress and stages", "进度和阶段");
const PROGRESS_SAY = w(
  "Child, teen, adult. The gate shows what's left before AI steps back: here 3 of 4 are met. Streaks and stats cards live here too.",
  "Child、teen、adult（儿童、少年、成人）三个阶段。门槛显示 AI 退后之前还差什么：这里 4 项已经满足 3 项。连续天数和统计卡片也在这里。",
);
const ACTIVITY = w("Activity", "活动");
const ACTIVITY_SAY = w(
  "Your days and weeks: time on tasks, your own thinking versus AI, sleep and medicine, and the full timeline.",
  "你的每一天和每一周：花在任务上的时间、自己思考和用 AI 的对比、睡眠和用药，以及完整的时间线。",
);
const HISTORY = w("History", "历史");
const HELP = w("Help, any time", "随时求助");
const HELP_SAY = w(
  "Ask how anything in MiOS works. The helper knows MiOS and the page you're on, never your data.",
  "随时问 MiOS 的任何功能怎么用。助手了解 MiOS 和你所在的页面，但从不看你的数据。",
);
const RUNNING = w("What's running now", "正在进行的任务");
const MED = w("A medicine reminder", "吃药提醒");
const RINGS = w("Focus, Energy, Hydration", "专注、精力、水分");
const QUEUE_TITLE = w("Your queue, your order", "你的队列，你的顺序");
const AI = w("AI help that steps back", "会退后的 AI 帮助");

/** The walkthrough of the phone layout, in order. Change it here. */
const PHONE_STEPS: DemoStep[] = [
  { title: w("Welcome to MiOS", "欢迎使用 MiOS"), say: WELCOME, path: "/m/general", tab: "home" },
  {
    title: RUNNING,
    say: w(
      "The task you're on, with its timer and steps. Tap Done when it's finished, or Pause: paused time isn't counted.",
      "你正在做的任务，带计时和步骤。做完点“Done”（完成），或者点“Pause”（暂停）：暂停的时间不计入。",
    ),
    path: "/m/general",
    tab: "home",
    spot: { text: REPORT, closest: "section" },
  },
  { title: MED, say: MED_SAY, path: "/m/general", tab: "home", spot: { text: VITAMIN, closest: "section" } },
  {
    title: w("Running, Ready, Blocked", "进行中、就绪、受阻"),
    say: w(
      "Every task is in one state, like a process. Tap a count to see those tasks. The running cap (2 here) keeps you from juggling too much.",
      "每个任务都处在一个状态里，就像进程一样：Running（进行中）、Ready（就绪）、Blocked（受阻）。点一个数字就能看到那些任务。同时进行的上限（这里是 2 个）让你不会一下子顾太多事。",
    ),
    path: "/m/general",
    tab: "home",
    spot: { text: "Ready", closest: "div" },
  },
  {
    title: RINGS,
    say: w(
      "Sleep, food, drinks and medicine move these through the day; running tasks drain them. Tap a ring to log something.",
      "Focus（专注）、Energy（精力）、Hydration（水分）会随着睡眠、饮食、饮品和用药在一天中变化，进行中的任务会消耗它们。点一个圆环就能记录。",
    ),
    path: "/m/general",
    tab: "home",
    spot: { css: '[aria-label$="Log something"]', parent: true },
  },
  { title: w("Modes", "模式"), say: MODES_SAY, path: "/m/general", tab: "home", spot: { css: '[aria-label^="Mode:"]' } },
  {
    title: w("One thing at a time", "一次只看一件事"),
    say: w(
      "Anything that needs you waits here, most important first: a task waiting too long, two tasks blocking each other, a stats card. Swipe for the next.",
      "需要你处理的事都在这里排队，最重要的在前：等太久的任务、互相卡住的两个任务、一张统计卡片。滑动看下一个。",
    ),
    path: "/m/general",
    tab: "home",
    spot: { css: '[aria-label*="you. Showing"]' },
  },
  {
    title: w("Schedule and free time", "日程和空闲时间"),
    say: w(
      "Today's calendar items and planned tasks, with the free time between them. Tap a free gap to add a task right there.",
      "今天的日历安排和计划好的任务，以及它们之间的空闲时间。点一段空闲时间，就能直接在那里加任务。",
    ),
    path: "/m/general",
    tab: "schedule",
  },
  { title: GUESS, say: GUESS_SAY, path: "/m/general", tab: "schedule", spot: { css: '[aria-label="Add a task"]' } },
  {
    title: QUEUE_TITLE,
    say: w(
      "Two Ready lists: tasks with a deadline and tasks without. Move one to the top in one tap. The order is yours to decide.",
      "两个 Ready（就绪）列表：有截止时间的和没有的。点一下就能把任务移到最前面。顺序由你决定。",
    ),
    path: "/m/general",
    tab: "schedule",
    spot: { text: w("Pay the phone bill", "交话费"), closest: "li" },
  },
  {
    title: AI,
    say: w(
      "At child stage, AI suggests an order or drafts your day, and you decide. At teen stage it asks you to think first; at adult stage it's gone. (The demo gives built-in demo answers.)",
      "在 child（儿童）阶段，AI 会建议顺序或帮你起草一天的安排，由你决定。到了 teen（少年）阶段，它会先让你自己想；到了 adult（成人）阶段，它就不再出现。（演示里是内置的演示回答，内容为英文。）",
    ),
    path: "/m/general",
    tab: "schedule",
    spot: { css: '[aria-label="AI help"]' },
  },
  {
    title: w("Blocked, and deadlocks", "受阻和死锁"),
    say: w(
      "A task can wait on another task, a person or an event. These two wait on each other: MiOS shows the loop, and you break it.",
      "一个任务可以在等另一个任务、一个人或一件事。这两个任务互相等待：MiOS 把这个循环显示出来，由你来打破它。",
    ),
    path: "/m/general",
    tab: "schedule",
    filter: "blocked",
    spot: { text: w("Update the project plan", "更新项目计划"), closest: "li" },
  },
  {
    title: w("Me", "我（Me）"),
    say: w(
      "The resources chart for today, and everything about you: Activity, History, Progress, Medicines, Settings.",
      "今天的资源图表，以及关于你的一切：Activity（活动）、History（历史）、Progress（进度）、Medicines（药物）、Settings（设置）。",
    ),
    path: "/m/general",
    tab: "me",
  },
  { title: ACTIVITY, say: ACTIVITY_SAY, path: "/activity" },
  { title: PROGRESS, say: PROGRESS_SAY, path: "/progress", spot: { text: "Road to Teen", closest: "section" } },
  {
    title: HISTORY,
    say: w(
      "Finished tasks with your guess next to the real time. Forgot to click finish? Fix the time here.",
      "完成的任务，你猜的时间和实际用时并排显示。忘了点完成？可以在这里改时间。",
    ),
    path: "/history",
  },
  { title: HELP, say: HELP_SAY, path: "/m/general", tab: "home", spot: { css: '[aria-label="Open MiOS help"]' } },
];

/** The walkthrough of the computer layout, in order. Change it here. */
const COMPUTER_STEPS: DemoStep[] = [
  { title: w("Welcome to MiOS", "欢迎使用 MiOS"), say: WELCOME, path: "/m/general" },
  {
    title: RUNNING,
    say: w(
      "The task you're on, with its timer. Done when it's finished, Pause to stop the clock. The running cap (2 here) keeps you from juggling too much.",
      "你正在做的任务，带计时。做完点“Done”（完成），点“Pause”（暂停）停止计时。同时进行的上限（这里是 2 个）让你不会一下子顾太多事。",
    ),
    path: "/m/general",
    spot: { text: "The referee holds the rest.", closest: "section" },
  },
  { title: MED, say: MED_SAY, path: "/m/general", spot: { css: '[aria-label="Medicines today"]' } },
  {
    title: RINGS,
    say: w(
      "Sleep, food, drinks and medicine move these through the day; running tasks drain them. Log something in one click.",
      "Focus（专注）、Energy（精力）、Hydration（水分）会随着睡眠、饮食、饮品和用药在一天中变化，进行中的任务会消耗它们。点一下就能记录。",
    ),
    path: "/m/general",
    spot: { css: '[aria-label="Resources"]' },
  },
  {
    title: w("Deadlocks", "死锁"),
    say: w(
      "These two tasks wait on each other, so neither can start. MiOS shows the loop; you choose which link to break.",
      "这两个任务互相等待，所以谁都开始不了。MiOS 把这个循环显示出来，由你选择断开哪一环。",
    ),
    path: "/m/general",
    spot: { text: "These tasks wait on each other", closest: "section" },
  },
  {
    title: w("Waiting too long", "等太久了"),
    say: w(
      "A task untouched for two weeks gets flagged, with buttons for what it needs: start it, move it to the top, or remind me in a few days.",
      "两周没动过的任务会被标出来，并给出它需要的按钮：开始做、移到最前，或者过几天再提醒我。",
    ),
    path: "/m/general",
    spot: { text: "untouched for", closest: "section" },
  },
  {
    title: QUEUE_TITLE,
    say: w(
      "Two Ready lists: with a deadline and without. Move a task to the top in one click, or sort by priority and deadline. MiOS never reorders on its own.",
      "两个 Ready（就绪）列表：有截止时间的和没有的。点一下就能把任务移到最前，也可以按优先级和截止时间排序。MiOS 从不自己改顺序。",
    ),
    path: "/m/general",
    spot: { css: '[aria-labelledby="ready-queue"]' },
  },
  {
    title: AI,
    say: w(
      "At child stage, AI suggests an order or drafts today's schedule, and you decide. At teen stage it asks you to think first; at adult stage it's gone. (The demo gives built-in demo answers.)",
      "在 child（儿童）阶段，AI 会建议顺序或起草今天的日程，由你决定。到了 teen（少年）阶段，它会先让你自己想；到了 adult（成人）阶段，它就不再出现。（演示里是内置的演示回答，内容为英文。）",
    ),
    path: "/m/general",
    spot: { text: "Suggest an order" },
  },
  {
    title: w("Blocked", "受阻"),
    say: w(
      "Tasks waiting on another task, a person or an event. When what they wait on is done, they wake up into Ready by themselves.",
      "在等另一个任务、一个人或一件事的任务。等的事一完成，它们会自己回到 Ready（就绪）。",
    ),
    path: "/m/general",
    spot: { text: "Waiting on a task, a person or an event.", closest: "section" },
  },
  { title: GUESS, say: GUESS_SAY, path: "/m/general", spot: { text: "You set the priority. MiOS keeps the rules.", closest: "section" } },
  {
    title: w("Free time today", "今天的空闲时间"),
    say: w(
      "The gaps between calendar items, planned tasks and protected time, so you can see where a new task fits.",
      "日历安排、计划好的任务和受保护时间之间的空档，让你看清新任务能放在哪里。",
    ),
    path: "/m/general",
    spot: { text: "Free time today", closest: "section" },
  },
  { title: w("Modes", "模式"), say: MODES_SAY, path: "/m/general", spot: { css: '[aria-label="Modes"]' } },
  {
    title: w("Focus view", "专注视图"),
    say: w("One task, its steps and its timer, and nothing else.", "一个任务、它的步骤和计时，别的什么都没有。"),
    path: "/focus",
  },
  {
    title: w("Calendar", "日历"),
    say: w(
      "Your calendars and MiOS's tasks together. Bring in Google Calendar or a calendar file; each morning MiOS asks which items are tasks and which are busy time.",
      "你的日历和 MiOS 的任务放在一起。可以接入 Google 日历或导入日历文件；每天早上 MiOS 会问你哪些是任务、哪些只是忙碌时间。",
    ),
    path: "/calendar",
    spot: { text: "Next 7 days", closest: "section" },
  },
  {
    title: w("Resources", "资源"),
    say: w(
      "Focus, Energy and Hydration through the day, with what moved them. Presets for coffee, meals, sleep and common medicines, each with its source.",
      "专注、精力和水分在一天中的变化，以及是什么让它们变化。咖啡、三餐、睡眠和常见药物都有预设，每个都注明了来源。",
    ),
    path: "/resources",
  },
  { title: PROGRESS, say: PROGRESS_SAY, path: "/progress", spot: { text: "Road to Teen", closest: "section" } },
  {
    title: w("Stats drops", "统计卡片"),
    say: w(
      "Wrapped-style cards with your real numbers: each week, each month and at milestones. Offered, never forced.",
      "像年度总结那样的卡片，用的是你的真实数据：每周、每月和到达里程碑时都会有。只是提供，从不强迫。",
    ),
    path: "/m/general",
    spot: { css: '[aria-label="Stats drop ready"]' },
  },
  {
    title: HISTORY,
    say: w(
      "Finished tasks with your guess next to the real time. Forgot to click finish? Fix the time here. Deleted tasks can be brought back for 30 days.",
      "完成的任务，你猜的时间和实际用时并排显示。忘了点完成？可以在这里改时间。删除的任务 30 天内可以恢复。",
    ),
    path: "/history",
  },
  { title: ACTIVITY, say: ACTIVITY_SAY, path: "/activity" },
  {
    title: w("Settings", "设置"),
    say: w(
      "The running cap, protected time like sleep, calendars, and your data: export, import, or erase it.",
      "同时进行的上限、像睡觉这样的受保护时间、日历，以及你的数据：导出、导入或清除。",
    ),
    path: "/settings",
    spot: { text: "Limits that keep your day sane.", closest: "section" },
  },
  { title: HELP, say: HELP_SAY, path: "/m/general", spot: { css: '[aria-label="Open MiOS help"]' } },
];

export const DEMO_STEPS: Record<DemoDevice, DemoStep[]> = { phone: PHONE_STEPS, computer: COMPUTER_STEPS };

/** The demo plans, in the order the plan menu shows them. */
export type DemoPlan = "tour" | "sync";

export const DEMO_PLANS: { id: DemoPlan; name: Words; blurb: Words }[] = [
  { id: "tour", name: w("Full tour", "完整导览"), blurb: w("Every part of MiOS, step by step.", "一步步看遍 MiOS 的每个部分。") },
  {
    id: "sync",
    name: w("Live sync", "实时同步"),
    blurb: w("A computer and a phone on one account, updating each other.", "电脑和手机登录同一个账号，互相实时更新。"),
  },
];

/** A Live sync step: what each screen shows. */
export interface SyncStep {
  title: Words;
  say: Words;
  computer: DemoView;
  phone: DemoView;
}

const HOME = { path: "/m/general" };
const PHONE_HOME = { path: "/m/general", tab: "home" } as const;
const PHONE_COUNTS: Spot = { text: "Ready", closest: "div" };
const QUEUE: Spot = { css: '[aria-labelledby="ready-queue"]' };
const REFEREE: Spot = { text: "The referee holds the rest.", closest: "section" };

/** The Live sync walkthrough: the computer and the phone side by side, on one made-up account. Change it here. */
export const SYNC_STEPS: SyncStep[] = [
  {
    title: w("One account, two screens", "一个账号，两块屏幕"),
    say: w(
      "MiOS on a computer and MiOS on a phone, both signed in to the same made-up account. Whatever you do on one shows on the other straight away. Everything here is clickable.",
      "电脑上的 MiOS 和手机上的 MiOS，登录的是同一个虚构账号。你在一边做的任何事，另一边马上就能看到。这里的所有东西都能点。",
    ),
    computer: HOME,
    phone: PHONE_HOME,
  },
  {
    title: w("Finish on the phone", "在手机上完成"),
    say: w(
      "Tap Done on the phone, then answer or skip its look-back. The computer takes the task out of Running at the same moment.",
      "在手机上点“Done”（完成），然后回答或跳过它的回顾问题。电脑会在同一时刻把这个任务从 Running（进行中）里拿掉。",
    ),
    computer: { ...HOME, spot: REFEREE },
    phone: { ...PHONE_HOME, spot: { text: REPORT, closest: "section" } },
  },
  {
    title: w("Start on the computer", "在电脑上开始"),
    say: w(
      "Press Start on a task in the computer's Ready queue and give your guess. The phone shows it running, with the same timer.",
      "在电脑的 Ready（就绪）队列里，点一个任务的“Start”（开始），再填上你猜的时间。手机会显示它正在进行，计时也一样。",
    ),
    computer: { ...HOME, spot: QUEUE },
    phone: { ...PHONE_HOME, spot: PHONE_COUNTS },
  },
  {
    title: w("Add a task on the phone", "在手机上加任务"),
    say: w(
      "Tap + on the phone and add a task. It joins the computer's queue as soon as you save it.",
      "在手机上点 + 加一个任务。一保存，它就出现在电脑的队列里。",
    ),
    computer: { ...HOME, spot: QUEUE },
    phone: { path: "/m/general", tab: "schedule", spot: { css: '[aria-label="Add a task"]' } },
  },
  {
    title: w("Pause on the computer", "在电脑上暂停"),
    say: w(
      "Press Pause on the computer. The phone's timer stops at the same moment. Resume it from either one.",
      "在电脑上点“Pause”（暂停）。手机上的计时在同一时刻停下。在哪一边都可以点“Resume”（继续）。",
    ),
    computer: { ...HOME, spot: REFEREE },
    phone: { ...PHONE_HOME, spot: { css: '[aria-label="Time spent"]', parent: true } },
  },
  {
    title: w("A medicine, logged once", "药只记一次"),
    say: w(
      "Tap Log on the phone's Vitamin D note. The computer's note clears too, so the dose isn't logged twice.",
      "在手机的维生素 D 提醒上点“Log”（记录）。电脑上的提醒也会消失，所以不会重复记录。",
    ),
    computer: { ...HOME, spot: { css: '[aria-label="Medicines today"]' } },
    phone: { ...PHONE_HOME, spot: { text: VITAMIN, closest: "section" } },
  },
  {
    title: w("Rules apply everywhere", "规则处处生效"),
    say: w(
      "Change “Tasks running at once” in the computer's Settings. The phone's Running count shows the new limit.",
      "在电脑的 Settings（设置）里改“Tasks running at once”（同时进行的任务数）。手机上的 Running（进行中）数字会显示新的上限。",
    ),
    computer: { path: "/settings", spot: { text: "Limits that keep your day sane.", closest: "section" } },
    phone: { ...PHONE_HOME, spot: PHONE_COUNTS },
  },
  {
    title: w("In the real MiOS", "在真正的 MiOS 里"),
    say: w(
      "Here both screens share this browser tab, so no account is needed. In the real MiOS, each device signs in to your account (Google or email) and changes travel through it, usually within a second or two.",
      "这里两块屏幕共用这个浏览器标签页，所以不需要账号。在真正的 MiOS 里，每台设备都登录你的账号（Google 或邮箱），改动通过账号同步，通常一两秒内就到。",
    ),
    computer: HOME,
    phone: PHONE_HOME,
  },
];
