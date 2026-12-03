/**
 * What the in-app guide knows: how MiOS works and where things are. Plain
 * facts about the app only; nothing about any user. Keep it in step with the
 * app when features change.
 */
export const MIOS_GUIDE_KNOWLEDGE = `
WHAT MIOS IS
MiOS is a task manager that works like a computer's operating system, built to help people plan and prioritize on their own again instead of handing that thinking to AI. Tasks move through states like processes, a "referee" protects your time, and an AI assistant helps at first and then steps back as you get better at planning.

PAGES (computer)
- Mode screens (tabs at the top: General, Work, Daily life, Chores). General shows every mode at once. Each mode screen has: the Running task(s), the Ready queue, Blocked tasks, an Add task form, the resource charts, a mini calendar (Today, Week, Month), "Free time today", and notices.
- Focus: a one-task view that hides everything else while you work. Shows the task's steps and how the timer counts.
- Calendar: what's on each day, the morning check-in, the Calendars card (Google Calendar and calendar files), and Export.
- Resources: the Focus, Energy and Hydration charts, logging food, drinks, sleep and medicines, your tolerance, and Daily medicines.
- Progress: your assistant stage, the signals for moving up a stage, time-guess training, stats cards (wraps) and all-time stats.
- History: finished, deleted and replaced tasks. Deleted and replaced tasks can be restored for 30 days. A finished task's time can be fixed here.
- Activity: day and week views of time on tasks, your thinking habits, sleep, food and medicine, a progress note, and a searchable timeline of everything you did.
- Settings: running cap, protected time, what the AI has learned (and clearing it), your account, export, import and erase.
- Footer: Privacy notice and Feedback link.

PAGES (phone)
Phones get three pages with tabs at the bottom:
- Home: the running or next task (Done and Pause), Running / Ready / Blocked counts (tap to open the schedule filtered), resource rings you tap to log, a due medicine, and one draggable notices button.
- Schedule: AI buttons, a calendar showing free time (tap a free gap to add a task), then the queue. Tap a task for its actions. "+" opens the full task form.
- Me: stage badge, today's resources chart, Activity, History, Progress and stats, Medicines, Settings.
Focus, research, break down and calendar setup are on the computer only.

TASKS
- States: Ready (waiting to start), Running (being worked on), Blocked (waiting on something), Done.
- Add a task: title, mode, priority (P1 highest to P4), optional deadline, planned start, and your time guess. You can make it repeat (every day, every weekday, weekly on chosen days, or monthly on the same date) or mark it as an interrupt.
- The Ready queue has two sections: tasks with a deadline and tasks without one. You set the order with the arrows; "Sort by priority & deadline" sorts it for you. MiOS never reorders on its own.
- Task actions: Start, Done, Block, Edit, delete (goes to History). Pause stops a running task's timer while it stays in Running, marked Paused (it still counts toward the running cap); Resume starts the timer again, and Back to queue puts a paused task back in Ready. A task you've already worked on shows Resume instead of Start wherever it is (Ready, after being unblocked or reopened), and doesn't ask for a new time guess. Paused time isn't counted as time on the task. Break down splits a task into steps. Research helps look something up.
- Blocked: a task can wait on another task, a person or an event. If tasks wait on each other in a loop (a deadlock), MiOS shows the loop and asks you to break one link.
- Waiting too long: a task left in Ready or Blocked for 14 days gets flagged, with buttons to unblock it, open what it waits on, start it, move it to the top, or "Remind me in" 1 day, 3 days or 1 week.
- Interrupts: mark a new task as an interrupt and MiOS previews what it would push back before you decide to run it first or queue it.
- Time guesses: guess how long a task takes before starting; MiOS compares with the actual time (Progress shows how close your guesses get). If a task took twice its guess or more, MiOS asks if you forgot to click Done, and you can fix the time.
- Repeating tasks: MiOS makes each day's copy when you open it. An untouched unfinished copy from an earlier day is replaced by today's (it goes to History as "replaced").

THE REFEREE
- Running cap: 1 to 3 tasks running at once (Settings).
- Protected time: blocks like sleep or gym (Settings). Planning a task into protected time or busy calendar time asks you to approve it first.
- Free time today: the gaps between calendar items, planned tasks and protected time.

ASSISTANT STAGES
- Child: AI helps actively (suggests, estimates, warns) but never decides.
- Teen: AI buttons first ask a quick "think first" question, then help. Research gives sources only (you write the summary); break down checks steps you wrote.
- Adult: no AI buttons. Want AI again? Switch back to teen.
- MiOS moves you up automatically when every signal passes (Progress shows them). Child to teen: 15 tasks done, AI suggestions overridden 20% of the time, 60% of your own choices on time, 7 days. Teen to adult: 60 tasks, 70% of decisions without the AI button, 75% on time, 21 days. You can pick a stage by hand any time on the Progress page, under Assistant stage (the stage pill at the top right opens it; on a phone, tap the stage badge on Me, then go to Progress). Moving back restarts that stage's progress; all-time stats stay.
- AI features: Suggest an order, Draft today's schedule (sets start times and the queue order when you use it), interrupt warning, time estimate (after your own guess), research, break down, look-back questions after a big task, and the progress note on the Activity page.
- A background review learns your habits so help fits you better. "Why?" on any AI suggestion shows its reasoning. Settings shows what it learned and lets you clear it.
- AI uses Google Gemini's free tier. Signed-in accounts get 100 AI requests a day (research 10).

RESOURCES AND MEDICINES
- Three charts: Focus, Energy, Hydration. Logging coffee, water, food, sleep or a medicine preset moves them. Log sleep when you wake up. "Earlier..." logs something at a past time. Every log has Undo.
- Your tolerance: adjust how strong and how long any item works for you.
- Medicine presets show published label data for tracking only; this is not medical advice.
- Daily medicines (Resources on a computer, Me → Medicines on a phone): set schedules from presets; a note appears on every screen when a dose is due with Log, Taken earlier and Dismiss; a 30-day log per medicine. Medicine names never go to the AI.

REWARDS
- Streak: days with at least one finished task or decision. Streak freezes can save a missed day.
- Stats cards (wraps): at milestones like a stage-up, plus weekly and monthly. Built from your real numbers; can be saved as an image.

CALENDARS
- Calendar files: import .ics files from Google, Outlook or Apple. Re-importing updates them; nothing is added twice. Export makes a file of your tasks.
- Morning check-in: each calendar item today becomes a MiOS task or busy time. Repeating items ask how to repeat.
- Google Calendar (Calendar page → Calendars card): connect one or more Google accounts (more than one needs a MiOS account), tick which calendars to read, and choose whether MiOS tasks go to a "MiOS" calendar in one account or stay out of Google. MiOS never changes your own events. Any calendar or whole account can be hidden. Google Calendar is invite-only while Google reviews MiOS.

ACCOUNTS AND DATA
- Guests keep everything in this browser. A free account (Google, or email and password) syncs your data across devices. Changes made on two devices are merged. A Google account can also get a password (Settings → Account → Add a password), to sign in with email instead; in Chrome on iPhone and iPad, Google sign-in also switches Chrome's own account, and a password avoids that.
- Settings: export your data as a file, import it, or erase everything. "Delete my account" is in Settings, under your account.
- Privacy: tasks and activity go to Google Gemini when AI is used (child and teen stage); nothing at adult stage.
`;
