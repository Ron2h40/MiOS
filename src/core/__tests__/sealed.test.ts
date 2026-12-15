import { describe, expect, it } from "vitest";
import type { MiosEvent } from "../events";
import { computeStreak, dayKey, dueRewards, periodStats, recordsOn, streakWith } from "../rewards";
import { allTimeStats, gateWith, recentEvents, sealCutoff, sealedFromData, sealMonths, type SealedHistory } from "../sealed";
import { evaluateGate, stageEnteredAt } from "../stages";
import { guessAccuracy } from "../timeGuess";
import type { Stage } from "../types";
import { day, generate, iso } from "./history-fixture";

const h = generate();
const STARTED = iso(day(2026, 8, 1));

/** The history as it stood at `now`, and the same split into sealed months and recent events. */
const at = (now: number) => {
  const events = h.events.filter((e) => Date.parse(e.at) <= now);
  const tasks = h.tasks.filter((t) => Date.parse(t.completedAt!) <= now);
  const sealed = sealMonths({ events, tasks, now });
  return { events, tasks, sealed, recent: recentEvents(events, sealed) };
};
const stageAt = (events: readonly MiosEvent[]): Stage => events.findLast((e) => e.type === "stage_changed")?.to ?? "child";

// From "nothing sealed yet" to months after the last activity.
const NOWS = [
  day(2026, 9, 29, 20),
  day(2026, 10, 1, 9),
  day(2026, 10, 15, 21),
  day(2026, 10, 31, 8),
  day(2026, 11, 1, 12),
  day(2026, 11, 15, 18),
  day(2026, 12, 20, 12),
  day(2027, 1, 5, 12),
];

describe("when a month is sealed", () => {
  it("once it ended more than 30 days ago", () => {
    expect(new Date(sealCutoff(day(2026, 12, 14, 12))).getMonth()).toBe(10); // November is still recent
    expect(new Date(sealCutoff(day(2026, 12, 30, 23))).getMonth()).toBe(10);
    expect(new Date(sealCutoff(day(2026, 12, 31, 0, 1))).getMonth()).toBe(11); // November is sealed on December 31
    expect(sealCutoff(day(2027, 3, 3, 12))).toBe(day(2027, 2, 1)); // January ended 31 days before
  });

  it("nothing is sealed until a whole month is old enough", () => {
    expect(at(day(2026, 9, 29, 20)).sealed).toBeNull();
    expect(at(day(2026, 9, 30, 23)).sealed).toBeNull();
    // August is sealed on October 1 (30 days after it ended).
    const { sealed } = at(day(2026, 10, 1, 9));
    expect(sealed!.months.map((m) => m.from)).toEqual(["2026-08-01"]);
  });
});

