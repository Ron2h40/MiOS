import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { doseState, dueRewards, findDeadlocks, findStarved, gateWith } from "@/core";

/** A browser storage kept in memory. */
class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  key = (i: number) => [...this.items.keys()][i] ?? null;
  getItem = (k: string) => this.items.get(k) ?? null;
  setItem = (k: string, v: string) => void this.items.set(k, String(v));
  removeItem = (k: string) => void this.items.delete(k);
  clear = () => this.items.clear();
  snapshot = () => Object.fromEntries(this.items);
  keys = () => [...this.items.keys()];
}

/** Like a browser, Object.keys lists a storage's keys (the demo's storage reads them that way). */
const asBrowserStorage = (m: MemoryStorage): Storage =>
  new Proxy(m, {
    ownKeys: (t) => t.keys(),
    getOwnPropertyDescriptor: (t, k) => (typeof k === "string" && t.getItem(k) !== null ? { enumerable: true, configurable: true, value: t.getItem(k) } : undefined),
  });

let local: MemoryStorage;
let session: MemoryStorage;

const openAt = (pathname: string, search = "") => {
  vi.stubGlobal("window", {
    localStorage: local,
    sessionStorage: asBrowserStorage(session),
    location: { pathname, search },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    parent: undefined,
  });
  vi.stubGlobal("localStorage", local);
};

const REAL_DATA = JSON.stringify({ state: { tasks: [{ id: "mine", title: "My real task" }] }, version: 2 });

