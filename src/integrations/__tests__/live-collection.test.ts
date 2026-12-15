import { afterEach, describe, expect, it, vi } from "vitest";

/** The one live query per collection that replaced "read everything, then listen" (which read the account twice). */

type Doc = { id: string; v: string; pending?: boolean };
type Snap = {
  metadata: { fromCache: boolean };
  empty: boolean;
  docs: { id: string; get: (k: string) => string; metadata: { hasPendingWrites: boolean } }[];
  docChanges: () => { type: "added" | "modified" | "removed"; doc: Snap["docs"][number] }[];
};
const fb = vi.hoisted(() => ({ next: null as null | ((s: unknown) => void), fail: null as null | ((e: Error) => void), stopped: 0 }));

vi.mock("@/integrations/firebase/client", () => ({ firestore: () => ({}) }));
vi.mock("firebase/firestore", async (orig) => ({
  ...(await orig<object>()),
  collection: () => ({}),
  onSnapshot: (_ref: unknown, _opts: unknown, next: (s: unknown) => void, fail: (e: Error) => void) => {
    fb.next = next;
    fb.fail = fail;
    return () => void fb.stopped++;
  },
}));

const { openCollection } = await import("@/integrations/firebase/remote");

const doc = (d: Doc) => ({ id: d.id, get: () => d.v, metadata: { hasPendingWrites: !!d.pending } });
const snap = (fromCache: boolean, docs: Doc[], changes: { type: "added" | "modified" | "removed"; d: Doc }[] = []): Snap => ({
  metadata: { fromCache },
  empty: !docs.length,
  docs: docs.map(doc),
  docChanges: () => changes.map((c) => ({ type: c.type, doc: doc(c.d) })),
});

afterEach(() => {
  fb.stopped = 0;
  vi.unstubAllGlobals();
});

describe("a live collection", () => {
  it("the server's first answer is the read; later changes wait for follow, then flow", async () => {
    const live = openCollection("u", "tasks", () => {});
    fb.next!(snap(false, [{ id: "a", v: "A" }, { id: "b", v: "B" }]));
    expect([...(await live.first)]).toEqual([
      ["a", "A"],
      ["b", "B"],
    ]);
    // Another device changes something while the first sync is still running: kept for later.
    fb.next!(snap(false, [], [{ type: "modified", d: { id: "a", v: "A2" } }, { type: "removed", d: { id: "b", v: "B" } }]));
    const got: unknown[] = [];
    live.follow((c) => got.push(...c));
    expect(got).toEqual([
      { id: "a", v: "A2" },
      { id: "b", v: null },
    ]);
    // This browser's own writes aren't news.
    fb.next!(snap(false, [], [{ type: "added", d: { id: "c", v: "C", pending: true } }, { type: "added", d: { id: "d", v: "D" } }]));
    expect(got.at(-1)).toEqual({ id: "d", v: "D" });
    expect(got).toHaveLength(3);
  });

  it("offline: nothing from the server fails like a server read, and stops listening", async () => {
    const live = openCollection("u", "tasks", () => {});
    fb.next!(snap(true, []));
    await expect(live.first).rejects.toMatchObject({ code: "unavailable" });
    expect(fb.stopped).toBe(1);
  });

  it("a cached answer while online waits for the server's", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    const live = openCollection("u", "tasks", () => {});
    fb.next!(snap(true, [{ id: "a", v: "old" }]));
    fb.next!(snap(false, [{ id: "a", v: "new" }]));
    expect((await live.first).get("a")).toBe("new");
  });

  it("refused before answering rejects the read; an error later goes to onError", async () => {
    const refused = openCollection("u", "meds", () => {});
    fb.fail!(Object.assign(new Error("no"), { code: "permission-denied" }));
    await expect(refused.first).rejects.toMatchObject({ code: "permission-denied" });

    const errors: Error[] = [];
    const live = openCollection("u", "tasks", (e) => errors.push(e));
    fb.next!(snap(false, []));
    await live.first;
    fb.fail!(new Error("lost"));
    expect(errors.map((e) => e.message)).toEqual(["lost"]);
  });
});
