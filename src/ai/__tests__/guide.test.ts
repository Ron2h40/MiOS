import { describe, expect, it } from "vitest";
import { mockResult } from "../mock";
import { buildPrompt } from "../prompts";
import { parseResult } from "../validate";
import type { AiCall } from "../types";

const call = (question: string, extra: Partial<AiCall<"guide">["payload"]> = {}): AiCall<"guide"> => ({
  kind: "guide",
  context: { stage: "adult", now: "2026-12-01T20:00:00.000Z", timeZone: "America/Los_Angeles", notes: ["Often guesses times too low."] },
  payload: { question, page: "Calendar", history: [], ...extra },
});

describe("the MiOS guide", () => {
  it("knows MiOS and the page, but not what MiOS learned about the user", () => {
    const p = buildPrompt(call("How do I connect Google Calendar?"));
    expect(p.system).toContain("You only help people understand and use MiOS");
    expect(p.system).toContain("Google Calendar (Calendar page → Calendars card)");
    expect(p.system).toContain("Never plan, prioritize or decide the user's tasks");
    expect(p.user).toContain("on this page: Calendar");
    expect(`${p.system}${p.user}`).not.toContain("Often guesses times too low");
    // Works at adult stage: no stage rules mixed in.
    expect(p.system).not.toContain("teen stage, learning to work without AI");
  });

  it("keeps the conversation short", () => {
    const history = Array.from({ length: 10 }, (_, i) => ({ from: (i % 2 ? "guide" : "you") as "you" | "guide", text: `turn ${i} ${"x".repeat(900)}` }));
    const p = buildPrompt(call("And then?", { history }));
    expect(p.user).not.toContain("turn 3 ");
    expect(p.user).toContain("turn 9 ");
    expect(p.user.length).toBeLessThan(6 * 620 + 400);
  });

  it("accepts an answer and refuses an empty one", () => {
    expect(parseResult("guide", { answer: " Open Settings. " })).toEqual({ answer: "Open Settings." });
    expect(parseResult("guide", { answer: "" })).toBeNull();
    expect(parseResult("guide", "nope")).toBeNull();
  });

  it("the demo answer picks the matching MiOS fact", () => {
    expect(mockResult(call("How does the streak freeze work?")).answer).toContain("Streak freezes can save a missed day");
    expect(mockResult(call("hello")).answer).toContain("I can help with anything about using MiOS");
  });
});
