import { timingSafeEqual } from "node:crypto";
import { totalsConfig, TotalsError } from "@/integrations/totals/google";
import { runTotals } from "@/integrations/totals/run";

/**
 * POST /api/totals: the daily job (see vercel.json) that adds up the success
 * metrics. Only Vercel's scheduler can start it: it sends CRON_SECRET. The
 * answer says how it went, never the numbers.
 */

const fromScheduler = (req: Request): boolean => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
};

export async function POST(req: Request) {
  if (!fromScheduler(req)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  const config = totalsConfig();
  const vercelToken = req.headers.get("x-vercel-oidc-token");
  if (!config || !vercelToken) return Response.json({ ok: false, error: "not_set_up" }, { status: 501 });
  try {
    return Response.json({ ok: true, ...(await runTotals(config, vercelToken)) });
  } catch (e) {
    const error = e instanceof TotalsError ? e.message : "unexpected error";
    console.error("Daily totals:", error);
    return Response.json({ ok: false, error }, { status: 502 });
  }
}
