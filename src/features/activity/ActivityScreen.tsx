"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  activityWindow,
  monthsBetween,
  monthSpan,
  SEALED_NOTE,
  withMonths,
  addLocalDays,
  bodyDay,
  bodyWeek,
  factsNote,
  filterTimeline,
  finishedTasks,
  NAME_SEARCH_DAYS,
  unnamedTaskTimes,
  progressNumbers,
  recentEvents,
  runningNow,
  RESOURCE_PRESETS,
  startOfLocalDay,
  streakWith,
  TASK_MODES,
  taskLookup,
  thinkingStats,
  timeline,
  timeOnTasks,
  totalMinutes,
  type ActivityRange,
  type ModeMinutes,
  type ProgressNote,
  type TimelineItem,
  type TimelineKind,
} from "@/core";
import { AiCard, type AiStatus } from "@/features/ai/AiHelp";
import { callAi } from "@/state/ai";
import { sealedNow, useNow, useStage } from "@/state/hooks";
import { useMonthDetails, useSealedHeads } from "@/state/chunkStore";
import { useMios } from "@/state/store";
import { Button, Card } from "@/ui/primitives";
import s from "./activity.module.css";

const ITEMS = new Map(RESOURCE_PRESETS.map((i) => [i.id, i]));
const MODE_SHADE: Record<string, number> = { work: 1, "daily-life": 0.55, chores: 0.28 };
const KINDS: [TimelineKind | "all", string][] = [
  ["all", "All"],
  ["task", "Tasks"],
  ["decision", "Decisions"],
  ["ai", "AI"],
  ["log", "Logged"],
  ["med", "Medicines"],
  ["stage", "Stage"],
];
const MODE_EMOJI = Object.fromEntries(TASK_MODES.map((m) => [m.id, m.icon]));

