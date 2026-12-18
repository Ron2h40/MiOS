import { describe, expect, it } from "vitest";
import { estimateExamples, modeHabits, titleWords, withoutMedNames } from "../estimateInput";
import type { Task } from "../types";
import { makeTask } from "./fixtures";

const done = (id: string, over: Partial<Task>, day: number): Task =>
  makeTask({ id, state: "done", estimateMinutes: 30, actualMinutes: 30, completedAt: `2026-11-${String(day).padStart(2, "0")}T10:00:00.000Z`, ...over });

describe("what the AI time estimate learns from", () => {
  const past = [
    done("old-report", { title: "Write the weekly report", mode: "work", estimateMinutes: 30, actualMinutes: 55 }, 2),
    done("dishes", { title: "Wash the dishes", mode: "chores", estimateMinutes: 15, actualMinutes: 20 }, 20),
    done("budget", { title: "Fix the budget sheet", mode: "work", estimateMinutes: 40, actualMinutes: 50 }, 18),
    done("monthly", { title: "Write the monthly report", mode: "work", estimateMinutes: 60, actualMinutes: 90 }, 5),
    done("walk-1", { title: "Evening walk", mode: "daily-life", repeat: { seriesId: "walks", day: "2026-11-10" } }, 10),
    makeTask({ id: "open", title: "Write the weekly report", mode: "work", state: "ready" }),
  ];

  it("puts the same task first, then similar titles, then the same mode, then the rest", () => {
    const got = estimateExamples({ id: "new", title: "write the weekly  report", mode: "work" }, past);
    expect(got.map((x) => [x.title, x.match])).toEqual([
      ["Write the weekly report", "same task"],
      ["Write the monthly report", "similar"],
      ["Fix the budget sheet", "same mode"],
      ["Wash the dishes", "recent"],
      ["Evening walk", "recent"],
    ]);
    expect(got[0]).toMatchObject({ estimate: 30, actual: 55 });
  });

  it("counts an earlier day of a repeating task as the same task, whatever its title", () => {
    const got = estimateExamples({ id: "walk-2", title: "Walk", mode: "daily-life", repeat: { seriesId: "walks", day: "2026-11-11" } }, past);
    expect(got[0]).toMatchObject({ title: "Evening walk", match: "same task" });
  });

  it("matches Chinese titles too", () => {
    expect(titleWords("写周报")).toEqual(new Set(["写周", "周报"]));
    expect(titleWords("Reply to the email")).toEqual(new Set(["reply", "email"]));
    const got = estimateExamples({ id: "n", title: "写月报", mode: "work" }, [done("a", { title: "交周报", mode: "chores" }, 3), done("b", { title: "写月度总结", mode: "chores" }, 4)]);
    expect(got[0]).toMatchObject({ title: "写月度总结", match: "similar" });
  });

  it("brings look-back answers on similar tasks, without the user's medicine names", () => {
    const reviewed = done(
      "r",
      {
        title: "Write the weekly report",
        mode: "work",
        review: { at: "2026-11-02T11:00:00.000Z", ai: false, answers: [{ question: "What took longer?", answer: "Waiting for Vitamin D to kick in" }, { question: "Skipped?", answer: " " }] },
      },
      2,
    );
    const got = estimateExamples({ id: "n", title: "Write the weekly report", mode: "work" }, [reviewed], ["vitamin d"]);
    expect(got[0].lookBack).toEqual(["What took longer? Waiting for a medicine to kick in"]);
    expect(withoutMedNames("no names here", [])).toBe("no names here");
  });

  it("counts the guessing habit per mode", () => {
    expect(modeHabits(past)).toEqual([
      { mode: "work", tasks: 3, usualRatio: 1.5 },
      { mode: "chores", tasks: 1, usualRatio: 1.33 },
      { mode: "daily-life", tasks: 1, usualRatio: 1 },
    ]);
  });
});
