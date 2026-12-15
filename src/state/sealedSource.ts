import { sealedFromData, sealedFromHeads, type ChunkHead, type SealInput, type SealedHistory } from "@/core";

/**
 * Where readers (streak, records, the stage-up check…) get sealed months
 * from. Once any month is sealed, from the stored chunk heads; before that,
 * summarized from the data still in place. The chunk store registers its
 * heads here, so the store can read them without importing it.
 */

/** null: not known yet (still being listed). */
let headsNow: () => readonly ChunkHead[] | null = () => [];

export const setHeadsSource = (fn: () => readonly ChunkHead[] | null) => {
  headsNow = fn;
};

export interface SealedNow {
  /** False until it's known whether months are sealed: nothing that acts on history (stats drops, moving up a stage) runs before. */
  ready: boolean;
  sealed: SealedHistory | null;
}

export const sealedNowFor = (input: SealInput): SealedNow => {
  const heads = headsNow();
  if (heads?.length) return { ready: true, sealed: sealedFromHeads(heads) };
  return { ready: heads !== null, sealed: sealedFromData(input) };
};
