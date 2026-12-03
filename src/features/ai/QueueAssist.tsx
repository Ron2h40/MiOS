"use client";

import { useEffect, useRef, useState } from "react";
import { findProtectedConflicts, layoutSchedule, MINUTE_MS, type Task } from "@/core";
import type { PriorityResult, ScheduleResult } from "@/ai/types";
import { callAi, toAiTask } from "@/state/ai";
import { useBusy } from "@/state/hooks";
import { useMios } from "@/state/store";
import { formatTime } from "@/ui/format";
import { Button } from "@/ui/primitives";
import { AiCard, AiHelpButton, type AiStatus } from "./AiHelp";
import s from "./ai.module.css";

/** A time as local "HH:MM". */
const toHHMM = (iso: string): string => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** Today's date at a local "HH:MM", as ISO. */
const todayAt = (hhmm: string): string => {
  const [h, m] = hhmm.split(":").map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};

/** A task's start time before this draft, when it differs from the draft's ("" = none to show). */
const earlierPlan = (scheduledStart: string | undefined, hhmm: string): string => {
  if (!scheduledStart) return "";
  const at = Date.parse(scheduledStart);
  if (/^\d\d:\d\d$/.test(hhmm) && Math.abs(at - Date.parse(todayAt(hhmm))) < MINUTE_MS) return "";
  return `Was planned for ${formatTime(scheduledStart)}${at < Date.now() ? " (already past)" : ""}`;
};

export type QueueAiFeature = "order" | "schedule";

/**
 * B1 priority help and B2 scheduling help for the Ready queue: the requests
 * and what the user decides. `autoStart` asks right away (the phone opens a
 * window per feature, already asking).
 */