const fmt = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min` : `${min} min`);
const dayName = (t: number, today: number) =>
  t === today
    ? "Today"
    : t === addLocalDays(today, -1)
      ? "Yesterday"
      : new Date(t).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** The width an SVG gets, so its marks and labels are drawn to scale. */
const useWidth = (fallback: number) => {
  const ref = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(240, Math.round(el.clientWidth))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
};

/** The Activity page: your days and weeks, and everything you did and logged. */
export function ActivityScreen() {
  const now = useNow(60_000);
  const nowMs = Date.parse(now);
  const today = startOfLocalDay(nowMs);
  const [range, setRange] = useState<ActivityRange>("day");
  const [day, setDay] = useState(today);
  const liveEvents = useMios((st) => st.events);
  const liveTasks = useMios((st) => st.tasks);
  const archive = useMios((st) => st.archive);
  const entries = useMios((st) => st.resourceEntries);
  const liveMedLogs = useMios((st) => st.medLogs);
  const meds = useMios((st) => st.meds);
  // Sealed months this view reaches into (the week before too, for the comparison) are read when it opens them.
  const heads = useSealedHeads();
  const span = activityWindow(range, day);
  const sealedMonths = sealedIn(heads, addLocalDays(span.from, -7), span.to);
  const opened = useMonthDetails(sealedMonths);
  const { events, tasks, medLogs } = useMemo(
    () => withMonths({ events: liveEvents, tasks: liveTasks, medLogs: liveMedLogs }, opened.details),
    [liveEvents, liveTasks, liveMedLogs, opened.details],
  );

  const look = useMemo(() => taskLookup(tasks, archive, events), [tasks, archive, events]);
  const finished = useMemo(() => finishedTasks(tasks, archive), [tasks, archive]);
  // A task deleted while running isn't Running now, so its open run is dropped.
  const isRunning = useMemo(() => runningNow(tasks), [tasks]);
  const time = useMemo(() => timeOnTasks(range, day, events, look.mode, nowMs, isRunning), [range, day, events, look, nowMs, isRunning]);
  const thinking = useMemo(() => thinkingStats(events, finished, span.from, span.to), [events, finished, span.from, span.to]);
  const bodyData = useMemo(() => ({ entries, items: ITEMS, medLogs, meds, events }), [entries, medLogs, meds, events]);

  const step = range === "day" ? 1 : 7;
  const last = day >= today;
  const label =
    range === "day"
      ? `${dayName(day, today)}${day === today || day === addLocalDays(today, -1) ? ` · ${new Date(day).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}` : ""}`
      : `${day === today ? "This week · " : ""}${new Date(span.from).toLocaleDateString(undefined, { month: "short", day: "numeric" })} – ${new Date(addLocalDays(span.to, -1)).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;

  return (
    <div className={s.screen}>
      <header className={s.head}>
        <div>
          <h1 className={s.title}>Activity</h1>
          <p className={s.lead}>Everything you did and logged, day by day.</p>
          {!!heads?.length && <p className={s.sealedNote}>{SEALED_NOTE}</p>}
          {opened.loading && <p className={s.sealedNote}>Opening an earlier month…</p>}
        </div>
        <div className={s.controls}>
          <div className={s.seg} role="group" aria-label="Range">
            {(["day", "week"] as const).map((r) => (
              <button key={r} type="button" aria-pressed={range === r} onClick={() => setRange(r)}>
                {r === "day" ? "Day" : "Week"}
              </button>
            ))}
          </div>
          <div className={s.dateNav}>
            <Button size="sm" variant="plain" aria-label="Earlier" onClick={() => setDay(addLocalDays(day, -step))}>
              ‹
            </Button>
            <span>{label}</span>
            <Button size="sm" variant="plain" aria-label="Later" disabled={last} onClick={() => setDay(Math.min(today, addLocalDays(day, step)))}>
              ›
            </Button>
          </div>
        </div>
      </header>

      <div className={s.grid}>
        <div className={s.col}>
          <Card title="Time on tasks" hint={range === "day" ? "Time your tasks spent Running" : `This week: ${fmt(time.total)} in all`}>
            <div className={s.big}>{range === "day" ? fmt(time.total) : `${fmt(Math.round(time.total / 7))} a day`}</div>
            <Compare total={time.total} compare={time.compare} range={range} />
            <TimeChart range={range} buckets={time.buckets} from={span.from} />
            <div className={s.modes}>
              {TASK_MODES.map((m) => (
                <div key={m.id} className={s.mode}>
                  <span>
                    <i style={{ opacity: MODE_SHADE[m.id] }} />
                    {m.icon} {m.label}
                  </span>
                  <b>{fmt(time.byMode[m.id])}</b>
                </div>
              ))}
            </div>
          </Card>

          <Timeline events={events} tasks={tasks} archive={archive} entries={entries} medLogs={medLogs} meds={meds} until={span.to} today={today} />
        </div>

        <div className={s.col}>
          <Card title="Your thinking" hint="The habits MiOS trains. Green means you did it on your own.">
            <div className={s.tiles}>
              <Tile value={thinking.tasksDone} label="Tasks done" />
              <Tile value={thinking.ownDecisions} of={thinking.decisions} label="Decisions on your own" good />
              <Tile value={thinking.aiUses} label="Times you used AI" />
              <Tile value={thinking.popupsAnswered} of={thinking.popups} label="Thought first, then AI" good />
              <Tile value={thinking.onTime} of={thinking.withDeadline} label="Finished on time" good />
              <Tile value={thinking.closeGuesses} of={thinking.guesses} label="Guesses within 20%" good />
            </div>
          </Card>

          <Card title="Sleep, food and medicine" hint={range === "day" ? "Midnight to midnight" : "Sleep each night this week"}>
            {range === "day" ? <BodyDayView day={day} data={bodyData} /> : <BodyWeekView day={day} data={bodyData} />}
          </Card>

          <ProgressCard events={events} finished={finished} modeOf={look.mode} isRunning={isRunning} nowMs={nowMs} bodyData={bodyData} />
        </div>
      </div>
    </div>
  );
}

