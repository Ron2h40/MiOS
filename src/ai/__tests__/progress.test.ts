import { describe, expect, it } from "vitest";
import type { ProgressNumbers } from "@/core";
import { mockResult } from "../mock";
import { buildPrompt } from "../prompts";
import { parseProgress, parseResult } from "../validate";
import type { AiCall } from "../types";

const numbers: ProgressNumbers = {
  stage: "teen",
  weeks: [
    { weeksAgo: 0, tasksDone: 12, ownDecisionPct: 85, aiUses: 4, thoughtFirstPct: 90, onTimePct: 80, closeGuessPct: 75 },
    { weeksAgo: 1, tasksDone: 9, ownDecisionPct: 70, aiUses: 7, thoughtFirstPct: 60, onTimePct: 75, closeGuessPct: 50 },
    { weeksAgo: 2, tasksDone: 0, ownDecisionPct: null, aiUses: 0, thoughtFirstPct: null, onTimePct: null, closeGuessPct: null },
    { weeksAgo: 3, tasksDone: 3, ownDecisionPct: 50, aiUses: 2, thoughtFirstPct: null, onTimePct: 100, closeGuessPct: null },
  ],
  modes: [
    { mode: "work", minutes: 600, guessRatio: 1.1 },
    { mode: "daily-life", minutes: 200, guessRatio: null },
    { mode: "chores", minutes: 90, guessRatio: 2 },
  ],
  streakDays: 6,
  meds: { onTime: 6, late: 1, dismissed: 0 },
  averageSleep: 7.1,
};

const call: AiCall<"progress"> = {
  kind: "progress",
  context: { stage: "teen", now: "2026-11-30T20:00:00.000Z", timeZone: "America/Los_Angeles", notes: [] },
  payload: numbers,
};

describe("progress note", () => {
  it("the prompt carries only the numbers and asks for facts with one tip", () => {
    const p = buildPrompt(call);
    expect(p.user).toContain('"ownDecisionPct":85');
    expect(p.user).toContain("never invent");
    expect(p.schema).toMatchObject({ required: ["headline", "body", "tip"] });
  });

  it("keeps a usable answer and trims long text", () => {
    expect(parseProgress({ headline: "Good week.", body: "You made 85% of decisions yourself.", tip: "Guess longer for chores." })).toEqual({
      headline: "Good week.",
      body: "You made 85% of decisions yourself.",
      tip: "Guess longer for chores.",
    });
    expect(parseProgress({ headline: "x".repeat(500), body: "y" })?.headline).toHaveLength(160);
    expect(parseResult("progress", { headline: "", body: "y" })).toBeNull();
    expect(parseResult("progress", "nope")).toBeNull();
  });

  it("the demo answer is written from the numbers, and says it's a demo", () => {
    const r = mockResult(call);
    expect(r.headline).toBe("You're making more of your own decisions.");
    expect(r.body).toContain("85% of your decisions were your own, against 70% the week before.");
    expect(r.tip).toContain("Demo answer");
  });
});
