import { idToken } from "@/integrations/firebase/auth";
import { GoogleAuthError } from "./client";

/**
 * The browser side of /api/google: keeping Google Calendar connected for
 * signed-in people (see ./server.ts). The pass is sealed on the server; the
 * browser only stores it and sends it back.
 */

/** The pass no longer works (ended in Google, expired, or another account's): connect again. */
export class PassGoneError extends GoogleAuthError {}

let supported: boolean | null = null;
let checking: Promise<boolean> | null = null;

/** Ask once per page whether the server can keep Calendar connected. */
export const checkRenewSupport = (): Promise<boolean> => {
  if (supported !== null) return Promise.resolve(supported);
  checking ??= fetch("/api/google")
    .then((r) => (r.ok ? (r.json() as Promise<{ renew?: boolean }>) : { renew: false }))
    .then((b) => (supported = b.renew === true))
    .catch(() => {
      checking = null;
      return false;
    });
  return checking;
};

/** Known without waiting (so a click can still open Google's window): null until checked. */
export const renewSupported = (): boolean | null => supported;

interface Reply {
  ok: boolean;
  error?: string;
  message?: string;
  accessToken?: string;
  expiresIn?: number;
  scope?: string;
  pass?: string;
}

const call = async (body: Record<string, string>): Promise<Reply> => {
  const token = await idToken().catch(() => null);
  if (!token) throw new GoogleAuthError("Sign in to keep Calendar connected.");
  let res: Response;
  try {
    res = await fetch("/api/google", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Couldn't reach MiOS to renew the Calendar connection.");
  }
  const reply = (await res.json().catch(() => ({ ok: false }))) as Reply;
  if (reply.ok) return reply;
  const message = reply.message || "Google Calendar didn't connect.";
  if (reply.error === "expired" || reply.error === "bad_pass") throw new PassGoneError(message);
  if (reply.error === "no_refresh" || reply.error === "missing_scopes") throw new GoogleAuthError(message);
  throw new Error(message);
};

export interface FreshToken {
  accessToken: string;
  expiresIn: number;
  /** Renewals only: what the connection may do (an older one may lack a newer permission). */
  scope?: string;
}

const fresh = (r: Reply): FreshToken => {
  if (!r.accessToken) throw new Error("Google Calendar didn't connect.");
  return { accessToken: r.accessToken, expiresIn: Number(r.expiresIn ?? 3600), ...(r.scope ? { scope: r.scope } : {}) };
};

export const connectWithCode = async (code: string): Promise<FreshToken & { pass: string }> => {
  const r = await call({ action: "connect", code });
  if (!r.pass) throw new Error("Google Calendar didn't connect.");
  return { ...fresh(r), pass: r.pass };
};

export const renewWithPass = async (pass: string): Promise<FreshToken> => fresh(await call({ action: "renew", pass }));

/** End the approval at Google. Best effort: Disconnect goes ahead either way. */
export const revokePass = async (pass: string): Promise<void> => {
  await call({ action: "revoke", pass }).catch(() => undefined);
};