function Compare({ total, compare, range }: { total: number; compare: number | null; range: ActivityRange }) {
  if (compare === null || compare === 0) return <p className={s.delta}>{range === "day" ? "Nothing to compare with from the week before." : "Nothing to compare with from last week."}</p>;
  const diff = Math.round(((total - compare) / compare) * 100);
  const against = range === "day" ? "your daily average the week before" : "the week before";
  if (Math.abs(diff) < 3) return <p className={s.delta}>About the same as {against}</p>;
  return (
    <p className={s.delta}>
      <span className={diff > 0 ? s.up : undefined}>
        {Math.abs(diff)}% {diff > 0 ? "more" : "less"}
      </span>{" "}
      than {against}
    </p>
  );
}

function TimeChart({ range, buckets, from }: { range: ActivityRange; buckets: ModeMinutes[]; from: number }) {
  const [ref, W] = useWidth(600);
  const H = 160, top = 8, bottom = 22, left = 2, right = 32;
  const totals = buckets.map(totalMinutes);
  const step = range === "day" ? 30 : 60;
  const maxV = Math.max(step, Math.ceil(Math.max(0, ...totals) / step) * step);
  const plotW = W - left - right, plotH = H - top - bottom;
  const y = (v: number) => top + plotH - (v / maxV) * plotH;
  const n = buckets.length, band = plotW / n, bw = Math.max(3, band * (range === "day" ? 0.6 : 0.46));
  const avg = totals.reduce((a, b) => a + b, 0) / n;
  return (
    <svg ref={ref} className={s.chart} viewBox={`0 0 ${W} ${H}`} height={H} role="img" aria-label="Time on tasks, by mode">
      {[0, maxV / 2, maxV].map((v) => (
        <g key={v}>
          <line x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} stroke="var(--separator)" strokeDasharray={v ? "2 4" : undefined} />
          <text x={W - 2} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--text-tertiary)">
            {range === "day" ? `${v}m` : `${v / 60}h`}
          </text>
        </g>
      ))}
      {buckets.map((b, i) => {
        let acc = 0;
        const x = left + i * band + (band - bw) / 2;
        return (
          <g key={i}>
            {TASK_MODES.map((m) => {
              const v = b[m.id];
              if (!v) return null;
              const y0 = y(acc), y1 = y(acc + v);
              acc += v;
              return (
                <rect key={m.id} x={x} y={y1} width={bw} height={Math.max(1, y0 - y1 - 1)} rx={3} fill="var(--accent)" fillOpacity={MODE_SHADE[m.id]}>
                  <title>{`${m.label}: ${fmt(v)}`}</title>
                </rect>
              );
            })}
          </g>
        );
      })}
      {range === "day"
        ? [0, 6, 12, 18].map((h, i) => (
            <text key={h} x={left + h * band} y={H - 6} fontSize="11" fill="var(--text-tertiary)">
              {["12 AM", "6 AM", "12 PM", "6 PM"][i]}
            </text>
          ))
        : buckets.map((_, i) => (
            <text key={i} x={left + i * band + band / 2} y={H - 6} textAnchor="middle" fontSize="11" fill="var(--text-tertiary)">
              {new Date(addLocalDays(from, i)).toLocaleDateString(undefined, { weekday: "short" })}
            </text>
          ))}
      {range === "week" && avg > 0 && (
        <g>
          <line x1={left} x2={left + plotW} y1={y(avg)} y2={y(avg)} stroke="var(--text-secondary)" strokeWidth={1.25} strokeDasharray="5 4" />
          <text x={left + 2} y={y(avg) - 5} fontSize="11" fill="var(--text-secondary)">{`Average ${fmt(Math.round(avg))}`}</text>
        </g>
      )}
    </svg>
  );
}

function Tile({ value, of, label, good }: { value: number; of?: number; label: string; good?: boolean }) {
  const empty = of === 0;
  return (
    <div className={`${s.tile} ${good && !empty && value > 0 ? s.good : ""}`}>
      <span className={s.tileValue}>
        {empty ? "–" : value}
        {of !== undefined && !empty && <small> of {of}</small>}
      </span>
      <span className={s.tileLabel}>{label}</span>
    </div>
  );
}

type BodyData = Parameters<typeof bodyDay>[1];

