/**
 * Settling one item changed on two devices, field by field, like git does
 * for lines: a field changed on one side only takes that change; a field
 * changed on both takes the newer side. Needs the item as it was at the last
 * sync (`base`); without it, every differing field counts as changed on both.
 */

type Obj = Record<string, unknown>;

/** JSON with object keys sorted, so the same value always compares equal. */
const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Obj).sort(([a], [b]) => a.localeCompare(b))) : x,
  );
const same = (a: unknown, b: unknown) => stable(a) === stable(b);
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

export interface FieldRules {
  /** When both sides changed the same field: which side is newer (an ISO time). Ties go to the account's copy. */
  stamp?: (o: Obj) => string | undefined;
  /** Fields that only make sense together (a task's status): taken as a group from one side. */
  groups?: { fields: readonly string[]; stamp: (o: Obj) => string | undefined }[];
  /** Lists of items with an `id`, merged item by item (blockers, steps). */
  lists?: readonly string[];
}

/** Which side wins a clash: the one with the later stamp; the account's copy on a tie. */
const newerIsLocal = (local: Obj, remote: Obj, stamp?: (o: Obj) => string | undefined): boolean => {
  const l = stamp?.(local) ?? "";
  const r = stamp?.(remote) ?? "";
  return l > r;
};

/** Merge lists of `{ id }` items: adds and removals from both sides, and each item settled on its own. */
const mergeList = (base: unknown, local: unknown, remote: unknown, localWins: boolean): unknown[] => {
  const asMap = (v: unknown) => new Map((Array.isArray(v) ? v : []).filter(isObj).map((x) => [String(x.id), x]));
  const b = asMap(base);
  const l = asMap(local);
  const r = asMap(remote);
  // The account's order, then anything only this device has, in its order.
  const ids = [...new Set([...r.keys(), ...l.keys()])];
  const out: unknown[] = [];
  for (const id of ids) {
    const bi = b.get(id);
    const li = l.get(id);
    const ri = r.get(id);
    if (li === undefined || ri === undefined) {
      const kept = li ?? ri;
      // Removed on one side: gone, unless the other side changed it since.
      if (bi !== undefined && same(kept, bi)) continue;
      out.push(kept);
      continue;
    }
    if (same(li, ri) || same(ri, bi)) out.push(li);
    else if (same(li, bi)) out.push(ri);
    else out.push(localWins ? li : ri);
  }
  return out;
};

/** Merge two versions of one object, against how it was at the last sync. */
export const mergeObjects = (base: Obj | undefined, local: Obj, remote: Obj, rules: FieldRules = {}): Obj => {
  const b = base ?? {};
  const localWins = newerIsLocal(local, remote, rules.stamp);
  const out: Obj = {};
  const done = new Set<string>();

  for (const g of rules.groups ?? []) {
    const changed = (side: Obj) => g.fields.some((f) => !same(side[f], b[f]));
    const lc = base !== undefined ? changed(local) : true;
    const rc = base !== undefined ? changed(remote) : true;
    const from = lc && rc ? (newerIsLocal(local, remote, g.stamp) ? local : remote) : lc ? local : remote;
    for (const f of g.fields) {
      if (from[f] !== undefined) out[f] = from[f];
      done.add(f);
    }
  }

  const keys = new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(b)]);
  for (const k of keys) {
    if (done.has(k)) continue;
    const [bv, lv, rv] = [b[k], local[k], remote[k]];
    let v: unknown;
    if (same(lv, rv)) v = lv;
    else if (base !== undefined && same(lv, bv)) v = rv;
    else if (base !== undefined && same(rv, bv)) v = lv;
    else if (rules.lists?.includes(k)) v = mergeList(bv, lv, rv, localWins);
    else v = localWins ? lv : rv;
    if (v !== undefined) out[k] = v;
  }
  return out;
};

/**
 * A sync merge (local JSON, account JSON, id, last-synced JSON) that settles
 * objects field by field. Anything that isn't an object falls back to the
 * account's copy.
 */
export const fieldMerge =
  (rules: FieldRules = {}) =>
  (local: string, remote: string, _id: string, base?: string): string => {
    try {
      const l: unknown = JSON.parse(local);
      const r: unknown = JSON.parse(remote);
      const b: unknown = base === undefined ? undefined : JSON.parse(base);
      if (!isObj(l) || !isObj(r)) return remote;
      return JSON.stringify(mergeObjects(isObj(b) ? b : undefined, l, r, rules));
    } catch {
      return remote;
    }
  };

/** A task: its status fields move together, taken from whichever side changed the status last. */
export const TASK_RULES: FieldRules = {
  stamp: (t) => t.updatedAt as string | undefined,
  groups: [
    {
      fields: ["state", "actualMinutes", "runningSince", "pausedAt", "completedAt", "stateChangedAt"],
      stamp: (t) => t.stateChangedAt as string | undefined,
    },
  ],
  lists: ["blockedBy", "steps", "research"],
};
