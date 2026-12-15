import { describe, expect, it } from "vitest";
import { conclusionNumbers, summarize, type PeriodSummary, type Task } from "@/core";
import { day, generate } from "@/core/__tests__/history-fixture";
import { mockResult } from "../mock";
import { buildPrompt } from "../prompts";
import { parseResult } from "../validate";
import type { AiCall } from "../types";

const h = generate();
const modes = new Map(h.tasks.map((t: Task) => [t.id, t.mode]));
const months = [8, 9, 10].reduce<PeriodSummary[]>(
  (out, m) => [...out, summarize({ from: day(2026, m, 1), to: day(2026, m + 1, 1), events: h.events, tasks: h.tasks, modeOf: (id) => modes.get(id), before: out })],
  [],
);

describe("a month's conclusion (history in chunks)", () => {
  const numbers = conclusionNumbers("2026-10", months[2], months[1]);
  const call: AiCall<"conclusion"> = {
    kind: "conclusion",
    // Notes the browser might still send: never used for a conclusion.
    context: { stage: "child", now: "2026-12-01T09:00:00.000Z", timeZone: "America/Los_Angeles", notes: ["Likes mornings for Essay draft"] },
    payload: numbers,
  };

  it("the numbers carry no task text, only counts, percentages and dates", () => {
    const text = JSON.stringify(numbers);
    for (const t of h.tasks) expect(text).not.toContain(t.title);
    expect(numbers.month).toBe("2026-10");
    expect(numbers.previousHabits).not.toBeNull();
    expect(numbers.totals.tasksDone).toBe(months[2].totals.tasksDone);
  });

  it("the prompt has the numbers, no learned notes and no stage rules, and asks for facts only", () => {
    const p = buildPrompt(call);
    expect(p.user).toContain('"month":"2026-10"');
    expect(p.user).toContain("never invent");
    expect(p.user + p.system).not.toContain("Essay draft");
    expect(p.system).not.toContain("child stage");
    expect(p.schema).toMatchObject({ required: ["conclusion"] });
  });

  it("keeps a usable answer, trims long text and drops an empty one", () => {
    expect(parseResult("conclusion", { conclusion: " They came back after 9 days away. " })).toEqual({ conclusion: "They came back after 9 days away." });
    expect(parseResult("conclusion", { conclusion: "x".repeat(900) })?.conclusion).toHaveLength(400);
    expect(parseResult("conclusion", { conclusion: "" })).toBeNull();
    expect(parseResult("conclusion", "nope")).toBeNull();
    expect(mockResult(call).conclusion).toMatch(/Demo/);
  });

});
