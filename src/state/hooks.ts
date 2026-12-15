"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  buildAgenda,
  busyIntervals,
  fillCalendarColors,
  pendingToday,
  averageLevels,
  buildWrap,
  dueRewards,
  gateWith,
  recentEvents,
  startOfLocalDay,
  streakWith,
  periodStats,
  type DueReward,
  type Wrap,
  activeEffects,
  daySeries,
  drainAt,
  chartTime,
  levelsAt,
  PRESETS_BY_ID,
  runningIntervals,
  runningNow,
  startOfDay,
  findDeadlocks,
  findStarved,
  guessAccuracy,
  modeLoad,
  readyQueue,
  STAGE_POLICY,
  tasksInMode,
  type CalendarSource,
  type ModeId,
  visibleEvents,
} from "@/core";
import { accountOfSource } from "@/integrations/google/mapping";
import { useSealedHeads } from "./chunkStore";
import { sealedNowFor, type SealedNow } from "./sealedSource";
import { googleAccounts, useMios, type GoogleState } from "./store";

/**
 * Read-side hooks. Components select raw slices from the store and derive
 * views here with useMemo, so derived arrays stay stable between renders.
 */

/** False on the server and until localStorage has loaded, to avoid hydration mismatches. */
export const useHydrated = (): boolean =>
  useSyncExternalStore(
    (cb) => useMios.persist.onFinishHydration(cb),
    () => useMios.persist.hasHydrated(),
    () => false,
  );

/** Current time, refreshed on an interval (for timers and "due soon"). */
export const useNow = (intervalMs = 30_000): string => {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date().toISOString()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
};

/** The single place any feature reads the assistant stage from. */
export const useStage = () => {
  const stage = useMios((s) => s.settings.stage);
  return { stage, policy: STAGE_POLICY[stage] };
};

export const useModeTasks = (mode: ModeId) => {
  const tasks = useMios((s) => s.tasks);
  return useMemo(() => {
    const inMode = tasksInMode(tasks, mode);
    return {
      all: inMode,
      running: inMode.filter((t) => t.state === "running"),
      ready: readyQueue(inMode),
      blocked: inMode.filter((t) => t.state === "blocked"),
      done: inMode
        .filter((t) => t.state === "done")
        .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? "")),
    };
  }, [tasks, mode]);
};

export const useDeadlocks = () => {
  const tasks = useMios((s) => s.tasks);
  return useMemo(() => findDeadlocks(tasks), [tasks]);
};

export const useStarved = (now: string) => {
  const tasks = useMios((s) => s.tasks);
  const starvationDays = useMios((s) => s.settings.starvationDays);
  return useMemo(() => findStarved(tasks, { starvationDays }, now), [tasks, starvationDays, now]);
};

export const useModeLoad = (now: string) => {
  const tasks = useMios((s) => s.tasks);
  const est = useMios((s) => s.settings.defaultEstimateMinutes);
  return useMemo(() => modeLoad(tasks, now, est), [tasks, now, est]);
};

/**
 * History in chunks: months sealed into summaries, and the events after them.
 * From the stored chunks once any month is sealed; before that, summarized
 * from the data still in place.
 */
export const sealedNow = (now = Date.now()): SealedNow => {
  const { events, tasks, archive, meds, startedAt } = useMios.getState();
  return sealedNowFor({ events, tasks, archive, meds, startedAt, now });
};