describe("sealed months plus recent events give the same answers as the full history", () => {
  for (const now of NOWS) {
    describe(`on ${dayKey(now)}`, () => {
      const { events, tasks, sealed, recent } = at(now);

      it("streak, including the days a freeze saved in the last two weeks", () => {
        const full = computeStreak(events, now);
        const split = streakWith(recent, now, sealed);
        const lastTwoWeeks = (days: string[]) => days.filter((d) => d > dayKey(now - 15 * 86_400_000));
        expect({ ...split, frozenDays: lastTwoWeeks(split.frozenDays) }).toEqual({ ...full, frozenDays: lastTwoWeeks(full.frozenDays) });
      });

      it("the stage-up check", () => {
        const stage = stageAt(events);
        const entered = stageEnteredAt(events, stage, STARTED);
        const full = { entered, ...evaluateGate(events, stage, entered, iso(now)) };
        expect(gateWith(recent, stage, STARTED, iso(now), sealed)).toEqual(full);
      });

      it("personal records, stage-up celebrations and streak marks", () => {
        for (let d = 0; d < 20; d++) {
          const t = now - d * 86_400_000;
          if (sealed && t < sealed.through) break;
          expect(recordsOn(recent, dayKey(t), sealed)).toEqual(recordsOn(events, dayKey(t)));
        }
        expect(dueRewards(recent, now, {}, sealed)).toEqual(dueRewards(events, now, {}));
      });

      it("week and month stats for a stats drop, this period and the one before", () => {
        const month = (n: number) => new Date(new Date(now).getFullYear(), new Date(now).getMonth() + n, 1).getTime();
        for (const [from, to] of [
          [month(-1), month(0)],
          [month(-2), month(-1)],
          [month(-3), month(-2)],
          [now - 14 * 86_400_000, now],
        ])
          expect(periodStats(recent, from, to, sealed)).toEqual(periodStats(events, from, to));
      });

      it("guess accuracy", () => {
        const full = guessAccuracy(tasks);
        const split = guessAccuracy(tasks, 5, sealed);
        expect(split.count).toBe(full.samples.length);
        expect(split.meanErrorPct!).toBeCloseTo(full.meanErrorPct!, 1);
        expect(split.recentErrorPct!).toBeCloseTo(full.recentErrorPct!, 1);
        expect(split.medianRatio!).toBeCloseTo(full.medianRatio!, 2);
        // What the screen shows is the same.
        expect(Math.round(split.meanErrorPct!)).toBe(Math.round(full.meanErrorPct!));
      });

      it("all-time numbers", () => {
        expect(allTimeStats(recent, sealed)).toEqual(allTimeStats(events, null));
      });
    });
  }

  it("the stage-up check when there's data from before MiOS was first used (imported)", () => {
    const now = day(2026, 11, 15, 18);
    const events = h.events.filter((e) => Date.parse(e.at) <= now);
    for (const startedAt of [iso(day(2026, 9, 20, 12)), iso(day(2026, 11, 10, 12))]) {
      const sealed = sealMonths({ events, tasks: h.tasks, startedAt, now });
      const entered = stageEnteredAt(events, "teen", startedAt);
      expect(gateWith(recentEvents(events, sealed), "teen", startedAt, iso(now), sealed)).toEqual({ entered, ...evaluateGate(events, "teen", entered, iso(now)) });
      const before = { ...evaluateGate(events, "child", startedAt, iso(now)) };
      const split = gateWith(recentEvents(events, sealed), "child", startedAt, iso(now), sealed);
      expect(split.signals).toEqual(before.signals);
    }
  });

  it("the stage-up check after moving back a stage in the recent part", () => {
    const now = day(2026, 11, 15, 18);
    const back: MiosEvent = { type: "stage_changed", at: iso(day(2026, 11, 3, 9)), stage: "teen", from: "teen", to: "child", reason: "manual" };
    const events = [...h.events.filter((e) => Date.parse(e.at) <= now && e.at < back.at), back, ...h.events.filter((e) => e.at > back.at && Date.parse(e.at) <= now).map((e) => ({ ...e, stage: "child" as Stage }))];
    const sealed = sealMonths({ events, tasks: h.tasks, now });
    const entered = stageEnteredAt(events, "child", STARTED);
    expect(gateWith(recentEvents(events, sealed), "child", STARTED, iso(now), sealed)).toEqual({ entered, ...evaluateGate(events, "child", entered, iso(now)) });
  });
});

describe("building sealed months from the data in place", () => {
  const now = day(2026, 11, 15, 18);

  it("isn't redone while old data stays the same", () => {
    const first = sealedFromData({ events: h.events, tasks: h.tasks, now });
    // A new event today doesn't touch sealed months.
    const today: MiosEvent = { type: "decision_made", at: iso(now), stage: "teen", usedAi: false, feature: "order" };
    expect(sealedFromData({ events: [...h.events, today], tasks: h.tasks, now })).toBe(first);
  });

  it("is redone when old data changes", () => {
    const first = sealedFromData({ events: h.events, tasks: h.tasks, now }) as SealedHistory;
    const old = h.tasks.find((t) => t.estimateMinutes && Date.parse(t.completedAt!) < day(2026, 9, 1))!;
    const fixed = h.tasks.map((t) => (t === old ? { ...t, actualMinutes: t.actualMinutes + 30 } : t));
    const again = sealedFromData({ events: h.events, tasks: fixed, now }) as SealedHistory;
    expect(again).not.toBe(first);
    expect(again.all.guessErrorSum).not.toBe(first.all.guessErrorSum);
  });

  it("is quick for a year of heavy use, and quicker when nothing old changed", () => {
    // A year: the four generated months, shifted back three times.
    const shift = (t: string, months: number) => {
      const d = new Date(t);
      d.setMonth(d.getMonth() - months);
      return d.toISOString();
    };
    const events = [9, 6, 3, 0].flatMap((m) => h.events.map((e) => ({ ...e, at: shift(e.at, m) }) as MiosEvent));
    const tasks = [9, 6, 3, 0].flatMap((m) => h.tasks.map((t) => ({ ...t, id: `${t.id}-${m}`, completedAt: shift(t.completedAt!, m) })));
    const t0 = performance.now();
    sealedFromData({ events, tasks, now });
    const cold = performance.now() - t0;
    const t1 = performance.now();
    sealedFromData({ events, tasks, now });
    const warm = performance.now() - t1;
    expect(events.length).toBeGreaterThan(3_000);
    expect(cold).toBeLessThan(2_000);
    expect(warm).toBeLessThan(100);
  });
});
