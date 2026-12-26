import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@/core";

/**
 * Sync between devices, end to end. This device is the real app: the real
 * store and the real sync session. The account is an in-memory stand-in for
 * Firestore, and "the other device" writes to it exactly what its own sync
 * would write (whole items as JSON), which reaches this device the way real
 * changes do.
 */

const fake = vi.hoisted(() => {
  const cols = new Map<string, Map<string, string>>();
  const listeners = new Map<string, Set<(c: { id: string; v: string | null }[]) => void>>();
  const state = { offline: false, account: null as null | ((a: unknown) => void) };
  const col = (name: string) => {
    let c = cols.get(name);
    if (!c) cols.set(name, (c = new Map()));
    return c;
  };
  const unavailable = () => Object.assign(new Error("offline"), { code: "unavailable" });
  const backups: { id: string; at: number; reason: string; data: Record<string, Record<string, string>> }[] = [];
  // Sealed months: id → the chunk as saved (JSON, as Firestore would hold it).
  const chunks = new Map<string, string>();
  const chunkState = { backupFails: false, readBackDrops: false };
  /** Every write asked of the account, and whether it checked what was there first. */
  const writes: { name: string; checked: boolean }[] = [];
  return { cols, listeners, state, col, unavailable, backups, chunksDeleted: 0, chunks, chunkState, writes };
});

vi.mock("@/integrations/firebase/remote", async () => {
  const { hashOf } = await import("@/integrations/firebase/reconcile");
  return {
  readAll: async (_uid: string, name: string) => {
    if (fake.state.offline) throw fake.unavailable();
    return new Map(fake.col(name));
  },
  /**
   * Like the real one: a checked write is a transaction, which Firestore
   * can't queue, so offline it fails and the change waits here. (A plain
   * batch would be queued and sent on reconnect, writing over whatever
   * another device changed meanwhile.)
   */
  writeAll: async (_uid: string, name: string, changes: ReadonlyMap<string, string | null>, expected?: ReadonlyMap<string, string | null>) => {
    fake.writes.push({ name, checked: !!expected });
    if (fake.state.offline) throw fake.unavailable();
    const c = fake.col(name);
    if (expected) {
      const clashed = [...changes.keys()].filter((id) => {
        const v = c.get(id);
        return expected.has(id) && (v === undefined ? null : hashOf(v)) !== expected.get(id);
      });
      if (clashed.length) throw Object.assign(new Error("changed elsewhere"), { code: "conflict" });
    }
    for (const [id, v] of changes) {
      if (v === null) c.delete(id);
      else c.set(id, v);
    }
  },
  isConflict: (e: unknown) => (e as { code?: string })?.code === "conflict",
  deleteAll: async (_uid: string, names: readonly string[]) => {
    for (const n of names) fake.cols.delete(n);
    return [];
  },
  isDenied: (e: unknown) => (e as { code?: string })?.code === "permission-denied",
  saveBackup: async (_uid: string, data: Record<string, Record<string, string>>, reason: string) => {
    if (fake.state.offline || fake.chunkState.backupFails) throw fake.unavailable();
    fake.backups.push({ id: `b${fake.backups.length}`, at: Date.now(), reason, data: JSON.parse(JSON.stringify(data)) });
  },
  listBackups: async (_uid: string, max = 30) =>
    [...fake.backups]
      .sort((a, b) => b.at - a.at)
      .slice(0, max)
      .map(({ id, at, reason, data }) => ({ id, at, reason, counts: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Object.keys(v).length])) })),
  readBackup: async (_uid: string, id: string) => fake.backups.find((b) => b.id === id)!.data,
  deleteOldBackups: async () => {
    const cutoff = Date.now() - 14 * 86_400_000 - 3_600_000;
    for (let i = fake.backups.length - 1; i >= 0; i--) if (fake.backups[i].at < cutoff) fake.backups.splice(i, 1);
  },
  deleteAllBackups: async () => void fake.backups.splice(0),
  deleteAllChunks: async () => {
    fake.chunksDeleted++;
    fake.chunks.clear();
  },
  listChunks: async () => {
    if (fake.state.offline) throw fake.unavailable();
    return [...fake.chunks.values()].map((v) => {
      const { id, month, seq, summary, counts } = JSON.parse(v);
      return { id, month, seq, summary, counts };
    });
  },
  readChunk: async (_uid: string, id: string) => {
    if (fake.state.offline) throw fake.unavailable();
    const details = JSON.parse(fake.chunks.get(id)!).details;
    // A save that didn't arrive whole.
    if (fake.chunkState.readBackDrops) details.tasks = details.tasks.slice(1);
    return details;
  },
  saveChunk: async (_uid: string, chunk: { id: string }) => {
    if (fake.state.offline) throw fake.unavailable();
    // Like the rules: created once, never changed.
    if (fake.chunks.has(chunk.id)) throw Object.assign(new Error("denied"), { code: "permission-denied" });
    fake.chunks.set(chunk.id, JSON.stringify(chunk));
  },
  // Like the real one: the first answer is the read; changes after it wait until the first sync follows them.
  openCollection: (_uid: string, name: string) => {
    let deliver: ((c: { id: string; v: string | null }[]) => void) | null = null;
    const waiting: { id: string; v: string | null }[] = [];
    const on = (c: { id: string; v: string | null }[]) => (deliver ? deliver(c) : waiting.push(...c));
    let set = fake.listeners.get(name);
    if (!set) fake.listeners.set(name, (set = new Set()));
    set.add(on);
    const first = fake.state.offline ? Promise.reject(fake.unavailable()) : Promise.resolve(new Map(fake.col(name)));
    return {
      first,
      follow: (cb: (c: { id: string; v: string | null }[]) => void) => {
        deliver = cb;
        if (waiting.length) cb(waiting.splice(0));
      },
      stop: () => void set.delete(on),
    };
  },
  };
});
vi.mock("@/integrations/firebase/auth", async (orig) => ({
  ...(await orig<object>()),
  watchAccount: (cb: (a: unknown) => void) => {
    fake.state.account = cb;
    return () => {};
  },
  confirmItsYou: async () => {},
  deleteSignIn: async () => {},
  idToken: async () => null,
}));
vi.mock("@/integrations/firebase/client", async (orig) => ({ ...(await orig<object>()), firebaseConfigured: () => true }));
// MiOS's server for Google Calendar: what it answers, and what it was asked.
const pass = vi.hoisted(() => ({ renew: [] as string[], revoke: [] as string[], fail: null as null | Error, scope: undefined as string | undefined }));
vi.mock("@/integrations/google/renew", async (orig) => {
  const real = await orig<typeof import("@/integrations/google/renew")>();
  return {
    ...real,
    renewWithPass: async (p: string) => {
      pass.renew.push(p);
      if (pass.fail) throw pass.fail;
      return { accessToken: `at-${p}`, expiresIn: 3600, ...(pass.scope ? { scope: pass.scope } : {}) };
    },
    revokePass: async (p: string) => void pass.revoke.push(p),
  };
});

// A browser's storage and page, which sync uses (Node has neither).
const storage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, String(v)),
    removeItem: (k: string) => void storage.delete(k),
  },
  document: { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} },
});