export function useQueueAi(queue: Task[], autoStart?: QueueAiFeature) {
  const tasks = useMios((st) => st.tasks);
  const settings = useMios((st) => st.settings);
  const busy = useBusy();
  const resolveAiOrder = useMios((st) => st.resolveAiOrder);
  const resolveAiSchedule = useMios((st) => st.resolveAiSchedule);

  const [order, setOrder] = useState<AiStatus<PriorityResult>>({ state: autoStart === "order" ? "loading" : "idle" });
  const [plan, setPlan] = useState<AiStatus<ScheduleResult>>({ state: autoStart === "schedule" ? "loading" : "idle" });
  const [times, setTimes] = useState<Record<string, string>>({});
  /** The draft's rows in the AI's order, with the times MiOS worked out ("" = no room left today). */
  const [rows, setRows] = useState<{ taskId: string; start: string }[]>([]);

  const byId = new Map(tasks.map((t) => [t.id, t]));
  const aiTasks = queue.slice(0, 20).map((t) => toAiTask(t, byId));

  const requestOrder = () => callAi("priority", { tasks: aiTasks });
  const requestPlan = () =>
    callAi("schedule", {
      tasks: aiTasks,
      protectedBlocks: settings.protectedBlocks,
      defaultEstimateMinutes: settings.defaultEstimateMinutes,
    });
  type OrderReply = Awaited<ReturnType<typeof requestOrder>>;
  type PlanReply = Awaited<ReturnType<typeof requestPlan>>;
  const showOrder = (r: OrderReply) => setOrder(r.ok ? { state: "done", result: r.result } : { state: "error", error: r.error });
  const showPlan = (r: PlanReply) => {
    if (!r.ok) {
      setPlan({ state: "error", error: r.error });
      return;
    }
    // The AI chose the order; MiOS works out the times, so every one is valid.
    const inQueue = new Map(queue.slice(0, 20).map((t) => [t.id, t]));
    const ordered = r.result.order.map((id) => inQueue.get(id)).filter((t): t is Task => !!t);
    const laid = layoutSchedule(ordered, { now: Date.now(), blocks: settings.protectedBlocks, busy, defaultMinutes: settings.defaultEstimateMinutes });
    const next = laid.map((x) => ({ taskId: x.taskId, start: x.start ? toHHMM(x.start) : "" }));
    setRows(next);
    setTimes(Object.fromEntries(next.map((x) => [x.taskId, x.start])));
    setPlan({ state: "done", result: r.result });
  };

  // Once per window, even when React runs effects twice in development.
  const started = useRef(false);
  useEffect(() => {
    if (!autoStart || started.current) return;
    started.current = true;
    if (autoStart === "order") requestOrder().then((r) => showOrder(r));
    else requestPlan().then((r) => showPlan(r));
    // Only on opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const askOrder = () => {
    setPlan({ state: "idle" });
    setOrder({ state: "loading" });
    void requestOrder().then(showOrder);
  };

  const askPlan = () => {
    setOrder({ state: "idle" });
    setPlan({ state: "loading" });
    void requestPlan().then(showPlan);
  };

  const finishOrder = (outcome: "accepted" | "overridden") => {
    if (order.state === "done") resolveAiOrder(order.result.order, outcome);
    setOrder({ state: "idle" });
  };

  /** The task would end after its deadline at this start time. */
  const endsLate = (taskId: string, hhmm: string): boolean => {
    const t = byId.get(taskId);
    if (!t?.deadline || !/^\d\d:\d\d$/.test(hhmm)) return false;
    const end = Date.parse(todayAt(hhmm)) + (t.estimateMinutes ?? settings.defaultEstimateMinutes) * MINUTE_MS;
    return end > Date.parse(t.deadline);
  };

  /** A slot the referee would refuse (protected time) or that's already past. */
  const slotProblem = (taskId: string, hhmm: string): string | null => {
    if (!/^\d\d:\d\d$/.test(hhmm)) return "Pick a time";
    const iso = todayAt(hhmm);
    if (new Date(iso).getTime() < Date.now() - 60_000) return "Already past";
    const t = byId.get(taskId);
    const conflict = findProtectedConflicts(iso, t?.estimateMinutes ?? settings.defaultEstimateMinutes, settings.protectedBlocks, busy)[0];
    return conflict ? `In ${conflict.label}` : null;
  };

  const finishPlan = (apply: boolean) => {
    if (plan.state !== "done") return;
    if (!apply) {
      resolveAiSchedule([], "overridden");
    } else {
      const edited = rows.some((x) => times[x.taskId] !== x.start);
      const starts = Object.entries(times)
        .filter(([id, hhmm]) => !slotProblem(id, hhmm))
        .map(([taskId, hhmm]) => ({ taskId, start: todayAt(hhmm) }));
      resolveAiSchedule(starts, edited ? "overridden" : "accepted");
    }
    setPlan({ state: "idle" });
  };

  return { byId, order, plan, rows, times, setTimes, askOrder, askPlan, finishOrder, finishPlan, slotProblem, endsLate };
}

export type QueueAi = ReturnType<typeof useQueueAi>;

/** B1 and B2 on the desktop: two buttons above the queue, answers in place. */
export function QueueAssist({ queue }: { queue: Task[] }) {
  const ai = useQueueAi(queue);
  if (!queue.length) return null;

  return (
    <>
      <div className={s.actions}>
        <AiHelpButton feature="priority" label="Suggest an order" onHelp={ai.askOrder} disabled={queue.length < 2} />
        <AiHelpButton feature="schedule" label="Draft today's schedule" onHelp={ai.askPlan} />
      </div>
      <OrderAnswer ai={ai} onClose={() => ai.finishOrder("overridden")} />
      <ScheduleAnswer ai={ai} onClose={() => ai.finishPlan(false)} />
    </>
  );
}

/** The suggested order, to use or to keep your own. `onClose` adds a Close button. */
export function OrderAnswer({ ai, onClose, onDecided }: { ai: QueueAi; onClose?: () => void; onDecided?: () => void }) {
  const { order, byId } = ai;
  const decide = (outcome: "accepted" | "overridden") => {
    ai.finishOrder(outcome);
    onDecided?.();
  };
  return (
    <AiCard
      title="Suggested order"
      status={order}
      why={order.state === "done" ? order.result.why : undefined}
      onClose={onClose}
      actions={
        <>
          <Button size="sm" variant="primary" onClick={() => decide("accepted")}>
            Use this order
          </Button>
          <Button size="sm" onClick={() => decide("overridden")}>
            Keep my order
          </Button>
        </>
      }
    >
      {order.state === "done" && (
        <ol className={s.list}>
          {order.result.order.map((id, i) => (
            <li key={id} className={s.item}>
              <span className={s.num}>{i + 1}</span>
              <span>
                {byId.get(id)?.title ?? "Unknown task"}
                {order.result.reasons.find((r) => r.taskId === id) && (
                  <span className={s.sub}>{order.result.reasons.find((r) => r.taskId === id)!.why}</span>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </AiCard>
  );
}

/** The draft schedule for today: the AI's order, MiOS's times, every time editable before it's used. */
export function ScheduleAnswer({ ai, onClose, onDecided }: { ai: QueueAi; onClose?: () => void; onDecided?: () => void }) {
  const { plan, rows, times, setTimes, byId, slotProblem, endsLate } = ai;
  const decide = (apply: boolean) => {
    ai.finishPlan(apply);
    onDecided?.();
  };
  const reasons = new Map(plan.state === "done" ? plan.result.reasons.map((r) => [r.taskId, r.why]) : []);
  const placed = rows.filter((x) => x.start).length;
  return (
    <AiCard
      title="Draft schedule for today"
      status={plan}
      why={plan.state === "done" ? plan.result.why : undefined}
      onClose={onClose}
      actions={
        plan.state === "done" && !placed ? (
          <Button size="sm" onClick={() => decide(false)}>
            OK
          </Button>
        ) : (
          <>
            <Button size="sm" variant="primary" onClick={() => decide(true)}>
              Use this schedule
            </Button>
            <Button size="sm" onClick={() => decide(false)}>
              Keep my plan
            </Button>
          </>
        )
      }
    >
      {plan.state === "done" && (
        <>
          <p className={s.lead}>
            {placed
              ? "The AI suggested the order; MiOS worked out the times around your protected and busy time. Edit any time before you use it. Using it sets these start times and puts your queue in this order."
              : "There's no free time left today for these tasks. Pick a time for any you still want to do, or keep your plan."}
          </p>
          <ol className={s.list}>
            {rows.map((x) => {
              const hhmm = times[x.taskId] ?? "";
              const problem = slotProblem(x.taskId, hhmm);
              const task = byId.get(x.taskId);
              const late = !problem && endsLate(x.taskId, hhmm);
              return (
                <li key={x.taskId} className={`${s.item} ${problem || late ? s.warnItem : ""}`}>
                  <span className={s.num} aria-hidden>
                    ◷
                  </span>
                  <span>
                    {task?.title ?? "Unknown task"}
                    {problem && !hhmm ? (
                      <span className={s.sub}>No free time left today. Pick a time to include it.</span>
                    ) : (
                      problem && <span className={s.sub}>{problem}: won&apos;t be applied</span>
                    )}
                    {late && task?.deadline && <span className={s.sub}>Would end after its deadline ({formatTime(task.deadline)})</span>}
                    {reasons.get(x.taskId) && <span className={s.sub}>{reasons.get(x.taskId)}</span>}
                    {/* The task's start time before this draft (set by hand or by an earlier draft), not the time now. */}
                    {!problem && earlierPlan(task?.scheduledStart, hhmm) && <span className={s.sub}>{earlierPlan(task?.scheduledStart, hhmm)}</span>}
                  </span>
                  <input
                    type="time"
                    className={s.timeInput}
                    aria-label={`Start time for ${task?.title}`}
                    value={hhmm}
                    onChange={(e) => setTimes((t) => ({ ...t, [x.taskId]: e.target.value }))}
                  />
                </li>
              );
            })}
          </ol>
        </>
      )}
    </AiCard>
  );
}
