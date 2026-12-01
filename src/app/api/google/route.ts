import { verifyIdToken } from "@/ai/server/identity";
import { connectWithCode, PassError, passConfigured, renewWithPass, revokePass, secretAccepted } from "@/integrations/google/server";

/**
 * /api/google: keeps Google Calendar connected for signed-in people.
 *  GET  → { renew: boolean, problem? } whether this server is set up for it
 *         (and Google accepts its client secret: if not, everyone keeps the
 *         hourly click instead of a Connect that always fails).
 *  POST { action: "connect", code } → { ok, accessToken, expiresIn, pass }
 *  POST { action: "renew", pass }   → { ok, accessToken, expiresIn }
 *  POST { action: "revoke", pass }  → { ok }
 * Every POST needs the person's Firebase sign-in token (Authorization: Bearer).
 */

const MAX_FIELD = 8_000;

const fail = (error: string, message: string, status: number) => Response.json({ ok: false, error, message }, { status });

export async function GET() {
  if (!passConfigured()) return Response.json({ renew: false, problem: "not_set_up" });
  if (!(await secretAccepted())) return Response.json({ renew: false, problem: "secret_rejected" });
  return Response.json({ renew: true });
}

export async function POST(req: Request) {
  if (!passConfigured()) return fail("not_set_up", "Keeping Calendar connected isn't set up on this server.", 501);

  const bearer = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ?? "";
  const caller = await verifyIdToken(bearer);
  if (!caller) return fail("signed_out", "Sign in to keep Calendar connected.", 401);
  if (!caller.verified) return fail("unverified", "Verify your email first.", 403);

  let body: { action?: unknown; code?: unknown; pass?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return fail("bad_request", "Unreadable request.", 400);
  }
  const text = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= MAX_FIELD ? v : null);

  try {
    switch (body.action) {
      case "connect": {
        const code = text(body.code);
        if (!code) return fail("bad_request", "Missing code.", 400);
        return Response.json({ ok: true, ...(await connectWithCode(code, caller.uid)) });
      }
      case "renew": {
        const pass = text(body.pass);
        if (!pass) return fail("bad_request", "Missing pass.", 400);
        return Response.json({ ok: true, ...(await renewWithPass(pass, caller.uid)) });
      }
      case "revoke": {
        const pass = text(body.pass);
        if (!pass) return fail("bad_request", "Missing pass.", 400);
        await revokePass(pass, caller.uid);
        return Response.json({ ok: true });
      }
      default:
        return fail("bad_request", "Unknown action.", 400);
    }
  } catch (e) {
    if (e instanceof PassError) {
      const status = e.code === "google" ? 502 : e.code === "not_set_up" ? 501 : 400;
      return fail(e.code, e.message, status);
    }
    return fail("server", "Something went wrong keeping Calendar connected.", 500);
  }
}