beforeEach(() => {
  vi.resetModules();
  local = new MemoryStorage();
  session = new MemoryStorage();
  // Someone's own MiOS in this browser: their data, their account, their Google tokens.
  local.setItem("mios:v1", REAL_DATA);
  local.setItem("mios:ai:v1", JSON.stringify({ state: { log: [{ notes: ["real note"] }] }, version: 1 }));
  local.setItem("mios:sync-owner", "real-uid");
  local.setItem("mios:google-tokens", JSON.stringify({ "me@example.com": { value: "t", expiresAt: Date.now() + 3_600_000 } }));
  // Opening the real sealed-history store would be a bug.
  vi.stubGlobal("indexedDB", {
    open: () => {
      throw new Error("The demo opened IndexedDB");
    },
    deleteDatabase: () => {
      throw new Error("The demo deleted IndexedDB");
    },
  });
  vi.stubGlobal("fetch", () => {
    throw new Error("The demo called the network");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("demo mode keeps the person's own data apart", () => {
  it("starts from made-up data, and using it leaves the browser's own MiOS data byte for byte unchanged", async () => {
    openAt("/demo");
    const before = local.snapshot();
    const { useMios } = await import("../store");
    const s = useMios.getState();

    expect(s.tasks.some((t) => t.title === "My real task")).toBe(false);
    expect(s.tasks.some((t) => t.title === "Write the weekly report")).toBe(true);

    // Use it like a presenter would.
    s.addTask({ title: "Demo task", mode: "chores", priority: 2, estimateMinutes: 10 });
    s.logResource("water");
    s.updateSettings({ runningCap: 3 });
    s.setStage("teen", "manual");

    expect(local.snapshot()).toEqual(before);
    // Everything went to this tab's session storage, under the demo's own names.
    expect(session.keys().every((k) => k === "mios:demo" || k.startsWith("mios-demo:"))).toBe(true);
    expect(session.getItem("mios-demo:mios:v1")).toContain("Demo task");
  });

  it("never signs in, reaches Google, opens sealed history or calls the AI over the network", async () => {
    openAt("/m/general", "?demo=1");
    const before = local.snapshot();
    const { firebaseConfigured, firebaseAuth } = await import("@/integrations/firebase/client");
    const { googleClientId } = await import("@/integrations/google/client");
    const { deviceHeads, clearDeviceChunks, deleteDeviceStore } = await import("../chunkStore");
    const { sealOldMonths } = await import("../sealing");
    const { callAi } = await import("../ai");

    expect(firebaseConfigured()).toBe(false);
    expect(() => firebaseAuth()).toThrow();
    expect(googleClientId()).toBeUndefined();
    expect(await deviceHeads()).toEqual([]);
    await clearDeviceChunks();
    await deleteDeviceStore();
    expect((await sealOldMonths()).skipped).toBe("Not in the demo.");

    const r = await callAi("guide", { question: "How do the stages work?", page: "Home", history: [] } as never);
    expect(r.ok && r.mock && r.demoReason).toBe("demo");

    expect(local.snapshot()).toEqual(before);
  });

  it("stays the demo in this tab after moving to another page, and Leave ends it", async () => {
    openAt("/demo");
    let demo = await import("../demo");
    expect(demo.isDemo()).toBe(true);
    demo.appStorage().setItem("x", "1");

    // A full page load elsewhere in the same tab.
    vi.resetModules();
    openAt("/m/work");
    demo = await import("../demo");
    expect(demo.isDemo()).toBe(true);

    demo.clearDemoData();
    expect(session.keys()).toEqual(["mios:demo"]);
    demo.leaveDemo();
    expect(session.keys()).toEqual([]);

    vi.resetModules();
    openAt("/m/work");
    demo = await import("../demo");
    expect(demo.isDemo()).toBe(false);
    expect(demo.appStorage()).toBe(local);
  });

  it("lets the demo's screens follow each other's changes, never the person's own tabs", async () => {
    openAt("/m/general", "?demo=1");
    const { followOtherTabs } = await import("../otherTabs");
    const reload = vi.fn();
    followOtherTabs("mios:v1", reload);
    const listen = (window.addEventListener as ReturnType<typeof vi.fn>).mock.calls.find(([type]) => type === "storage")![1] as (
      e: Partial<StorageEvent>,
    ) => void;
    // The person's own MiOS saving in another tab: the demo ignores it.
    listen({ key: "mios:v1", storageArea: window.localStorage });
    expect(reload).not.toHaveBeenCalled();
    // The other demo screen saving the made-up data: this one follows.
    listen({ key: "mios-demo:mios:v1", storageArea: window.sessionStorage });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("isn't the demo anywhere else", async () => {
    openAt("/m/general");
    const { isDemo } = await import("../demo");
    const { useMios } = await import("../store");
    expect(isDemo()).toBe(false);
    expect(useMios.getState().tasks).toEqual([{ id: "mine", title: "My real task" }]);
  });
});

describe("the demo's made-up person", () => {
  it("tells the story the steps point at", async () => {
    openAt("/demo");
    const { buildDemoData } = await import("../demoData");
    const { useMios } = await import("../store");
    const now = new Date(2026, 11, 16, 11, 0).getTime();
    const d = buildDemoData(useMios.getState(), now);
    const nowIso = new Date(now).toISOString();

    // One task running, with steps.
    const running = d.tasks.filter((t) => t.state === "running");
    expect(running.map((t) => t.title)).toEqual(["Write the weekly report"]);
    // Two tasks blocking each other.
    expect(findDeadlocks(d.tasks)).toHaveLength(1);
    // One waiting too long.
    expect(findStarved(d.tasks, d.settings, nowIso).map((f) => f.task.title)).toContain("Reply to Alex about the trip");
    // A vitamin due now.
    const vitamin = d.meds[0];
    expect(doseState(vitamin, vitamin.doses[0], "2026-12-16", d.medLogs, d.resourceEntries, now).kind).toBe("due");
    // Child stage, close to teen but not there: it doesn't move up on its own.
    const gate = gateWith(d.events, "child", d.startedAt, nowIso, null);
    expect(gate.ready).toBe(false);
    expect(gate.signals.filter((g) => g.pass)).toHaveLength(3);
    // Only last week's stats drop is waiting.
    expect(dueRewards(d.events, now, d.celebrated).map((r) => r.kind)).toEqual(["weekly"]);
    // Three weeks of finished tasks behind them, nothing in the future.
    expect(d.tasks.filter((t) => t.state === "done").length).toBeGreaterThan(40);
    expect(d.events.every((e) => Date.parse(e.at) <= now)).toBe(true);
    expect(d.resourceEntries.every((e) => Date.parse(e.at) <= now)).toBe(true);
  });
});

describe("the demo in Chinese", () => {
  const CHINESE = /[一-鿿]/;

  it("starts the made-up person in Chinese, every name and title translated, and keeps the language until Leave", async () => {
    openAt("/demo");
    session.setItem("mios:demo:lang", "zh");
    const before = local.snapshot();
    const { useMios } = await import("../store");
    const s = useMios.getState();

    const texts = [
      ...s.tasks.flatMap((t) => [t.title, ...(t.steps ?? []).map((st) => st.title), ...t.blockedBy.flatMap((b) => ("label" in b ? [b.label] : []))]),
      ...s.meds.map((m) => m.name),
      ...s.calendarSources.map((c) => c.name),
      ...s.calendarEvents.flatMap((e) => [e.title, e.location ?? "街"]),
      ...s.repeats.map((r) => r.template.title),
      ...s.settings.protectedBlocks.map((b) => b.label),
    ];
    expect(texts.length).toBeGreaterThan(20);
    expect(texts.filter((t) => !CHINESE.test(t))).toEqual([]);
    expect(s.tasks.some((t) => t.title === "写周报")).toBe(true);
    expect(local.snapshot()).toEqual(before);

    const demo = await import("../demo");
    expect(demo.demoLang()).toBe("zh");
    demo.clearDemoData();
    expect(demo.demoLang()).toBe("zh");
    demo.leaveDemo();
    expect(demo.demoLang()).toBe("en");
    expect(session.keys()).toEqual([]);
  });
});
