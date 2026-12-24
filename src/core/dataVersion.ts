/**
 * Which version of the shared data rules this code follows. The website always
 * runs the newest code, but an installed app keeps the rules it was built with
 * until it's updated. Before syncing, an app asks the website (GET
 * /api/data-version) whether its rules are still safe to save with.
 *
 * Raise DATA_VERSION when something about saving or syncing changes in a way
 * apps should know about. Raise OLDEST_SAFE_VERSION only when an older app
 * could damage newer data: those apps stop syncing until they're updated.
 * New optional fields need neither, since unknown fields are kept.
 *
 * 2: count-only events (see events.ts). An app on 1 keeps them safely.
 */
export const DATA_VERSION = 2;
export const OLDEST_SAFE_VERSION = 1;

export interface DataVersionAnswer {
  version: number;
  oldestSafe: number;
}

/**
 * May an app built with `mine` sync? "unknown" when the website's answer can't
 * be used (offline, or an unexpected reply): go by the last answer that could.
 */
export const maySync = (answer: unknown, mine: number = DATA_VERSION): "yes" | "no" | "unknown" => {
  const oldest = (answer as Partial<DataVersionAnswer> | null | undefined)?.oldestSafe;
  if (typeof oldest !== "number" || !Number.isInteger(oldest) || oldest < 1) return "unknown";
  return mine >= oldest ? "yes" : "no";
};