function BodyDayView({ day, data }: { day: number; data: BodyData }) {
  const body = useMemo(() => bodyDay(day, data), [day, data]);
  const [ref, W] = useWidth(400);
  const from = startOfLocalDay(day);
  const x = (t: number) => 4 + Math.min(1, Math.max(0, (t - from) / 86_400_000)) * (W - 8);
  const meds = body.meds;
  return (
    <>
      <svg ref={ref} className={s.strip} viewBox={`0 0 ${W} 76`} height={76} role="img" aria-label="Sleep and what you logged">
        <rect x={4} y={30} width={W - 8} height={14} rx={7} fill="var(--fill)" />
        {body.sleep.map((sl) => (
          <rect key={sl.start} x={x(sl.start)} y={30} width={Math.max(4, x(sl.end) - x(sl.start))} height={14} rx={7} fill="var(--accent)" fillOpacity={0.85}>
            <title>{`Asleep ${fmt(Math.round(sl.hours * 60))}, woke at ${timeOf(new Date(sl.end).toISOString())}`}</title>
          </rect>
        ))}
        {body.marks.map((m, i) => (
          <text key={`${m.at}-${i}`} x={x(m.at)} y={22} fontSize={14} textAnchor="middle">
            <title>{`${m.label}, ${timeOf(new Date(m.at).toISOString())}`}</title>
            {m.icon}
          </text>
        ))}
        {["12 AM", "6 AM", "12 PM", "6 PM", "12 AM"].map((l, i) => (
          <text key={i} x={4 + (i / 4) * (W - 8)} y={62} fontSize={11} fill="var(--text-tertiary)" textAnchor={i === 0 ? "start" : i === 4 ? "end" : "middle"}>
            {l}
          </text>
        ))}
      </svg>
      <div className={s.facts}>
        <Fact label="😴 Sleep" value={body.sleepHours ? fmt(Math.round(body.sleepHours * 60)) : "Not logged"} />
        <Fact label="💧 Water" value={body.waterMl ? `${(body.waterMl / 1000).toFixed(body.waterMl % 1000 ? 2 : 1)} L` : "Not logged"} />
        <Fact label="☕ Coffee" value={body.coffee ? String(body.coffee) : "None"} />
        <Fact label="💊 Medicine" value={medText(meds)} />
      </div>
    </>
  );
}

function BodyWeekView({ day, data }: { day: number; data: BodyData }) {
  const week = useMemo(() => bodyWeek(day, data), [day, data]);
  const [ref, W] = useWidth(400);
  const from = activityWindow("week", day).from;
  const H = 118, top = 6, base = 92, max = 10, band = (W - 30) / 7;
  const y = (v: number) => base - (Math.min(v, max) / max) * (base - top);
  return (
    <>
      <svg ref={ref} className={s.strip} viewBox={`0 0 ${W} ${H}`} height={H} role="img" aria-label="Sleep each night">
        <line x1={0} x2={W - 30} y1={y(8)} y2={y(8)} stroke="var(--separator)" strokeDasharray="2 4" />
        <text x={W - 2} y={y(8) + 4} fontSize={11} textAnchor="end" fill="var(--text-tertiary)">
          8 h
        </text>
        {week.nights.map((v, i) => {
          const bx = i * band + band * 0.27, bw = band * 0.46;
          return (
            <g key={i}>
              {v > 0 && (
                <rect x={bx} y={y(v)} width={bw} height={base - y(v)} rx={3} fill="var(--accent)" fillOpacity={v < 6.5 ? 0.45 : 0.85}>
                  <title>{`${fmt(Math.round(v * 60))}`}</title>
                </rect>
              )}
              <text x={bx + bw / 2} y={H - 8} fontSize={11} textAnchor="middle" fill="var(--text-tertiary)">
                {new Date(addLocalDays(from, i)).toLocaleDateString(undefined, { weekday: "short" })}
              </text>
            </g>
          );
        })}
      </svg>
      <div className={s.facts}>
        <Fact label="😴 Average sleep" value={week.averageSleep ? fmt(Math.round(week.averageSleep * 60)) : "Not logged"} />
        <Fact label="💧 Water" value={week.waterMlPerDay ? `${(week.waterMlPerDay / 1000).toFixed(1)} L a day` : "Not logged"} />
        <Fact label="💊 Medicine" value={medText(week.meds)} />
      </div>
    </>
  );
}

