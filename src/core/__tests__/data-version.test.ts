import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/data-version/route";
import { DATA_VERSION, maySync, OLDEST_SAFE_VERSION } from "../dataVersion";

describe("whether an installed app may sync", () => {
  it("lets an app sync until its rules are older than the oldest safe ones", () => {
    expect(maySync({ version: 5, oldestSafe: 3 }, 3)).toBe("yes");
    expect(maySync({ version: 5, oldestSafe: 3 }, 2)).toBe("no");
    // An app newer than the website (its update came out first) is fine.
    expect(maySync({ version: 5, oldestSafe: 3 }, 6)).toBe("yes");
  });

  it("doesn't guess from an answer it can't use", () => {
    for (const bad of [undefined, null, "", "<html>", {}, { oldestSafe: "3" }, { oldestSafe: NaN }, { oldestSafe: 0 }]) {
      expect(maySync(bad, 1)).toBe("unknown");
    }
  });

  it("answers with versions this code itself can sync with", async () => {
    const res = GET();
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const answer = await res.json();
    expect(answer).toEqual({ version: DATA_VERSION, oldestSafe: OLDEST_SAFE_VERSION });
    expect(maySync(answer)).toBe("yes");
    expect(OLDEST_SAFE_VERSION).toBeLessThanOrEqual(DATA_VERSION);
  });
});
