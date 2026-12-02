import { describe, expect, it } from "vitest";
import { layoutSchedule, type ProtectedBlock } from "@/core";

const at = (h: number, m = 0) => new Date(2026, 11, 1, h, m).toISOString();
const ms = (h: number, m = 0) => new Date(2026, 11, 1, h, m).getTime();
const clock = (iso?: string) => {
  if (!iso) return null;
  const d = new Date(iso);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const opts = { now: ms(11, 2), blocks: [] as ProtectedBlock[], busy: [], defaultMinutes: 30 };
const rows = (out: ReturnType<typeof layoutSchedule>) => out.map((s) => [s.taskId, clock(s.start), !!s.late]);

describe("laying out a draft schedule", () => {
  it("keeps the given order, back to back from the next 5-minute mark, each as long as its guess", () => {
    const out = layoutSchedule([{ id: "a", estimateMinutes: 60 }, { id: "b" }, { id: "c", estimateMinutes: 20 }], opts);
    expect(rows(out)).toEqual([
      ["a", "11:05", false],
      ["b", "12:10", false],
      ["c", "12:45", false],
    ]);
    expect(clock(out[0].end)).toBe("12:05");
  });

  it("goes around protected time and busy calendar time", () => {
    const blocks: ProtectedBlock[] = [{ id: "lunch", label: "Lunch", start: "12:00", end: "13:00", days: [] }];
    const busy = [{ id: "m", label: "Meeting", start: at(13, 0), end: at(14, 0) }];
    const out = layoutSchedule([{ id: "a", estimateMinutes: 30 }, { id: "b", estimateMinutes: 60 }], { ...opts, blocks, busy });
    // A fits before lunch; B can't run into lunch, and the meeting follows it, so it starts at 2.
    expect(rows(out)).toEqual([
      ["a", "11:05", false],
      ["b", "14:00", false],
    ]);
  });

  it("marks a task that would end after its deadline", () => {
    const out = layoutSchedule(
      [
        { id: "a", estimateMinutes: 120, deadline: at(17) },
        { id: "b", estimateMinutes: 60, deadline: at(13) },
      ],
      opts,
    );
    expect(rows(out)).toEqual([
      ["a", "11:05", false],
      ["b", "13:10", true],
    ]);
  });

  it("a task with no room left gets no time, and a shorter one after it can still fit", () => {
    const out = layoutSchedule([{ id: "long", estimateMinutes: 120 }, { id: "short", estimateMinutes: 20 }], { ...opts, now: ms(22, 30) });
    expect(rows(out)).toEqual([
      ["long", null, false],
      ["short", "22:30", false],
    ]);
  });

  it("an overnight protected block that runs to midnight leaves no room after it starts", () => {
    const blocks: ProtectedBlock[] = [{ id: "sleep", label: "Sleep", start: "22:00", end: "07:00", days: [] }];
    const out = layoutSchedule([{ id: "a", estimateMinutes: 60 }, { id: "b", estimateMinutes: 30 }], { ...opts, now: ms(20, 30), blocks });
    expect(rows(out)).toEqual([
      ["a", "20:30", false],
      ["b", null, false],
    ]);
  });

  it("the same input always gives the same times", () => {
    const tasks = [{ id: "a", estimateMinutes: 45 }, { id: "b", estimateMinutes: 15 }];
    expect(layoutSchedule(tasks, opts)).toEqual(layoutSchedule(tasks, opts));
  });
});
