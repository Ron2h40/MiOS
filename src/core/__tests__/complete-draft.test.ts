import { describe, expect, it } from "vitest";
import { completeDraft, type ProtectedBlock } from "@/core";

const at = (h: number, m = 0) => new Date(2026, 11, 1, h, m).toISOString();
const ms = (h: number, m = 0) => new Date(2026, 11, 1, h, m).getTime();
const clock = (iso: string) => {
  const d = new Date(iso);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const tasks = [
  { id: "a", estimateMinutes: 60 },
  { id: "b", estimateMinutes: 30 },
  { id: "c" },
  { id: "d", estimateMinutes: 20 },
];
const opts = { now: ms(11, 2), blocks: [] as ProtectedBlock[], busy: [], defaultMinutes: 30 };

describe("completing a draft schedule", () => {
  it("keeps the AI's slots and places every task it left out, after them, in order", () => {
    const out = completeDraft([{ taskId: "a", start: at(11, 30) }, { taskId: "b", start: at(12, 35) }], tasks, opts);
    expect(out.map((s) => [s.taskId, clock(s.start), !!s.filled])).toEqual([
      ["a", "11:30", false],
      ["b", "12:35", false],
      ["c", "13:10", true],
      ["d", "13:45", true],
    ]);
  });

  it("with no draft at all, fills from now, on 5-minute marks", () => {
    const out = completeDraft([], tasks, opts);
    expect(out.map((s) => clock(s.start))).toEqual(["11:05", "12:10", "12:45", "13:20"]);
    expect(out.every((s) => s.filled)).toBe(true);
  });

  it("goes around protected time and busy calendar time", () => {
    const blocks: ProtectedBlock[] = [{ id: "lunch", label: "Lunch", start: "12:00", end: "13:00", days: [] }];
    const busy = [{ id: "m", label: "Meeting", start: at(13, 0), end: at(14, 0) }];
    const out = completeDraft([], [{ id: "a", estimateMinutes: 60 }, { id: "b", estimateMinutes: 30 }], { ...opts, blocks, busy });
    // 11:05–12:05 would run into lunch, so A waits until after the meeting; B fits before lunch.
    expect(out.map((s) => [s.taskId, clock(s.start)])).toEqual([
      ["a", "14:00"],
      ["b", "11:05"],
    ]);
  });

  it("leaves out a task that can't fit before midnight", () => {
    const late = completeDraft([], [{ id: "a", estimateMinutes: 90 }, { id: "b", estimateMinutes: 20 }], { ...opts, now: ms(22, 50) });
    expect(late.map((s) => s.taskId)).toEqual(["b"]);
  });

  it("never overlaps the draft's own slots", () => {
    const out = completeDraft([{ taskId: "b", start: at(11, 5) }], [{ id: "a", estimateMinutes: 60 }, { id: "b", estimateMinutes: 30 }], opts);
    const a = out.find((s) => s.taskId === "a")!;
    expect(clock(a.start)).toBe("11:40");
  });
});