const medText = (m: { onTime: number; late: number; dismissed: number }) => {
  const parts = [m.onTime && `${m.onTime} on time`, m.late && `${m.late} late`, m.dismissed && `${m.dismissed} dismissed`].filter(Boolean);
  return parts.length ? parts.join(" · ") : "No scheduled doses";
};

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className={s.fact}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

function ProgressCard({
  events,
  finished,
  modeOf,
  isRunning,
  nowMs,
  bodyData,
}: {
  events: ReturnType<typeof useMios.getState>["events"];
  finished: ReturnType<typeof finishedTasks>;
  modeOf: (id: string) => ReturnType<ReturnType<typeof taskLookup>["mode"]>;
  isRunning: (taskId: string) => boolean;
  nowMs: number;
  bodyData: BodyData;
}) {
  const { stage, policy } = useStage();
  const [status, setStatus] = useState<AiStatus<ProgressNote>>({ state: "idle" });
  const numbers = () =>
    progressNumbers({
      stage,
      now: nowMs,
      events,
      finished,
      modeOf,
      isRunning,
      streakDays: (() => {
        const { sealed } = sealedNow(nowMs);
        return streakWith(recentEvents(events, sealed), nowMs, sealed).current;
      })(),
      body: bodyWeek(startOfLocalDay(nowMs), bodyData),
    });
  const write = async () => {
    // Adult stage: the same numbers, without AI.
    if (!policy.aiButton) {
      setStatus({ state: "done", result: factsNote(numbers()) });
      return;
    }
    setStatus({ state: "loading" });
    const r = await callAi("progress", numbers());
    setStatus(r.ok ? { state: "done", result: r.result } : { state: "error", error: r.error });
  };
  const note = status.state === "done" ? status.result : null;
  return (
    <Card
      title="Progress note"
      hint={policy.aiButton ? "What went well, with one tip. It only sees your numbers, never task or medicine names." : "What went well, with one tip, from your numbers."}
      action={policy.aiButton ? <span className={`${s.pill} ${s.tag}`}>AI</span> : undefined}
    >
      <div className={s.note}>
        <Button variant={note ? "secondary" : "primary"} onClick={() => void write()} disabled={status.state === "loading"}>
          {note ? "Write a new note" : policy.aiButton ? "Write my progress note" : "Show my progress"}
        </Button>
        {policy.aiButton ? (
          <AiCard title="Your note" status={status}>
            {note && <NoteText note={note} />}
          </AiCard>
        ) : (
          note && <NoteText note={note} />
        )}
      </div>
    </Card>
  );
}

function NoteText({ note }: { note: ProgressNote }) {
  return (
    <div className={s.noteText}>
      <p>
        <strong>{note.headline}</strong> {note.body}
      </p>
      {note.tip && (
        <p>
          <strong>Tip:</strong> {note.tip}
        </p>
      )}
    </div>
  );
}

const DAYS_PER_PAGE = 3;

/** The sealed months among those from `from` to `to`. */
const sealedIn = (heads: readonly { month: string }[] | null, from: number, to: number): string[] => {
  if (!heads?.length) return [];
  const sealed = new Set(heads.map((h) => h.month));
  return monthsBetween(from, to).filter((m) => sealed.has(m));
};

