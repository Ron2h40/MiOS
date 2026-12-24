import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { POST } = await import("@/app/api/totals/route");

const NOW = Date.parse("2026-12-24T20:00:00Z");
const SECRET = "test-secret-only";

/** A stand-in for Google: records every request, answers from `sheet` and `logs`. */
let requests: { url: string; method: string; body: string; auth: string }[];
let sheet: string[] | null;
let broken: string | null;

const answer = (url: string, body: string): unknown => {
  if (url.startsWith("https://sts.googleapis.com/")) return { access_token: "federated" };
  if (url.startsWith("https://iamcredentials.googleapis.com/")) return { accessToken: "hour" };
  if (url.includes("accounts:batchGet")) {
    return url.includes("nextPageToken=p2")
      ? { users: [{ localId: "u6", createdAt: String(Date.parse("2026-12-01T20:00:00Z")) }] }
      : { users: [1, 2, 3, 4, 5].map((i) => ({ localId: `u${i}`, createdAt: String(Date.parse("2026-11-20T20:00:00Z")) })), nextPageToken: "p2" };
  }
  if (url.includes(":runQuery")) {
    const day = { type: "decision_made", at: "2026-12-22T20:00:00.000Z", stage: "child", usedAi: false, feature: "order" };
    return body.includes("/users/u6/") ? [{ readTime: "x" }] : [{ document: { fields: { v: { stringValue: JSON.stringify([day]) } } } }, { document: { fields: { v: { stringValue: "not json" } } } }];
  }
  if (url.includes("?fields=sheets")) return { sheets: sheet ? [{ properties: { title: "Weeks" } }] : [{ properties: { title: "Sheet1" } }] };
  if (url.includes("/values/")) return { values: (sheet ?? []).map((x) => [x]) };
  return {};
};

const run = (headers: Record<string, string> = { authorization: `Bearer ${SECRET}`, "x-vercel-oidc-token": "vercel" }) =>
  POST(new Request("https://mios.test/api/totals", { method: "POST", headers }));
const written = () => JSON.parse(requests.find((r) => r.url.includes("values:batchUpdate"))!.body).data as { range: string; values: (string | number)[][] }[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "proj");
  vi.stubEnv("GCP_PROJECT_NUMBER", "123");
  vi.stubEnv("TOTALS_SHEET_ID", "sheet");
  vi.spyOn(console, "error").mockImplementation(() => {});
  requests = [];
  sheet = null;
  broken = null;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    requests.push({ url, method: init.method ?? "GET", body: String(init.body ?? ""), auth: new Headers(init.headers).get("authorization") ?? "" });
    if (broken && url.includes(broken)) return new Response("someone's data", { status: 403 });
    return Response.json(answer(url, String(init.body ?? "")));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the daily totals job", () => {
  it("only starts for Vercel's scheduler, and only when set up", async () => {
    expect((await run({})).status).toBe(401);
    expect((await run({ authorization: "Bearer wrong", "x-vercel-oidc-token": "vercel" })).status).toBe(401);
    expect((await run({ authorization: `Bearer ${SECRET}` })).status).toBe(501);
    vi.stubEnv("CRON_SECRET", "");
    expect((await run({ authorization: "Bearer ", "x-vercel-oidc-token": "vercel" })).status).toBe(401);
    expect(requests).toEqual([]);
  });

  it("starts the sheet from the week accounts opened, one row per week", async () => {
    const res = await run();
    expect(await res.json()).toEqual({ ok: true, weeks: 7, accounts: 6 });
    const rows = written();
    expect(rows.map((r) => r.range)).toEqual(["Weeks!A1", "Weeks!A2", "Weeks!A3", "Weeks!A4", "Weeks!A5", "Weeks!A6", "Weeks!A7", "Weeks!A8"]);
    expect(rows.slice(1).map((r) => r.values[0][0])).toEqual(["2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21"]);
    // u6 did nothing; the other five made one decision each this week.
    expect(rows.at(-1)!.values[0].slice(0, 4)).toEqual(["2026-12-21", "so far", 6, 0]);
    expect(rows.at(-1)!.values[0]).toContain(5);
  });

  it("later updates the last weeks in place and adds the new one below", async () => {
    sheet = ["Week starting", "2026-11-30", "2026-12-07", "2026-12-14"];
    await run();
    expect(written().map((r) => [r.range, r.values[0][0]])).toEqual([
      ["Weeks!A1", "Week starting"],
      ["Weeks!A2", "2026-11-30"],
      ["Weeks!A3", "2026-12-07"],
      ["Weeks!A4", "2026-12-14"],
      ["Weeks!A5", "2026-12-21"],
    ]);
  });

  it("reads only sign-up dates and the activity log, and changes nothing but the sheet", async () => {
    await run();
    const google = requests.filter((r) => !r.url.startsWith("https://sts.") && !r.url.startsWith("https://iamcredentials."));
    for (const r of google.filter((x) => x.url.includes("batchGet"))) expect(new URL(r.url).searchParams.get("fields")).toBe("users(localId,createdAt),nextPageToken");
    const firestore = google.filter((r) => r.url.includes("firestore.googleapis.com"));
    expect(firestore).toHaveLength(6);
    for (const r of firestore) {
      expect(r.url).toMatch(/:runQuery$/);
      expect(JSON.parse(r.body).structuredQuery.from).toEqual([{ collectionId: "events" }]);
    }
    const changes = google.filter((r) => r.method !== "GET" && !r.url.endsWith(":runQuery"));
    expect(changes.every((r) => r.url.startsWith("https://sheets.googleapis.com/v4/spreadsheets/sheet"))).toBe(true);
    // No one's id reaches the sheet.
    expect(changes.map((r) => r.body).join()).not.toMatch(/u[1-6]\b/);
  });

  it("writes nothing when someone's log can't be read, and says only which step failed", async () => {
    broken = ":runQuery";
    const res = await run();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ ok: false, error: "activity failed (403)" });
    expect(requests.some((r) => r.url.includes("values:batchUpdate"))).toBe(false);
  });
});