const { accountBackups, backupBeforeBigChange, chooseFirstSync, deleteAccount, forgetLocalData, restoreBackup, retrySync, startAccountWatch, useAccount } = await import("../account");
const { ensureToken, googleReady } = await import("../google");
const { hasValidToken, forgetGoogleToken } = await import("@/integrations/google/client");
const { PassGoneError } = await import("@/integrations/google/renew");
const { useMios, googleAccounts } = await import("../store");
const { useAi } = await import("../ai");
const { addChunks, allSealedChunks, CONCLUSION_WAIT_DAYS, sealOldMonths } = await import("../sealing");
const { isSealedRemoval } = await import("../syncCollections");
const { sealedNowFor } = await import("../sealedSource");
const { useChunks } = await import("../chunkStore");

const st = () => useMios.getState();
const ME = { uid: "u1", email: "a@b.c", name: null, verified: true, provider: "password" as const, hasPassword: true };

/** Let saves (0.8 s after a change) and replies run. */
const settle = async (ms = 1500) => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(ms / 5);
};
const tick = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);

let stopWatch: (() => void) | undefined;
const signIn = async () => {
  stopWatch = startAccountWatch();
  fake.state.account!(ME);
  await settle();
};

/** What the account holds. */
const remote = <T = unknown>(name: string, id: string): T | undefined => {
  const v = fake.cols.get(name)?.get(id);
  return v === undefined ? undefined : (JSON.parse(v) as T);
};
const remoteTask = (id: string) => remote<Task>("tasks", id);

/** The other device: writes what its sync would write, and it arrives here as it would. */
const other = {
  put(name: string, id: string, value: unknown) {
    const v = JSON.stringify(value);
    fake.col(name).set(id, v);
    fake.listeners.get(name)?.forEach((on) => on([{ id, v }]));
  },
  remove(name: string, id: string) {
    fake.col(name).delete(id);
    fake.listeners.get(name)?.forEach((on) => on([{ id, v: null }]));
  },
  /** Several deletions saved together (one batch), arriving together. */
  removeAll(name: string, ids: string[]) {
    for (const id of ids) fake.col(name).delete(id);
    fake.listeners.get(name)?.forEach((on) => on(ids.map((id) => ({ id, v: null }))));
  },
  edit<T>(name: string, id: string, fn: (x: T) => T) {
    this.put(name, id, fn(remote<T>(name, id)!));
  },
  /** Changes made while this device can't hear them (offline). */
  quietPut(name: string, id: string, value: unknown) {
    fake.col(name).set(id, JSON.stringify(value));
  },
};

const add = (title: string) => st().addTask({ title, mode: "daily-life", priority: 3 });
const task = (id: string) => st().tasks.find((t) => t.id === id);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date(2026, 10, 30, 9, 0));
  fake.cols.clear();
  fake.listeners.clear();
  fake.state.offline = false;
  fake.backups.splice(0);
  fake.chunks.clear();
  fake.chunkState.backupFails = false;
  fake.chunkState.readBackDrops = false;
  fake.writes.splice(0);
  storage.clear();
  st().reset();
  useAi.getState().reset();
  useAccount.setState({ status: "guest", account: null, phase: "off", message: undefined, choice: undefined, notice: undefined });
  pass.renew = [];
  pass.revoke = [];
  pass.fail = null;
  pass.scope = undefined;
  forgetGoogleToken();
});

