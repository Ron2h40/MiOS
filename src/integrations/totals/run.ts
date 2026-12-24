import "server-only";

import { sealCutoff } from "@/core";
import { TOTALS_HEADER, weekLabel, weekNumber, weeklyTotals, type Person } from "@/core/totals";
import { listAccounts, readActivity, readWeeks, signIn, writeRows, type TotalsConfig } from "./google";

/** The week accounts opened. */
const FIRST_WEEK = weekNumber(Date.parse("2026-11-11T20:00:00Z"));
const TAB = "Weeks";
/** People read at the same time. */
const AT_ONCE = 10;

/**
 * Work out the weekly totals and put them in the sheet. Each run writes this
 * week so far and the two weeks before (a device can sync late, and week-1
 * return takes a week to know), and any weeks missed since the last run.
 * Older rows stay as they are. The first run goes back to the start. Neither
 * goes past what's still in the activity log: a month leaves it 30 days after
 * it ends.
 *
 * Costs about one read per person per active day. If anyone's log can't be
 * read, nothing is written, and the next day's run covers it.
 */
export const runTotals = async (c: TotalsConfig, vercelToken: string, now = Date.now()): Promise<{ weeks: number; accounts: number }> => {
  const token = await signIn(c, vercelToken);
  const existing = await readWeeks(c, token, TAB);
  const week = weekNumber(now);
  const written = existing.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).map((d) => weekNumber(Date.parse(`${d}T20:00:00Z`)));
  const first = Math.max(FIRST_WEEK, weekNumber(sealCutoff(now)) + 1, written.length ? Math.min(week, Math.max(...written)) - 2 : 0);

  // The week before the first, too, to compare with; and a day more, since the log's days are in UTC.
  const from = weekLabel(first - 1);
  const accounts = await listAccounts(c, token);
  const people: Person[] = [];
  for (let i = 0; i < accounts.length; i += AT_ONCE) {
    people.push(
      ...(await Promise.all(
        accounts.slice(i, i + AT_ONCE).map(async ({ uid, createdAt }) => ({ createdAt, events: await readActivity(c, token, uid, from) })),
      )),
    );
  }

  const rows = weeklyTotals(people, first, week, now);
  // A week already in the sheet keeps its row, so notes and charts beside it stay in step.
  let next = Math.max(existing.length, 1) + 1;
  await writeRows(c, token, TAB, [
    { row: 1, cells: TOTALS_HEADER },
    ...rows.map((cells) => {
      const at = existing.indexOf(String(cells[0]));
      return { row: at > 0 ? at + 1 : next++, cells };
    }),
  ]);
  return { weeks: rows.length, accounts: accounts.length };
};
