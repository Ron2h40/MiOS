import { nearBedtime, PRESETS_BY_ID, usualBedtime, type ISODateTime, type ResourceEntry, type ResourceItem } from "@/core";
import { useMios } from "@/state/store";
import { formatTime } from "@/ui/format";

/** Shown once when nicotine is logged in the hours before the person's usual bedtime. */
export const LATE_NICOTINE_NOTE = "Nicotine in the 4 hours before bed is linked to more time awake at night.";

/**
 * Log a one-tap item (a vape session with the puff count last used) and say
 * what was logged, for the toast: "Vape session (12 puffs) logged at 9:40 PM."
 * Nicotine near the usual bedtime adds the sleep note.
 */
export const logPreset = (item: ResourceItem, at?: ISODateTime): { entry: ResourceEntry; text: string } => {
  const st = useMios.getState();
  const count = item.count ? (st.settings.vapePuffs ?? item.count.perServing) : undefined;
  const entry = st.logResource(item.id, { at, ...(count !== undefined ? { count } : {}) });
  const late = !!item.nicotine && nearBedtime(Date.parse(entry.at), usualBedtime(useMios.getState().resourceEntries, PRESETS_BY_ID));
  const what = `${item.name}${count !== undefined ? ` (${count} ${item.count!.unit})` : ""}`;
  const text = `${what} logged${at ? ` at ${formatTime(entry.at)}` : ""}.${late ? ` ${LATE_NICOTINE_NOTE}` : ""}`;
  return { entry, text };
};