function Timeline({
  events: baseEvents,
  tasks: baseTasks,
  archive,
  entries,
  medLogs: baseMedLogs,
  meds,
  until,
  today,
}: {
  events: BodyData["events"];
  tasks: ReturnType<typeof useMios.getState>["tasks"];
  archive: ReturnType<typeof useMios.getState>["archive"];
  entries: BodyData["entries"];
  medLogs: BodyData["medLogs"];
  meds: BodyData["meds"];
  until: number;
  today: number;
}) {
  const [kind, setKind] = useState<TimelineKind | "all">("all");
  const [query, setQuery] = useState("");
  const [days, setDays] = useState(DAYS_PER_PAGE);
  // Going back past the recent part opens the sealed months it reaches.
  const heads = useSealedHeads();
  const opened = useMonthDetails(sealedIn(heads, addLocalDays(until, -days), until));
  const { events, tasks, medLogs } = useMemo(
    () => withMonths({ events: baseEvents, tasks: baseTasks, medLogs: baseMedLogs }, opened.details),
    [baseEvents, baseTasks, baseMedLogs, opened.details],
  );
  const pageLook = useMemo(() => taskLookup(tasks, archive, events), [tasks, archive, events]);
  const searching = query.trim().length > 0;
  // A task named here may have been sealed with another month: open the sealed months near it for its name.
  const unnamed = opened.loading
    ? []
    : unnamedTaskTimes(events, pageLook, searching ? -Infinity : addLocalDays(until, -days), searching ? Infinity : until);
  const named = useMonthDetails([
    ...new Set(unnamed.flatMap((t) => sealedIn(heads, addLocalDays(t, -NAME_SEARCH_DAYS), addLocalDays(t, NAME_SEARCH_DAYS)))),
  ]);
  const look = useMemo(
    () =>
      named.details.length
        ? taskLookup(withMonths({ events, tasks, medLogs: [] }, named.details).tasks, archive, events)
        : pageLook,
    [named.details, pageLook, events, tasks, archive],
  );
  const firstSealed = heads?.length ? monthSpan(heads[0].month).from : null;
  const all = useMemo(() => timeline({ events, entries, items: ITEMS, medLogs, meds, look }), [events, entries, medLogs, meds, look]);
  const shown = useMemo(() => {
    const matched = filterTimeline(all, kind, query);
    if (searching) return matched.slice(0, 300);
    const oldest = addLocalDays(until, -days);
    return matched.filter((i) => {
      const t = Date.parse(i.at);
      return t < until && t >= oldest;
    });
  }, [all, kind, query, searching, until, days]);
  const groups = useMemo(() => {
    const out: { day: number; items: TimelineItem[] }[] = [];
    for (const i of shown) {
      const d = startOfLocalDay(Date.parse(i.at));
      if (out.at(-1)?.day !== d) out.push({ day: d, items: [] });
      out.at(-1)!.items.push(i);
    }
    return out;
  }, [shown]);
  const older = !searching && (all.some((i) => Date.parse(i.at) < addLocalDays(until, -days)) || (firstSealed !== null && firstSealed < addLocalDays(until, -days)));

  return (
    <Card title="Timeline" hint="Newest first. Kept for good." className={s.timelineCard}>
      <div className={s.tools}>
        <label htmlFor="activity-search" className="visually-hidden">
          Search the timeline
        </label>
        <input id="activity-search" className={s.search} type="search" placeholder="Search, e.g. report, coffee, AI" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className={s.chips} role="group" aria-label="Show">
          {KINDS.map(([k, l]) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {groups.length ? (
        groups.map((g) => (
          <div key={g.day}>
            <div className={s.dayLabel}>
              {dayName(g.day, today)}
              {g.day >= addLocalDays(today, -1) ? ` · ${new Date(g.day).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}` : ""}
            </div>
            {g.items.map((i) => (
              <div key={i.id} className={s.row}>
                <span className={s.time}>{timeOf(i.at)}</span>
                <div className={s.what}>
                  <div className={s.line}>
                    <p>
                      {i.mode ? `${MODE_EMOJI[i.mode]} ` : ""}
                      {i.text}
                    </p>
                    {i.pill && <span className={`${s.pill} ${s[i.pill.tone]}`}>{i.pill.text}</span>}
                  </div>
                  {i.sub && <div className={s.sub}>{i.sub}</div>}
                </div>
              </div>
            ))}
          </div>
        ))
      ) : (
        <p className={s.empty}>{searching || kind !== "all" ? "Nothing matches." : "Nothing logged on these days."}</p>
      )}
      {older && (
        <Button size="sm" variant="secondary" onClick={() => setDays((d) => d + 7)}>
          Show earlier days
        </Button>
      )}
    </Card>
  );
}
