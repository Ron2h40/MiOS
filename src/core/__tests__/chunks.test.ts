import { describe, expect, it } from "vitest";
import { buildChunk, chunkHead, isSealedTask, monthKey, monthsBetween, monthSpan, pickMonth, withMonths } from "../chunks";
import type { MiosEvent } from "../events";
import type { MedLog } from "../meds";
import { summarize } from "../summary";
import { makeTask } from "./fixtures";
import { day, generate, iso } from "./history-fixture";

const log = (id: string, d: string): MedLog => ({ id, medId: "m", day: d, at: `${d}T09:00:00.000Z`, status: "taken" });

describe("months", () => {
  it("names, spans and ranges of local months", () => {
    expect(monthKey(day(2026, 8, 31, 23, 59))).toBe("2026-08");
    expect(monthSpan("2026-12")).toEqual({ from: day(2026, 12, 1), to: day(2027, 1, 1) });
    expect(monthsBetween(day(2026, 11, 20), day(2027, 2, 3))).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
    expect(monthsBetween(day(2026, 11, 20), day(2026, 12, 1))).toEqual(["2026-11"]);
  });
});

describe("a sealed month's chunk", () => {
  const h = generate();
  const medLogs = [log("a", "2026-08-31"), log("b", "2026-09-01")];
  const details = pickMonth("2026-08", { events: h.events, tasks: [...h.tasks, makeTask({ state: "ready" })], medLogs });

  it("holds the month's events, the tasks finished in it and its medicine logs, unchanged", () => {
    expect(details.events.length).toBe(h.events.filter((e) => e.at >= iso(day(2026, 8, 1)) && e.at < iso(day(2026, 9, 1))).length);
    expect(details.events.every((e) => monthKey(Date.parse(e.at)) === "2026-08")).toBe(true);
    expect(details.tasks.every((t) => t.state === "done" && monthKey(Date.parse(t.completedAt!)) === "2026-08")).toBe(true);
    expect(details.tasks.length).toBeGreaterThan(10);
    expect(details.medLogs.map((l) => l.id)).toEqual(["a"]);
    expect(details.tasks[0]).toBe(h.tasks.find((t) => t.id === details.tasks[0].id));
  });

  it("its head is the summary and the counts, without the details", () => {
    const summary = summarize({ from: day(2026, 8, 1), to: day(2026, 9, 1), events: h.events, tasks: h.tasks, modeOf: () => "work" });
    const chunk = buildChunk("2026-08", 1, details, summary);
    expect(chunk.id).toBe("2026-08-1");
    expect(chunkHead(chunk)).toEqual({ id: "2026-08-1", month: "2026-08", seq: 1, summary, counts: { events: details.events.length, tasks: details.tasks.length, medLogs: 1 } });
    // Saved as JSON text and read back, it's the same.
    expect(JSON.parse(JSON.stringify(chunk.details))).toEqual(details);
  });

  it("opening it adds its items to the recent ones, in time order, each once", () => {
    const recent = { events: h.events.filter((e) => e.at >= iso(day(2026, 9, 1))), tasks: h.tasks.filter((t) => t.completedAt! >= iso(day(2026, 9, 1))), medLogs: [medLogs[1]] };
    const merged = withMonths(recent, [details]);
    expect(merged.events.length).toBe(recent.events.length + details.events.length);
    expect(merged.events.map((e) => e.at)).toEqual([...merged.events.map((e) => e.at)].sort());
    expect(merged.medLogs.map((l) => l.id).sort()).toEqual(["a", "b"]);
    // Something both still in place and in the chunk (before it's moved out) counts once.
    const both = withMonths({ events: h.events, tasks: h.tasks, medLogs }, [details]);
    expect(both.events).toHaveLength(h.events.length);
    expect(both.tasks).toHaveLength(h.tasks.length);
    expect(both.medLogs).toHaveLength(2);
    // Nothing opened: the same data back.
    expect(withMonths(recent, [])).toBe(recent);
  });

  it("two identical events in one month (two quick decisions) both stay", () => {
    const e: MiosEvent = { type: "decision_made", at: iso(day(2026, 8, 3, 9)), stage: "teen", usedAi: false, feature: "order" };
    const month = pickMonth("2026-08", { events: [e, { ...e }], tasks: [], medLogs: [] });
    expect(withMonths({ events: [], tasks: [], medLogs: [] }, [month]).events).toHaveLength(2);
    // One of them still in place: the chunk adds the other.
    expect(withMonths({ events: [e], tasks: [], medLogs: [] }, [month]).events).toHaveLength(2);
  });
});

describe("read-only once sealed", () => {
  it("a task finished before the recent part started", () => {
    const through = day(2026, 11, 1);
    expect(isSealedTask(makeTask({ state: "done", completedAt: iso(day(2026, 10, 31, 23)) }), through)).toBe(true);
    expect(isSealedTask(makeTask({ state: "done", completedAt: iso(day(2026, 11, 1, 0, 1)) }), through)).toBe(false);
    expect(isSealedTask(makeTask({ state: "ready" }), through)).toBe(false);
    expect(isSealedTask(makeTask({ state: "done", completedAt: iso(day(2026, 10, 2)) }), null)).toBe(false);
  });
});