afterEach(() => {
  stopWatch?.();
  forgetLocalData();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------

describe("every kind of data travels both ways", () => {
  it("tasks: added, edited, finished and deleted here reach the account", async () => {
    await signIn();
    const a = add("Essay");
    const b = add("Laundry");
    await settle();
    expect(remoteTask(a.id)?.title).toBe("Essay");

    st().updateTask(a.id, { priority: 1 });
    st().setTaskState(a.id, "running");
    st().setTaskState(a.id, "done");
    st().deleteTask(b.id);
    await settle();
    expect(remoteTask(a.id)).toMatchObject({ priority: 1, state: "done" });
    expect(remoteTask(b.id)).toBeUndefined();
    expect(remote<{ reason: string }>("archive", b.id)?.reason).toBe("deleted");
    expect(useAccount.getState().phase).toBe("synced");
  });

  it("tasks: added, edited and deleted on the other device arrive here", async () => {
    await signIn();
    const a = add("Essay");
    await settle();
    other.put("tasks", "t-other", { ...remoteTask(a.id)!, id: "t-other", title: "From the phone" });
    other.edit<Task>("tasks", a.id, (t) => ({ ...t, title: "Essay draft" }));
    await settle();
    expect(task("t-other")?.title).toBe("From the phone");
    expect(task(a.id)?.title).toBe("Essay draft");
    other.remove("tasks", "t-other");
    await settle();
    expect(task("t-other")).toBeUndefined();
  });

  it("activity, repeats, resources, medicines, calendars, stats cards and settings all sync", async () => {
    await signIn();
    const rep = st().addRepeatingTask({ title: "Stretch", mode: "daily-life", priority: 3 }, { kind: "daily" });
    const entry = st().logResource("coffee");
    const med = st().addMed({ name: "Vitamin D", doses: [{ id: "d1", trigger: { kind: "time", at: "08:00" } }], days: { kind: "daily" }, remind: true });
    st().takeDose(med.id, "d1");
    st().importCalendar({
      fileName: "work.ics",
      events: [{ key: "standup|1", uid: "standup", title: "Standup", start: new Date(2026, 10, 30, 10).toISOString(), end: new Date(2026, 10, 30, 10, 15).toISOString(), allDay: false, recurring: false, sourceId: "x" }],
    });
    st().sortCalendarItems([{ eventKey: "standup|1", choice: "busy", scope: "once", mode: "work" }]);
    st().saveWrap({ key: "week:2026-11-23", kind: "weekly", title: "Your week", periodLabel: "Nov 23–29", createdAt: new Date().toISOString(), cards: [] });
    st().setTolerance("coffee", "high" as never);
    st().updateSettings({ runningCap: 2 });
    useAi.getState().recordAnalysis({ summary: "Steady week.", notes: [] } as never, ["test"]);
    await settle();

    const names = [...fake.cols.keys()].filter((n) => (fake.cols.get(n)?.size ?? 0) > 0).sort();
    // Everything but deleted tasks (none deleted here).
    expect(names).toEqual(
      ["aiLog", "aiMeta", "calendarEvents", "calendarSources", "events", "medLogs", "meds", "meta", "repeats", "resources", "tasks", "wraps"],
    );
    expect(remote("repeats", rep.repeat!.seriesId)).toBeDefined();
    expect(remote("resources", entry.id)).toBeDefined();
    expect(remote<{ runningCap: number }>("meta", "settings")?.runningCap).toBe(2);
    expect(remote<Record<string, unknown>>("meta", "calendarDecisions")).toHaveProperty(["once:standup|1"]);
    expect(remote<Record<string, unknown>>("meta", "tolerances")).toHaveProperty("coffee");
    expect(remote<Record<string, unknown>>("meta", "celebrated")).toHaveProperty(["week:2026-11-23"]);
  });

  it("a fresh browser signing in gets everything back", async () => {
    await signIn();
    const a = add("Essay");
    st().logResource("water");
    st().updateSettings({ runningCap: 3 });
    await settle();

    // Sign out (clears this browser), then sign in again, as on a new device.
    stopWatch?.();
    forgetLocalData();
    expect(st().tasks).toHaveLength(0);
    await signIn();
    expect(task(a.id)?.title).toBe("Essay");
    expect(st().resourceEntries).toHaveLength(1);
    expect(st().settings.runningCap).toBe(3);
  });
});

describe("the same task changed on two devices", () => {
  it("finished there, renamed here (before this device saved): both stick", async () => {
    await signIn();
    const a = add("Essay");
    await settle();

    st().updateTask(a.id, { title: "Essay final" });
    other.edit<Task>("tasks", a.id, (t) => ({ ...t, state: "done", completedAt: new Date().toISOString(), stateChangedAt: new Date().toISOString() }));
    await settle();

    expect(task(a.id)).toMatchObject({ title: "Essay final", state: "done" });
    expect(remoteTask(a.id)).toMatchObject({ title: "Essay final", state: "done" });
  });

  it("priority changed here, deadline changed there: both stick", async () => {
    await signIn();
    const a = add("Essay");
    await settle();
    const due = new Date(2026, 11, 2, 17).toISOString();

    st().updateTask(a.id, { priority: 1 });
    other.edit<Task>("tasks", a.id, (t) => ({ ...t, deadline: due, updatedAt: new Date().toISOString() }));
    await settle();

    expect(task(a.id)).toMatchObject({ priority: 1, deadline: due });
    expect(remoteTask(a.id)).toMatchObject({ priority: 1, deadline: due });
  });

  it("started here, then finished there a minute later: it ends finished", async () => {
    await signIn();
    const a = add("Essay");
    await settle();

    st().setTaskState(a.id, "running");
    tick(1);
    other.edit<Task>("tasks", a.id, (t) => ({ ...t, state: "done", completedAt: new Date().toISOString(), stateChangedAt: new Date().toISOString() }));
    await settle();

    expect(task(a.id)?.state).toBe("done");
    expect(remoteTask(a.id)?.state).toBe("done");
  });

  it("paused here while renamed there: both kept, and the pause moves with the rest of the status", async () => {
    await signIn();
    const a = add("Essay");
    st().setTaskState(a.id, "running");
    await settle();

    tick(10);
    st().pauseTask(a.id);
    other.edit<Task>("tasks", a.id, (t) => ({ ...t, title: "Essay draft", updatedAt: new Date().toISOString() }));
    await settle();

    expect(task(a.id)).toMatchObject({ title: "Essay draft", state: "running" });
    expect(task(a.id)?.pausedAt).toBeDefined();
    expect(task(a.id)?.runningSince).toBeUndefined();
    expect(remoteTask(a.id)?.pausedAt).toBeDefined();
  });

  it("blockers added on both devices: both kept", async () => {
    await signIn();
    const a = add("Essay");
    await settle();

    st().addBlocker(a.id, { kind: "person", label: "Sam" });
    other.edit<Task>("tasks", a.id, (t) => ({
      ...t,
      state: "blocked",
      blockedBy: [...t.blockedBy, { id: "b-other", kind: "event", label: "Library opens", resolved: false }],
    }));
    await settle();

    const labels = (t?: Task) => (t?.blockedBy ?? []).map((b) => (b.kind === "task" ? b.taskId : b.label)).sort();
    expect(labels(task(a.id))).toEqual(["Library opens", "Sam"]);
    expect(labels(remoteTask(a.id))).toEqual(["Library opens", "Sam"]);
  });

  it("a blocker cleared here while the other device renamed the task: the blocker stays cleared", async () => {
    await signIn();
    const a = add("Essay");
    st().addBlocker(a.id, { kind: "person", label: "Sam" });
    await settle();

    st().removeBlocker(a.id, task(a.id)!.blockedBy[0].id);
    other.edit<Task>("tasks", a.id, (t) => ({ ...t, title: "Essay v2", updatedAt: new Date().toISOString() }));
    await settle();
    expect(task(a.id)).toMatchObject({ title: "Essay v2", blockedBy: [] });
    expect(remoteTask(a.id)).toMatchObject({ title: "Essay v2", blockedBy: [] });
  });

  it("steps ticked on different devices: all of them stay ticked", async () => {
    await signIn();
    const a = add("Move house");
    st().setSteps(a.id, ["Pack", "Book van", "Clean"], true);
    await settle();
    const [pack, van] = task(a.id)!.steps!;

    st().toggleStep(a.id, pack.id);
    other.edit<Task>("tasks", a.id, (t) => ({ ...t, steps: t.steps!.map((x) => (x.id === van.id ? { ...x, done: true } : x)), updatedAt: new Date().toISOString() }));
    await settle();
    const ticked = (t?: Task) => (t?.steps ?? []).filter((x) => x.done).map((x) => x.title).sort();
    expect(ticked(task(a.id))).toEqual(["Book van", "Pack"]);
    expect(ticked(remoteTask(a.id))).toEqual(["Book van", "Pack"]);
  });

  it("deleted here, edited there: one answer everywhere, never both live and in History", async () => {
    await signIn();
    const a = add("Essay");
    await settle();

    st().deleteTask(a.id);
    other.edit<Task>("tasks", a.id, (t) => ({ ...t, title: "Essay v2", updatedAt: new Date().toISOString() }));
    await settle();

    const live = !!task(a.id);
    const archived = st().archive.some((x) => x.task.id === a.id);
    expect(live && archived).toBe(false);
    expect(!!remoteTask(a.id)).toBe(live);
    expect(!!remote("archive", a.id)).toBe(archived);
  });

  it("changed on both while this device was offline: both changes stick after reconnecting", async () => {
    await signIn();
    const a = add("Essay");
    await settle();

    fake.state.offline = true;
    fake.listeners.clear();
    st().updateTask(a.id, { priority: 1 });
    await settle();
    expect(useAccount.getState().phase).toBe("error");
    const due = new Date(2026, 11, 2, 17).toISOString();
    other.quietPut("tasks", a.id, { ...remoteTask(a.id)!, deadline: due, updatedAt: new Date().toISOString() });

    fake.state.offline = false;
    retrySync();
    await settle();
    expect(task(a.id)).toMatchObject({ priority: 1, deadline: due });
    expect(remoteTask(a.id)).toMatchObject({ priority: 1, deadline: due });
  });

  it("every change checks what the account holds first, so Firestore can't queue it while offline", async () => {
    await signIn();
    const a = add("Essay");
    await settle();
    st().updateTask(a.id, { priority: 1 });
    st().deleteTask(a.id);
    await settle();
    expect(fake.writes.length).toBeGreaterThan(0);
    expect(fake.writes.filter((w) => !w.checked)).toEqual([]);
  });

  it("a change this device hasn't heard about yet isn't written over", async () => {
    await signIn();
    const a = add("Essay");
    await settle();

    // The other device renames it. The change is in the account, but hasn't reached here.
    other.quietPut("tasks", a.id, { ...remoteTask(a.id)!, title: "Essay draft", updatedAt: new Date().toISOString() });
    st().updateTask(a.id, { priority: 1 });
    await settle();
    // The rename is still there, and this device's change is still waiting.
    expect(remoteTask(a.id)?.title).toBe("Essay draft");
    expect(remoteTask(a.id)?.priority).not.toBe(1);
    expect(task(a.id)).toMatchObject({ title: "Essay", priority: 1 });

    // Now it arrives: the two are settled and the result is saved.
    other.put("tasks", a.id, remoteTask(a.id)!);
    await settle();
    expect(task(a.id)).toMatchObject({ title: "Essay draft", priority: 1 });
    expect(remoteTask(a.id)).toMatchObject({ title: "Essay draft", priority: 1 });
  });

  // The same field changed on both devices: one of them has to go. It's the
  // later change that stays, whichever device reached the account first.
  it("renamed on both while offline, the other device later: its name stays, though this device reconnects last", async () => {
    await signIn();
    const a = add("Essay");
    await settle();

    fake.state.offline = true;
    fake.listeners.clear();
    st().updateTask(a.id, { title: "Essay here" });
    await settle();
    // A minute later on the other device, which gets back online first.
    tick(1);
    other.quietPut("tasks", a.id, { ...remoteTask(a.id)!, title: "Essay there", updatedAt: new Date().toISOString() });

    fake.state.offline = false;
    retrySync();
    await settle();
    expect(task(a.id)?.title).toBe("Essay there");
    expect(remoteTask(a.id)?.title).toBe("Essay there");
  });

  it("renamed on both while offline, this device later: its name stays, though this device reconnects last", async () => {
    await signIn();
    const a = add("Essay");
    await settle();

    fake.state.offline = true;
    fake.listeners.clear();
    // The other device renames it and gets back online first; this device's rename comes a minute later.
    other.quietPut("tasks", a.id, { ...remoteTask(a.id)!, title: "Essay there", updatedAt: new Date().toISOString() });
    tick(1);
    st().updateTask(a.id, { title: "Essay here" });
    await settle();

    fake.state.offline = false;
    retrySync();
    await settle();
    expect(task(a.id)?.title).toBe("Essay here");
    expect(remoteTask(a.id)?.title).toBe("Essay here");
  });

  it("the other device changing it again every time: MiOS keeps settling instead of giving up", async () => {
    await signIn();
    const a = add("Essay");
    await settle();

    // Seven rounds, more than the five in a row MiOS stops at. Each one clashes,
    // but each one also brings a newer copy to settle, so it isn't a standstill.
    for (let i = 0; i < 7; i++) {
      other.quietPut("tasks", a.id, { ...remoteTask(a.id)!, title: `Essay there ${i}`, updatedAt: new Date().toISOString() });
      st().updateTask(a.id, { priority: ((i % 5) + 1) as 1 });
      await vi.advanceTimersByTimeAsync(900);
      expect(useAccount.getState().phase).not.toBe("error");
      // Now the newer copy reaches this device, and the next round is on its way.
      other.put("tasks", a.id, remoteTask(a.id)!);
      tick(1);
    }

    await settle();
    expect(useAccount.getState().phase).not.toBe("error");
    expect(task(a.id)?.title).toBe("Essay there 6");
    expect(remoteTask(a.id)?.title).toBe("Essay there 6");
  });

  it("changed elsewhere with nothing arriving here: MiOS stops retrying and says the changes are safe", async () => {
    await signIn();
    const a = add("Essay");
    await settle();

    // In the account, but never delivered here: every retry reads the same thing.
    other.quietPut("tasks", a.id, { ...remoteTask(a.id)!, title: "Essay draft", updatedAt: new Date().toISOString() });
    st().updateTask(a.id, { priority: 1 });
    await settle(8000);

    expect(useAccount.getState().phase).toBe("error");
    expect(useAccount.getState().message).toContain("Try again");
    // Neither side lost anything.
    expect(remoteTask(a.id)?.title).toBe("Essay draft");
    expect(task(a.id)).toMatchObject({ title: "Essay", priority: 1 });
  });
});

describe("an item too big for the account", () => {
  const huge = () => "x".repeat(1_000_001);

  it("waits on this device, and the rest of the tasks still sync", async () => {
    await signIn();
    const a = add("Essay");
    const b = add("Laundry");
    await settle();

    st().updateTask(a.id, { title: huge() });
    st().updateTask(b.id, { priority: 1 });
    await settle();

    // The account keeps the copy it had of the big one, and takes the other change.
    expect(remoteTask(a.id)?.title).toBe("Essay");
    expect(remoteTask(b.id)?.priority).toBe(1);
    expect(task(a.id)?.title).toHaveLength(1_000_001);
    expect(useAccount.getState().phase).toBe("partial");
    expect(useAccount.getState().message).toContain("too big");
  });

  it("saves once it's made smaller, and the message goes", async () => {
    await signIn();
    const a = add("Essay");
    await settle();

    st().updateTask(a.id, { title: huge() });
    await settle();
    expect(useAccount.getState().phase).toBe("partial");

    st().updateTask(a.id, { title: "Essay, shorter" });
    await settle();
    expect(remoteTask(a.id)?.title).toBe("Essay, shorter");
    expect(useAccount.getState().phase).toBe("synced");
  });

  it("left behind by a first sign-in too, which syncs everything else", async () => {
    const a = add("Essay");
    const b = add("Laundry");
    st().updateTask(a.id, { title: huge() });
    await signIn();

    expect(remoteTask(a.id)).toBeUndefined();
    expect(remoteTask(b.id)?.title).toBe("Laundry");
    expect(task(a.id)?.title).toHaveLength(1_000_001);
    expect(useAccount.getState().message).toContain("too big");
  });
});

describe("other things changed on two devices", () => {
  it("settings: running cap here, medicine day start there: both stick", async () => {
    await signIn();
    st().updateSettings({ runningCap: 2 });
    other.put("meta", "settings", { ...st().settings, runningCap: 1, medDayStartHour: 4 });
    await settle();
    expect(st().settings).toMatchObject({ runningCap: 2, medDayStartHour: 4 });
    expect(remote("meta", "settings")).toMatchObject({ runningCap: 2, medDayStartHour: 4 });
  });

  it("a dose answered on both devices at once: one answer, the later one, everywhere", async () => {
    await signIn();
    const med = st().addMed({ name: "Vitamin D", doses: [{ id: "d1", trigger: { kind: "time", at: "08:00" } }], days: { kind: "daily" }, remind: true });
    await settle();
    // Dismissed on the phone half a minute ago; taken here now, before either saw the other.
    const earlier = new Date(Date.now() - 30_000).toISOString();
    const taken = st().takeDose(med.id, "d1")!;
    other.put("medLogs", taken.id, { id: taken.id, medId: med.id, doseId: "d1", day: taken.day, at: earlier, status: "dismissed", savedAt: earlier });
    await settle();
    const forDose = st().medLogs.filter((l) => l.medId === med.id && l.doseId === "d1" && l.day === taken.day);
    expect(forDose).toHaveLength(1);
    expect(forDose[0].status).toBe("taken");
    expect(remote<{ status: string }>("medLogs", taken.id)?.status).toBe("taken");
  });

  it("a dose answered there after this device saved: the newer answer arrives here", async () => {
    await signIn();
    const med = st().addMed({ name: "Vitamin D", doses: [{ id: "d1", trigger: { kind: "time", at: "08:00" } }], days: { kind: "daily" }, remind: true });
    const taken = st().takeDose(med.id, "d1")!;
    await settle();
    tick(1);
    other.edit<object>("medLogs", taken.id, (l) => ({ ...l, status: "dismissed", savedAt: new Date().toISOString() }));
    await settle();
    expect(st().medLogs.filter((l) => l.doseId === "d1")).toEqual([expect.objectContaining({ id: taken.id, status: "dismissed" })]);
  });

  it("activity logged on both devices on the same day: all of it kept", async () => {
    await signIn();
    add("Here");
    await settle();
    const day = new Date().toISOString().slice(0, 10);
    const mine = remote<unknown[]>("events", day)!;
    const theirs = { type: "task_created", at: new Date().toISOString(), stage: "child", taskId: "elsewhere", mode: "daily-life", isInterrupt: false };
    add("Here again");
    other.put("events", day, [...mine, theirs]);
    await settle();
    const created = st().events.filter((e) => e.type === "task_created");
    expect(created).toHaveLength(3);
    expect(remote<unknown[]>("events", day)).toHaveLength(3);
  });
});

describe("signing in, out and away", () => {
  it("first sign-in with tasks here and in the account: keeping this browser's adds them together", async () => {
    other.quietPut("tasks", "acct", { ...add("x"), id: "acct", title: "From the account" });
    st().reset();
    add("From this browser");
    stopWatch = startAccountWatch();
    fake.state.account!(ME);
    await settle();
    expect(useAccount.getState().phase).toBe("choose");
    chooseFirstSync(true);
    await settle();
    expect(st().tasks.map((t) => t.title).sort()).toEqual(["From the account", "From this browser"]);
    expect([...fake.col("tasks").keys()]).toHaveLength(2);
  });

  it("first sign-in, using the account's data: this browser's tasks are replaced", async () => {
    other.quietPut("tasks", "acct", { ...add("x"), id: "acct", title: "From the account" });
    st().reset();
    add("From this browser");
    stopWatch = startAccountWatch();
    fake.state.account!(ME);
    await settle();
    chooseFirstSync(false);
    await settle();
    expect(st().tasks.map((t) => t.title)).toEqual(["From the account"]);
    expect([...fake.col("tasks").values()].map((v) => JSON.parse(v).title)).toEqual(["From the account"]);
  });

  it("signing out clears this browser but not the account", async () => {
    await signIn();
    add("Essay");
    await settle();
    stopWatch?.();
    forgetLocalData();
    expect(st().tasks).toHaveLength(0);
    expect(fake.col("tasks").size).toBe(1);
  });

  it("deleting the account removes everything synced", async () => {
    await signIn();
    add("Essay");
    st().logResource("water");
    await settle();
    useAccount.setState({ account: ME });
    const chunksBefore = fake.chunksDeleted;
    await deleteAccount();
    expect([...fake.cols.values()].every((c) => c.size === 0)).toBe(true);
    expect(fake.chunksDeleted).toBe(chunksBefore + 1);
    expect(st().tasks).toHaveLength(0);
  });
});

describe("a copy that was cleared or replaced never wipes the account", () => {
  const six = () => ["A", "B", "C", "D", "E", "F"].map((t) => add(t));
  const reasons = () => fake.backups.map((b) => b.reason);

  it("signed out in another tab: this tab stops before it reads the cleared copy", async () => {
    await signIn();
    six();
    await settle();
    expect(fake.col("tasks").size).toBe(6);
    // Another tab signs out (clears whose copy this is), then loads example tasks as a guest.
    storage.delete("mios:sync-owner");
    st().reset();
    add("Example");
    await settle();
    expect(fake.col("tasks").size).toBe(6);
    expect([...fake.col("tasks").values()].map((v) => JSON.parse(v).title)).not.toContain("Example");
    expect(useAccount.getState().phase).toBe("off");
  });

  it("deleting most tasks at once goes through, after a backup of the account", async () => {
    await signIn();
    six();
    await settle();
    expect(fake.backups).toHaveLength(0); // the account was empty when sync started: nothing to back up
    st().reset();
    await settle();
    expect(fake.col("tasks").size).toBe(0);
    expect(useAccount.getState().phase).toBe("synced");
    expect(reasons()).toEqual(["Before deleting 6 tasks"]);
    expect(Object.keys(fake.backups[0].data.tasks)).toHaveLength(6);
    expect(useAccount.getState().notice).toMatch(/Restore a backup/);
  });

  it("deleting a few tasks saves no extra backup", async () => {
    await signIn();
    const [a, b] = six();
    await settle();
    st().deleteTask(a.id);
    st().deleteTask(b.id);
    await settle();
    expect(fake.col("tasks").size).toBe(4);
    expect(fake.backups).toHaveLength(0);
  });

  it("Erase everything backs up first, once", async () => {
    await signIn();
    six();
    await settle();
    expect(await backupBeforeBigChange("Before Erase everything")).toBe(true);
    st().reset();
    await settle();
    expect(fake.col("tasks").size).toBe(0);
    expect(reasons()).toEqual(["Before Erase everything"]);
  });

  it("History emptying out on its own after 30 days syncs normally", async () => {
    await signIn();
    for (const t of six()) st().deleteTask(t.id);
    await settle();
    expect(fake.col("archive").size).toBe(6);
    st().purgeArchived(st().archive[0].task.id);
    useMios.setState({ archive: [] });
    await settle();
    expect(fake.col("archive").size).toBe(0);
    expect(useAccount.getState().phase).toBe("synced");
  });

  it("most tasks deleted on another device: deleted here too, after a backup of this device's copy", async () => {
    await signIn();
    const tasks = six();
    await settle();
    other.removeAll(
      "tasks",
      tasks.map((t) => t.id),
    );
    await settle();
    expect(st().tasks).toHaveLength(0);
    expect(reasons()).toEqual(["This device's copy, before another device deleted 6 tasks"]);
    expect(Object.keys(fake.backups[0].data.tasks)).toHaveLength(6);
  });

  it("a device opened long after normal deletions elsewhere takes them, and keeps its settings in step", async () => {
    await signIn();
    const tasks = six();
    st().updateSettings({ runningCap: 2 });
    await settle();
    stopWatch?.();
    for (const t of tasks) fake.col("tasks").delete(t.id);
    fake.col("meta").set("settings", JSON.stringify({ ...st().settings, runningCap: 3 }));
    tick(60 * 24);
    stopWatch = startAccountWatch();
    fake.state.account!(ME);
    await settle();
    expect(st().tasks).toHaveLength(0);
    expect(st().settings.runningCap).toBe(3);
    expect(reasons().sort()).toEqual(["Daily backup", "This device's copy, before syncing the deletion of 6 tasks"]);
  });
});

describe("backups", () => {
  const reopen = async () => {
    stopWatch?.();
    stopWatch = startAccountWatch();
    fake.state.account!(ME);
    await settle();
  };

  it("one a day, from the account as it was before this device synced", async () => {
    other.quietPut("tasks", "acct", { ...add("x"), id: "acct", title: "From the account" });
    st().reset();
    await signIn();
    expect(fake.backups.map((b) => b.reason)).toEqual(["Daily backup"]);
    await reopen();
    expect(fake.backups).toHaveLength(1);
    tick(60 * 24);
    await reopen();
    expect(fake.backups).toHaveLength(2);
  });

  it("backups past 14 days are dropped", async () => {
    other.quietPut("tasks", "acct", { ...add("x"), id: "acct", title: "From the account" });
    st().reset();
    await signIn();
    tick(60 * 24 * 15);
    await reopen();
    // Only today's is left: the first one is past its 14 days.
    expect(fake.backups).toHaveLength(1);
    expect(fake.backups[0].at).toBeGreaterThan(Date.now() - 86_400_000);
  });

  it("restoring puts back every kind of data, everywhere, after backing up the data as it is", async () => {
    await signIn();
    ["A", "B"].forEach((t) => add(t));
    st().logResource("water");
    st().updateSettings({ runningCap: 2 });
    useAi.getState().recordAnalysis({ summary: "Steady week.", notes: [] } as never, ["test"]);
    await settle();
    expect(await backupBeforeBigChange("Test")).toBe(true);
    const [saved] = await accountBackups();

    // Then it all goes wrong.
    st().reset();
    useAi.getState().reset();
    add("Example");
    await settle();
    expect(fake.col("resources").size).toBe(0);

    tick(5);
    await restoreBackup(saved.id);
    await settle();
    expect(st().tasks.map((t) => t.title).sort()).toEqual(["A", "B"]);
    expect(st().resourceEntries).toHaveLength(1);
    expect(st().settings.runningCap).toBe(2);
    expect(useAi.getState().log).toHaveLength(1);
    expect([...fake.col("tasks").values()].map((v) => JSON.parse(v).title).sort()).toEqual(["A", "B"]);
    expect(fake.col("resources").size).toBe(1);
    expect(fake.backups.map((b) => b.reason)).toContain("Before restoring a backup");
    expect(useAccount.getState().phase).toBe("synced");
  });

  it("offline, Erase everything is told the backup couldn't be saved", async () => {
    await signIn();
    add("A");
    await settle();
    fake.state.offline = true;
    expect(await backupBeforeBigChange("Before Erase everything")).toBe(false);
  });
});

describe("what MiOS has learned", () => {
  const review = (notes: string[], sentAt?: number) =>
    useAi.getState().recordAnalysis({ summary: "s", notes }, ["finished a task"], sentAt);

  it("clearing it removes the notes from the account too", async () => {
    await signIn();
    review(["guesses times low"]);
    await settle();
    expect(fake.cols.get("aiLog")?.size).toBe(1);
    useAi.getState().clearLearned();
    await settle();
    expect(useAi.getState().log).toEqual([]);
    expect(fake.cols.get("aiLog")?.size ?? 0).toBe(0);
  });

  it("a review that was on its way when the notes were cleared doesn't bring them back", () => {
    const sentAt = Date.now();
    tick(1);
    useAi.getState().clearLearned();
    review(["guesses times low"], sentAt);
    expect(useAi.getState().log).toEqual([]);
    tick(1);
    review(["new note"], Date.now());
    expect(useAi.getState().log[0].notes).toEqual(["new note"]);
  });

  it("clearing keeps tasks", () => {
    add("Keep me");
    review(["n"]);
    useAi.getState().clearLearned();
    expect(st().tasks.map((t) => t.title)).toContain("Keep me");
  });
});

describe("Google Calendar's lasting connections", () => {
  const A = { id: "me@gmail.com", calendars: [{ id: "me@gmail.com", name: "me@gmail.com", primary: true, read: true }] };
  const acct = (id = A.id) => googleAccounts(st().google).find((a) => a.id === id)!;
  const connect = (extra: Partial<typeof A> & { pass?: string } = {}) =>
    st().updateGoogle({ enabled: true, accounts: [{ ...A, ...extra }], tasksAccount: A.id });

  it("renews quietly from the account's pass when signed in", async () => {
    await signIn();
    connect({ pass: "p1" });
    expect(hasValidToken(A.id)).toBe(false);
    expect(googleReady()).toBe(true);
    expect(await ensureToken(acct())).toBe(true);
    expect(pass.renew).toEqual(["p1"]);
    expect(hasValidToken(A.id)).toBe(true);
    // The token now lasts the hour: no second trip to the server.
    expect(await ensureToken(acct())).toBe(true);
    expect(pass.renew).toHaveLength(1);
  });

  it("two syncs at once share one renewal", async () => {
    await signIn();
    connect({ pass: "p1" });
    await Promise.all([ensureToken(acct()), ensureToken(acct())]);
    expect(pass.renew).toHaveLength(1);
  });

  it("signed out, or as a guest, there's nothing to renew from", async () => {
    connect({ pass: "p1" });
    expect(googleReady()).toBe(false);
    expect(await ensureToken(acct())).toBe(false);
    expect(pass.renew).toEqual([]);
  });

  it("when Google has ended it, the pass is dropped and the account asks to be reconnected", async () => {
    await signIn();
    connect({ pass: "p1" });
    pass.fail = new PassGoneError("Google ended MiOS's Calendar access.");
    expect(await ensureToken(acct())).toBe(false);
    expect(acct().pass).toBeUndefined();
    expect(acct().reconnect).toBe(true);
  });

  it("a connection from before the calendar list permission asks to be reconnected once", async () => {
    await signIn();
    connect({ pass: "p1" });
    pass.scope = "https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.app.created";
    expect(await ensureToken(acct())).toBe(false);
    expect(acct().reconnect).toBe(true);
    expect(hasValidToken(A.id)).toBe(false);
  });

  it("a server hiccup keeps the pass for next time", async () => {
    await signIn();
    connect({ pass: "p1" });
    pass.fail = new Error("Couldn't reach MiOS");
    await expect(ensureToken(acct())).rejects.toThrow("Couldn't reach MiOS");
    expect(acct().pass).toBe("p1");
    expect(acct().reconnect).toBeUndefined();
  });

  it("accounts connected on two devices at once are both kept", async () => {
    await signIn();
    connect({ pass: "p1" });
    await settle();
    // This device connects a second account while the other device connects a third.
    st().updateGoogle((g) => ({ accounts: [...googleAccounts(g), { id: "work@co.com", calendars: [], pass: "p2" }] }));
    other.edit<{ accounts: { id: string }[] }>("meta", "google", (g) => ({ ...g, accounts: [...g.accounts, { id: "school@uni.edu", calendars: [], pass: "p3" }] }));
    await settle();
    expect(googleAccounts(st().google).map((a) => a.id).sort()).toEqual(["me@gmail.com", "school@uni.edu", "work@co.com"]);
    expect(acct("work@co.com").pass).toBe("p2");
    expect(acct("school@uni.edu").pass).toBe("p3");
  });

  it("deleting the MiOS account ends every Google approval", async () => {
    await signIn();
    st().updateGoogle({ enabled: true, accounts: [{ ...A, pass: "p1" }, { id: "work@co.com", calendars: [], pass: "p2" }] });
    await deleteAccount();
    expect(pass.revoke.sort()).toEqual(["p1", "p2"]);
  });
});

// ---------------------------------------------------------------------------

describe("sealing old months (history in chunks)", () => {
  /** Six tasks finished in August, one still open, and one finished in September. */
  const august = () => {
    vi.setSystemTime(new Date(2026, 7, 10, 9, 0));
    const done = ["A", "B", "C", "D", "E", "F"].map((t) => add(t));
    for (const t of done) st().setTaskState(t.id, "done");
    const open = add("Still open");
    vi.setSystemTime(new Date(2026, 8, 12, 9, 0));
    const sept = add("September");
    st().setTaskState(sept.id, "done");
    return { done, open, sept };
  };
  const october = () => vi.setSystemTime(new Date(2026, 9, 5, 9, 0));
  const ids = () => st().tasks.map((t) => t.id);

  it("saves August, checks it, then removes it here and from the account, with one backup and no mass-deletion notice", async () => {
    await signIn();
    const { done, open, sept } = august();
    await settle();
    expect(fake.col("tasks").size).toBe(8);
    const eventsBefore = st().events.length;
    october();
    const report = await sealOldMonths();
    await settle();

    expect(report).toEqual({ saved: ["2026-08-1"], cleared: ["2026-08"] });
    const chunk = JSON.parse(fake.chunks.get("2026-08-1")!);
    expect(chunk.details.tasks.map((t: Task) => t.id).sort()).toEqual(done.map((t) => t.id).sort());
    // Gone from the recent part, here and in the account; the open task and September stay.
    expect(ids().sort()).toEqual([open.id, sept.id].sort());
    expect([...fake.col("tasks").keys()].sort()).toEqual([open.id, sept.id].sort());
    // The open task's events stay with it.
    expect(st().events.some((e) => "taskId" in e && e.taskId === open.id)).toBe(true);
    expect(st().events.length + chunk.details.events.length).toBe(eventsBefore);
    expect(fake.backups.map((b) => b.reason)).toEqual(["Before filing away old months"]);
    expect(useAccount.getState().notice).toBeUndefined();
    expect(useAccount.getState().phase).toBe("synced");
    // Readers now take August from the stored chunk.
    const now = sealedNowFor({ ...st(), now: Date.now() });
    expect(now.ready).toBe(true);
    expect(now.sealed?.all.totals).toEqual(chunk.summary.totals);
  });

  it("running again changes nothing; a task that arrives late for August goes in a second chunk", async () => {
    await signIn();
    august();
    await settle();
    october();
    await sealOldMonths();
    await settle();
    expect(await sealOldMonths()).toEqual({ saved: [], cleared: [] });
    // Another device still had a finished August task, and syncs it now.
    other.put("tasks", "late", { ...JSON.parse(JSON.stringify(st().tasks[0])), id: "late", title: "Late", state: "done", completedAt: new Date(2026, 7, 20).toISOString() });
    await settle();
    expect(ids()).toContain("late");
    const report = await sealOldMonths();
    await settle();
    expect(report.saved).toEqual(["2026-08-2"]);
    expect(ids()).not.toContain("late");
    expect(JSON.parse(fake.chunks.get("2026-08-2")!).details.tasks.map((t: Task) => t.id)).toEqual(["late"]);
  });

  it("removes nothing if the saved month doesn't read back whole", async () => {
    await signIn();
    august();
    await settle();
    october();
    fake.chunkState.readBackDrops = true;
    await expect(sealOldMonths()).rejects.toThrow(/didn't read back whole/);
    expect(st().tasks).toHaveLength(8);
    // The next run finds the chunk, saves only what it lacks, and then removes it all.
    fake.chunkState.readBackDrops = false;
    const report = await sealOldMonths();
    await settle();
    expect(report.cleared).toEqual(["2026-08"]);
    expect(st().tasks).toHaveLength(2);
  });

  it("seals nothing if the first backup can't be saved", async () => {
    await signIn();
    august();
    await settle();
    october();
    fake.chunkState.backupFails = true;
    expect((await sealOldMonths()).skipped).toMatch(/backup/);
    expect(fake.chunks.size).toBe(0);
    expect(st().tasks).toHaveLength(8);
  });

  it("another device's sealing arrives here without a mass-deletion backup", async () => {
    await signIn();
    const { done } = august();
    await settle();
    october();
    other.removeAll(
      "tasks",
      done.map((t) => t.id),
    );
    await settle();
    expect(st().tasks).toHaveLength(2);
    expect(fake.backups).toHaveLength(0);
  });

  it("deleting recent tasks in bulk is still guarded", async () => {
    await signIn();
    october();
    const six = ["A", "B", "C", "D", "E", "F"].map((t) => add(t));
    for (const t of six) st().setTaskState(t.id, "done");
    await settle();
    other.removeAll(
      "tasks",
      six.map((t) => t.id),
    );
    await settle();
    expect(fake.backups.map((b) => b.reason)).toEqual(["This device's copy, before another device deleted 6 tasks"]);
  });

  it("Erase everything with sealed months: confirms it's them, then deletes the chunks", async () => {
    const { eraseSealedMonths } = await import("../account");
    await signIn();
    august();
    await settle();
    october();
    await sealOldMonths();
    await settle();
    expect(fake.chunks.size).toBe(1);
    await eraseSealedMonths("pw");
    expect(fake.chunks.size).toBe(0);
    expect(useChunks.getState().heads).toEqual([]);
  });

  it("Import adds a file's months to the ones already there, and changes none", async () => {
    await signIn();
    august();
    await settle();
    october();
    await sealOldMonths();
    await settle();
    const exported = await allSealedChunks();
    expect(exported.map((c) => c.id)).toEqual(["2026-08-1"]);
    // The same file again: nothing new.
    expect(await addChunks("u1", exported)).toEqual([]);
    // A file with one task more for August, and a July of its own.
    const extra = { ...exported[0].details.tasks[0], id: "from-file" };
    const july = { ...exported[0], id: "2026-07-1", month: "2026-07", details: { events: [], tasks: [{ ...extra, id: "july", completedAt: new Date(2026, 6, 3).toISOString() }], medLogs: [] } };
    const aug = { ...exported[0], details: { ...exported[0].details, tasks: [...exported[0].details.tasks, extra] } };
    expect(await addChunks("u1", [aug, july])).toEqual(["2026-07-1", "2026-08-2"]);
    expect(JSON.parse(fake.chunks.get("2026-08-2")!).details.tasks.map((t: Task) => t.id)).toEqual(["from-file"]);
    expect(JSON.parse(fake.chunks.get("2026-08-1")!).details.tasks).toHaveLength(6);
  });

  it("tells sealing's removals from other deletions", () => {
    vi.setSystemTime(new Date(2026, 9, 5, 9, 0)); // August is sealed; September isn't yet
    const done = (completedAt: string) => JSON.stringify({ state: "done", completedAt });
    expect(isSealedRemoval("tasks", "a", done(new Date(2026, 7, 31, 20).toISOString()))).toBe(true);
    expect(isSealedRemoval("tasks", "a", done(new Date(2026, 8, 1, 9).toISOString()))).toBe(false);
    expect(isSealedRemoval("tasks", "a", JSON.stringify({ state: "ready" }))).toBe(false);
    expect(isSealedRemoval("tasks", "a", undefined)).toBe(false);
    expect(isSealedRemoval("events", "2026-08-20", undefined)).toBe(true);
    expect(isSealedRemoval("events", "2026-09-02", undefined)).toBe(false);
    expect(isSealedRemoval("medLogs", "m", JSON.stringify({ day: "2026-08-31" }))).toBe(true);
    expect(isSealedRemoval("medLogs", "m", JSON.stringify({ day: "2026-09-01" }))).toBe(false);
    expect(isSealedRemoval("calendarEvents", "x", "{}")).toBe(false);
  });
});

describe("a sealed month's AI conclusion", () => {
  /** What MiOS's AI service answers, and what it was sent. */
  const ai = { reply: null as unknown, sent: [] as { kind: string; payload: unknown; context: { notes: string[] } }[] };
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    ai.sent = [];
    ai.reply = { ok: true, result: { conclusion: "They moved up to teen stage and kept finishing tasks." }, mock: false };
    globalThis.fetch = (async (_url: string, init: { body: string }) => {
      ai.sent.push(JSON.parse(init.body));
      return { json: async () => ai.reply };
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** August with a stage change (a month that stands out), or without one. */
  const august = (standsOut = true) => {
    vi.setSystemTime(new Date(2026, 7, 10, 9, 0));
    for (const title of ["Essay draft", "B", "C"]) st().setTaskState(add(title).id, "done");
    if (standsOut) st().setStage("teen", "manual");
  };
  const october = (day = 5) => vi.setSystemTime(new Date(2026, 9, day, 9, 0));
  const saved = () => JSON.parse(fake.chunks.get("2026-08-1")!).summary;

  it("is written from the numbers only and saved in the month's chunk", async () => {
    await signIn();
    august();
    await settle();
    october();
    await sealOldMonths();
    expect(ai.sent).toHaveLength(1);
    expect(ai.sent[0].kind).toBe("conclusion");
    expect(ai.sent[0].context.notes).toEqual([]);
    expect(JSON.stringify(ai.sent[0].payload)).not.toContain("Essay draft");
    expect(saved().conclusion).toBe("They moved up to teen stage and kept finishing tasks.");
  });

  it("isn't asked for when nothing stood out", async () => {
    await signIn();
    august(false);
    await settle();
    october();
    await sealOldMonths();
    expect(ai.sent).toHaveLength(0);
    expect(saved().conclusion).toBeUndefined();
  });

  it("isn't asked for at adult stage", async () => {
    await signIn();
    august();
    st().setStage("adult", "manual");
    await settle();
    october();
    await sealOldMonths();
    expect(ai.sent).toHaveLength(0);
    expect(saved().conclusion).toBeUndefined();
  });

  it("a demo answer isn't kept", async () => {
    await signIn();
    august();
    await settle();
    october();
    ai.reply = { ok: true, result: { conclusion: "Demo answer." }, mock: true };
    await sealOldMonths();
    expect(fake.chunks.has("2026-08-1")).toBe(true);
    expect(saved().conclusion).toBeUndefined();
  });

  it("if the AI can't answer, sealing waits a few days, then goes ahead without one", async () => {
    await signIn();
    august();
    await settle();
    october();
    ai.reply = { ok: false, error: "daily_limit", message: "Today's AI requests are used up." };
    expect((await sealOldMonths()).skipped).toMatch(/conclusion/);
    expect(fake.chunks.size).toBe(0);
    expect(st().tasks).toHaveLength(3);
    october(5 + CONCLUSION_WAIT_DAYS - 1);
    expect((await sealOldMonths()).skipped).toMatch(/conclusion/);
    expect(fake.chunks.size).toBe(0);
    october(5 + CONCLUSION_WAIT_DAYS);
    const report = await sealOldMonths();
    expect(report.saved).toEqual(["2026-08-1"]);
    expect(saved().conclusion).toBeUndefined();
    expect(storage.has("mios:conclusion-wait")).toBe(false);
  });

  it("an answer on a later day is kept", async () => {
    await signIn();
    august();
    await settle();
    october();
    ai.reply = { ok: false, error: "unavailable", message: "Couldn't reach MiOS's AI service." };
    await sealOldMonths();
    ai.reply = { ok: true, result: { conclusion: "Back on track." }, mock: false };
    october(6);
    await sealOldMonths();
    expect(saved().conclusion).toBe("Back on track.");
  });
});

describe("today's repeat day, on a device that hasn't heard yet", () => {
  const dayOf = (ms: number) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  /** A daily repeat made yesterday, then this device closed until this morning. */
  const yesterdaysRepeat = async () => {
    await signIn();
    const first = st().addRepeatingTask({ title: "Stretch", mode: "daily-life", priority: 3 }, { kind: "daily" });
    await settle();
    stopWatch?.();
    tick(60 * 24);
    const seriesId = first.repeat!.seriesId;
    const day = dayOf(Date.now());
    return { seriesId, day, id: `repeat-${seriesId}-${day}` };
  };
  /** Today's day as the other device made it an hour ago. */
  const theirs = (seriesId: string, day: string, id: string): Task => {
    const made = new Date(Date.now() - 60 * 60_000).toISOString();
    return { ...st().tasks[0], id, repeat: { seriesId, day }, createdAt: made, updatedAt: made, stateChangedAt: made, state: "ready", actualMinutes: 0, completedAt: undefined };
  };
  const reopen = async () => {
    stopWatch = startAccountWatch();
    fake.state.account!(ME);
    await settle();
    st().dropDuplicateDays();
    await settle();
  };

  it("finished on the other device: this device's fresh copy doesn't undo it", async () => {
    const { seriesId, day, id } = await yesterdaysRepeat();
    const done = new Date(Date.now() - 30 * 60_000).toISOString();
    other.quietPut("tasks", id, { ...theirs(seriesId, day, id), state: "done", completedAt: done, stateChangedAt: done, updatedAt: done, actualMinutes: 20 });
    // Made here before the account was heard from (a tab back from sleep, or older code).
    st().runDaily();
    expect(task(id)?.state).toBe("ready");
    await reopen();
    expect(task(id)?.state).toBe("done");
    expect(remoteTask(id)?.state).toBe("done");
  });

  it("deleted on the other device: it stays deleted", async () => {
    const { seriesId, day, id } = await yesterdaysRepeat();
    const gone = theirs(seriesId, day, id);
    other.quietPut("archive", id, { task: gone, reason: "deleted", at: new Date(Date.now() - 30 * 60_000).toISOString() });
    st().runDaily();
    expect(task(id)).toBeDefined();
    await reopen();
    expect(task(id)).toBeUndefined();
    expect(remoteTask(id)).toBeUndefined();
    expect(st().archive.map((a) => a.task.id)).toContain(id);
  });

  it("finished there while this device, listening, made its own copy at the same moment: it ends finished", async () => {
    const { seriesId, day, id } = await yesterdaysRepeat();
    stopWatch = startAccountWatch();
    fake.state.account!(ME);
    await settle();
    st().runDaily();
    const done = new Date(Date.now() - 60_000).toISOString();
    other.put("tasks", id, { ...theirs(seriesId, day, id), state: "done", completedAt: done, stateChangedAt: done, updatedAt: done, actualMinutes: 20 });
    await settle();
    expect(task(id)?.state).toBe("done");
    expect(remoteTask(id)?.state).toBe("done");
  });

  it("not made until this browser has heard from the account", async () => {
    const { heardFromAccount } = await import("../account");
    const signedIn = { status: "signed-in" as const, account: ME };
    expect(heardFromAccount({ status: "loading", account: null, phase: "off" })).toBe(false);
    expect(heardFromAccount({ status: "guest", account: null, phase: "off" })).toBe(true);
    expect(heardFromAccount({ ...signedIn, phase: "starting" })).toBe(false);
    expect(heardFromAccount({ ...signedIn, phase: "choose" })).toBe(false);
    expect(heardFromAccount({ ...signedIn, phase: "synced" })).toBe(true);
    expect(heardFromAccount({ ...signedIn, phase: "error" })).toBe(true);
    expect(heardFromAccount({ ...signedIn, account: { ...ME, verified: false }, phase: "off" })).toBe(true);
  });
});