export const useSealed = (now: string) => {
  const events = useMios((s) => s.events);
  const tasks = useMios((s) => s.tasks);
  const archive = useMios((s) => s.archive);
  const meds = useMios((s) => s.meds);
  const startedAt = useMios((s) => s.startedAt);
  const heads = useSealedHeads();
  // The cutoff moves at most once a day.
  const today = startOfLocalDay(Date.parse(now));
  return useMemo(() => {
    const { ready, sealed } = sealedNowFor({ events, tasks, archive, meds, startedAt, now: today });
    return { ready, sealed, recent: recentEvents(events, sealed) };
    // `heads`: the sealed months changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, tasks, archive, meds, startedAt, today, heads]);
};

export const useGuessAccuracy = (now: string) => {
  const tasks = useMios((s) => s.tasks);
  const { sealed } = useSealed(now);
  return useMemo(() => guessAccuracy(tasks, 5, sealed), [tasks, sealed]);
};

export const useGate = (now: string) => {
  const { sealed, recent } = useSealed(now);
  const stage = useMios((s) => s.settings.stage);
  const startedAt = useMios((s) => s.startedAt);
  return useMemo(() => gateWith(recent, stage, startedAt, now, sealed), [recent, sealed, stage, startedAt, now]);
};

const resetTimes = (resets: readonly string[] | undefined): number[] => (resets ?? []).map((r) => Date.parse(r));

/** C1: resource levels now, today's curve, and what's still working. */
export const useResources = (now: string, day?: number) => {
  const entries = useMios((s) => s.resourceEntries);
  const tolerances = useMios((s) => s.tolerances);
  const events = useMios((s) => s.events);
  const tasks = useMios((s) => s.tasks);
  const resets = useMios((s) => s.settings.drainResets);
  const dailyNicotine = useMios((s) => !!s.settings.dailyNicotine);
  return useMemo(() => {
    const drainResets = resetTimes(resets);
    // A reset just made counts as now, like a fresh log (the clock refreshes once a minute).
    const t = Math.max(chartTime(Date.parse(now), entries, events), ...drainResets);
    const input = { entries, items: PRESETS_BY_ID, tolerances, intervals: runningIntervals(events, t, runningNow(tasks)), drainResets, dailyNicotine };
    const dayStart = day ?? startOfDay(t);
    return {
      /** The time the charts are drawn at: the clock, or the latest log if newer. */
      at: t,
      levels: levelsAt(input, t),
      series: daySeries(input, dayStart, 10),
      active: activeEffects(input, t),
      /** Points running tasks have taken today so far, for "Reset the drain". */
      drain: drainAt(input, t),
      dayStart,
    };
  }, [entries, tolerances, events, tasks, resets, dailyNicotine, now, day]);
};

/** D5: the current streak, derived from the event log. */
export const useStreak = (now: string) => {
  const { sealed, recent } = useSealed(now);
  return useMemo(() => streakWith(recent, Date.parse(now), sealed), [recent, sealed, now]);
};

/** D2: stats drops waiting to be opened (milestones first, then week and month). */
export const useDueRewards = (now: string) => {
  const { ready, sealed, recent } = useSealed(now);
  const celebrated = useMios((s) => s.celebrated);
  // Not before sealed months are known: a record or streak mark could look new without them.
  return useMemo(() => (ready ? dueRewards(recent, Date.parse(now), celebrated, sealed) : []), [ready, recent, sealed, celebrated, now]);
};

/** Build the cards for a reward from current data (D1, D3, D4). */
export const makeWrap = (reward: Pick<DueReward, "key" | "kind" | "headline" | "from" | "to" | "milestone">): Wrap => {
  const { events, tasks, resourceEntries, tolerances, settings } = useMios.getState();
  const now = Date.now();
  const span = reward.to - reward.from;
  const input = {
    entries: resourceEntries,
    items: PRESETS_BY_ID,
    tolerances,
    intervals: runningIntervals(events, now, runningNow(tasks)),
    drainResets: resetTimes(settings.drainResets),
    dailyNicotine: !!settings.dailyNicotine,
  };
  const charts = averageLevels(input, reward.from, reward.to);
  const { sealed } = sealedNow(now);
  const recent = recentEvents(events, sealed);
  return buildWrap({
    reward,
    stats: periodStats(recent, reward.from, reward.to, sealed),
    previous: periodStats(recent, reward.from - span, reward.from, sealed),
    streak: streakWith(recent, now, sealed),
    levels: charts?.levels ?? null,
    chartDays: charts?.days ?? 0,
    previousLevels: averageLevels(input, reward.from - span, reward.from)?.levels ?? null,
    now,
  });
};

/** Calendars the person hid, one by one or by hiding a whole Google account. */
export const useHiddenSources = (): ReadonlySet<string> => {
  const sources = useMios((s) => s.calendarSources);
  const google = useMios((s) => s.google);
  return useMemo(() => hiddenSourceIds(sources, google), [sources, google]);
};

/** The calendars hidden one by one, plus every calendar of a hidden Google account. */
export const hiddenSourceIds = (sources: readonly CalendarSource[], google: GoogleState): Set<string> => {
  const hiddenAccounts = new Set(googleAccounts(google).filter((a) => a.hidden).map((a) => a.id));
  return new Set(sources.filter((c) => c.hidden || hiddenAccounts.has(accountOfSource(c.id) ?? "")).map((c) => c.id));
};

/** Calendar items from calendars that aren't hidden. */
export const useVisibleEvents = () => {
  const events = useMios((s) => s.calendarEvents);
  const hidden = useHiddenSources();
  return useMemo(() => visibleEvents(events, hidden), [events, hidden]);
};

/** Busy time on hidden calendars: not protected, but planning over it warns. */
export const useHiddenBusy = () => {
  const events = useMios((s) => s.calendarEvents);
  const hidden = useHiddenSources();
  const decisions = useMios((s) => s.calendarDecisions);
  const tasks = useMios((s) => s.tasks);
  const sources = useMios((s) => s.calendarSources);
  return useMemo(
    () => (hidden.size ? busyIntervals(events.filter((e) => hidden.has(e.sourceId)), decisions, tasks, sources) : []),
    [events, hidden, decisions, tasks, sources],
  );
};

/** E: calendar time the referee protects (unsorted or "Not MiOS" items). Hidden calendars only warn (useHiddenBusy). */
export const useBusy = () => {
  const events = useVisibleEvents();
  const decisions = useMios((s) => s.calendarDecisions);
  const tasks = useMios((s) => s.tasks);
  const sources = useMios((s) => s.calendarSources);
  return useMemo(() => busyIntervals(events, decisions, tasks, sources), [events, decisions, tasks, sources]);
};

export interface CalendarLook {
  name: string;
  color: string;
  /** MiOS's own calendar, here or kept in Google. */
  mios?: boolean;
}

/** MiOS's own calendar: your tasks, deadlines and repeats, and tasks made from calendar items. */
export const MIOS_LOOK: CalendarLook = { name: "MiOS", color: "var(--accent)", mios: true };

/** E: each outside calendar's name and colour, by id. */
export const useCalendarLooks = (): Map<string, CalendarLook> => {
  const sources = useMios((s) => s.calendarSources);
  return useMemo(
    () =>
      new Map(
        fillCalendarColors(sources).map((c) => [
          c.id,
          c.mios ? { ...MIOS_LOOK, name: c.name } : { name: c.name, color: c.color ?? MIOS_LOOK.color },
        ]),
      ),
    [sources],
  );
};

/** E: today's calendar items still waiting for the morning check-in (hidden calendars left out). */
export const usePendingToday = (now: string) => {
  const events = useVisibleEvents();
  const decisions = useMios((s) => s.calendarDecisions);
  const tasks = useMios((s) => s.tasks);
  const day = now.slice(0, 13);
  return useMemo(
    () => pendingToday(events, decisions, tasks, Date.parse(now)),
    // Recompute when the hour changes, not every tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, decisions, tasks, day],
  );
};

/** Calendar views: what's on each day from `from` for `days` days. Display only. */
export const useAgenda = (from: Date, days: number, now: string) => {
  const tasks = useMios((s) => s.tasks);
  const events = useVisibleEvents();
  const decisions = useMios((s) => s.calendarDecisions);
  const repeats = useMios((s) => s.repeats);
  const defaultEstimateMinutes = useMios((s) => s.settings.defaultEstimateMinutes);
  const fromKey = from.toDateString();
  const minute = now.slice(0, 16);
  return useMemo(
    () => buildAgenda({ tasks, events, decisions, repeats, defaultEstimateMinutes }, from, days, Date.parse(now)),
    // `from` and `now` change identity every render; their day and minute are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tasks, events, decisions, repeats, defaultEstimateMinutes, fromKey, days, minute],
  );
};
