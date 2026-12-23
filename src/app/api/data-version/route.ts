import { DATA_VERSION, OLDEST_SAFE_VERSION, type DataVersionAnswer } from "@/core";

/** GET /api/data-version: which data rules MiOS uses now, and the oldest ones still safe to sync with. */
export function GET() {
  const answer: DataVersionAnswer = { version: DATA_VERSION, oldestSafe: OLDEST_SAFE_VERSION };
  return Response.json(answer, { headers: { "Cache-Control": "no-store" } });
}
