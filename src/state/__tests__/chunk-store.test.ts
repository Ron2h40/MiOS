import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildChunk, summarize, type MonthChunk } from "@/core";
import { makeTask } from "../../core/__tests__/fixtures";

/** A fake account: sealed months by uid, and counts of reads. */
const fake = vi.hoisted(() => ({
  chunks: new Map<string, Map<string, MonthChunk>>(),
  lists: 0,
  reads: 0,
}));

vi.mock("@/integrations/firebase/remote", () => ({
  listChunks: async (uid: string) => {
    fake.lists++;
    return [...(fake.chunks.get(uid)?.values() ?? [])].map(({ id, month, seq, summary, counts }) => ({ id, month, seq, summary, counts }));
  },
  readChunk: async (uid: string, id: string) => {
    fake.reads++;
    const c = fake.chunks.get(uid)?.get(id);
    if (!c) throw new Error("missing");
    return JSON.parse(JSON.stringify(c.details));
  },
  saveChunk: async (uid: string, chunk: MonthChunk) => {
    const mine = fake.chunks.get(uid) ?? new Map();
    // Like the rules: a sealed month is created once, never changed.
    if (mine.has(chunk.id)) throw Object.assign(new Error("denied"), { code: "permission-denied" });
    mine.set(chunk.id, chunk);
    fake.chunks.set(uid, mine);
  },
}));

const account = vi.hoisted(() => ({ store: null as unknown as { setState: (s: object) => void } }));
vi.mock("../account", async () => {
  const { create } = await import("zustand");
  const useAccount = create(() => ({ status: "loading" as string, account: null as null | { uid: string; verified: boolean } }));
  account.store = useAccount;
  return { useAccount };
});

const { loadChunk, loadHeads, saveSealedChunk, useChunks } = await import("../chunkStore");
const { timedExamples } = await import("../timedExamples");

const signIn = (uid: string) => account.store.setState({ status: "signed-in", account: { uid, verified: true } });
const emptyMonth = (month: string, seq = 1) => {
  const [y, m] = month.split("-").map(Number);
  const summary = summarize({ from: new Date(y, m - 1, 1).getTime(), to: new Date(y, m, 1).getTime(), events: [], tasks: [], modeOf: () => undefined });
  const t = new Date(y, m - 1, 5, 12).toISOString();
  return buildChunk(month, seq, { events: [{ type: "decision_made", at: t, stage: "teen", usedAi: false, feature: "order" }], tasks: [], medLogs: [] }, summary);
};

beforeEach(() => {
  fake.chunks.clear();
  fake.lists = fake.reads = 0;
  useChunks.setState({ owner: null, heads: null, details: {}, loading: {}, error: undefined });
  account.store.setState({ status: "loading", account: null });
});

describe("sealed months in the account", () => {
  it("waits until it's known who's signed in", async () => {
    await loadHeads();
    expect(useChunks.getState().heads).toBeNull();
    expect(fake.lists).toBe(0);
  });

  it("lists the heads once, and reads a month's details only when opened, once", async () => {
    signIn("u1");
    await saveSealedChunk(emptyMonth("2026-08"));
    await saveSealedChunk(emptyMonth("2026-09"));
    useChunks.setState({ owner: null, heads: null, details: {} });
    await loadHeads();
    await loadHeads();
    expect(fake.lists).toBe(1);
    expect(useChunks.getState().heads!.map((h) => h.id)).toEqual(["2026-08-1", "2026-09-1"]);
    expect(fake.reads).toBe(0);
    await loadChunk("2026-09-1");
    await loadChunk("2026-09-1");
    expect(fake.reads).toBe(1);
    expect(useChunks.getState().details["2026-09-1"].events).toHaveLength(1);
  });

  it("a sealed month is saved once: saving it again is refused, and a late addition is its own chunk", async () => {
    signIn("u1");
    await saveSealedChunk(emptyMonth("2026-08"));
    await expect(saveSealedChunk(emptyMonth("2026-08"))).rejects.toThrow("denied");
    await saveSealedChunk(emptyMonth("2026-08", 2));
    expect([...fake.chunks.get("u1")!.keys()]).toEqual(["2026-08-1", "2026-08-2"]);
  });

  it("another account starts from nothing", async () => {
    signIn("u1");
    await saveSealedChunk(emptyMonth("2026-08"));
    await loadHeads();
    await loadChunk("2026-08-1");
    signIn("u2");
    await loadHeads();
    expect(useChunks.getState()).toMatchObject({ owner: "u2", heads: [], details: {} });
  });

  it("a month that can't be read says so, without breaking the rest", async () => {
    signIn("u1");
    await loadHeads();
    await loadChunk("2026-07-1");
    expect(useChunks.getState().error).toBe("missing");
    expect(useChunks.getState().loading).toEqual({});
  });
});


describe("AI estimate examples", () => {
  const timed = (id: string, completedAt: string) =>
    makeTask({ id, title: id, state: "done", estimateMinutes: 10, actualMinutes: 12, completedAt });
  const monthWith = (month: string, tasks: ReturnType<typeof timed>[]) => {
    const empty = emptyMonth(month);
    return { ...empty, details: { ...empty.details, tasks } };
  };

  it("fills in from the latest sealed months when the recent part has too few", async () => {
    signIn("u1");
    await saveSealedChunk(monthWith("2026-08", [timed("aug1", "2026-08-03T10:00:00Z"), timed("aug2", "2026-08-04T10:00:00Z")]));
    await saveSealedChunk(monthWith("2026-09", [timed("sep1", "2026-09-03T10:00:00Z")]));
    useChunks.setState({ owner: null, heads: null, listed: false, details: {} });
    const recent = [timed("nov1", "2026-11-03T10:00:00Z"), timed("nov2", "2026-11-04T10:00:00Z")];
    const got = await timedExamples(recent, 4);
    expect(got.map((x) => x.taskId)).toEqual(["aug2", "sep1", "nov1", "nov2"]);
  });

  it("reads no sealed month when the recent part has enough", async () => {
    signIn("u1");
    await saveSealedChunk(monthWith("2026-09", [timed("sep1", "2026-09-03T10:00:00Z")]));
    useChunks.setState({ owner: null, heads: null, listed: false, details: {} });
    fake.reads = 0;
    const got = await timedExamples([timed("nov1", "2026-11-03T10:00:00Z"), timed("nov2", "2026-11-04T10:00:00Z")], 2);
    expect(got.map((x) => x.taskId)).toEqual(["nov1", "nov2"]);
    expect(fake.reads).toBe(0);
  });

  it("uses the recent ones when a sealed month can't be read", async () => {
    signIn("u1");
    await saveSealedChunk(monthWith("2026-09", [timed("sep1", "2026-09-03T10:00:00Z")]));
    useChunks.setState({ owner: null, heads: null, listed: false, details: {} });
    fake.chunks.get("u1")!.get("2026-09-1")!.details = undefined as never;
    const got = await timedExamples([timed("nov1", "2026-11-03T10:00:00Z")], 4);
    expect(got.map((x) => x.taskId)).toEqual(["nov1"]);
  });
});
