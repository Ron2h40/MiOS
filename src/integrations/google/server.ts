import "server-only";

import { EncryptJWT, jwtDecrypt, base64url } from "jose";
import { hasAllGoogleScopes } from "./scopes";

/**
 * Google Calendar without the hourly click (signed-in people only).
 *
 * Connecting sends an authorization code here. The server trades it for
 * Google's long-lasting refresh token, seals that token (AES-256-GCM, with a
 * key only the server has, bound to the person's uid) and hands the sealed
 * "pass" back. The browser keeps the pass with the account's data. When the
 * hourly access token runs out, the browser sends the pass back and gets a
 * fresh access token. The server stores nothing.
 */

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

export class PassError extends Error {
  constructor(
    readonly code: "not_set_up" | "bad_pass" | "expired" | "no_refresh" | "missing_scopes" | "google",
    message: string,
  ) {
    super(message);
  }
}

const config = () => {
  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  const rawKey = process.env.GOOGLE_PASS_KEY;
  if (!clientId || !secret || !rawKey) return null;
  let key: Uint8Array;
  try {
    key = base64url.decode(rawKey.trim());
  } catch {
    return null;
  }
  return key.length === 32 ? { clientId, secret, key } : null;
};

/** Whether this server can keep Calendar connected (the secret and the key are set). */
export const passConfigured = (): boolean => config() !== null;

const need = () => {
  const c = config();
  if (!c) throw new PassError("not_set_up", "Keeping Calendar connected isn't set up on this server.");
  return c;
};

const CHECK_MS = 10 * 60_000;
let checked: { key: string; ok: boolean; at: number } | null = null;

/**
 * Whether Google accepts the client secret. Trades a made-up code: Google
 * answers "invalid_client" when the secret is wrong, and "invalid_grant" (a bad
 * code) when it's right. Remembered for 10 minutes. A failed check (Google
 * unreachable) counts as fine, so a hiccup doesn't switch the feature off.
 */
export const secretAccepted = async (): Promise<boolean> => {
  const c = config();
  if (!c) return false;
  const key = `${c.clientId}:${c.secret}`;
  if (checked && checked.key === key && Date.now() - checked.at < CHECK_MS) return checked.ok;
  let ok = true;
  try {
    const { data } = await postForm(TOKEN_URL, {
      code: "mios-secret-check",
      client_id: c.clientId,
      client_secret: c.secret,
      redirect_uri: "postmessage",
      grant_type: "authorization_code",
    });
    ok = data.error !== "invalid_client" && data.error !== "unauthorized_client";
  } catch {
    ok = true;
  }
  checked = { key, ok, at: Date.now() };
  return ok;
};

/** Tests only. */
export const forgetSecretCheck = () => {
  checked = null;
};

/** Seal a refresh token for one person. */
export const sealPass = async (refreshToken: string, uid: string): Promise<string> => {
  const { key } = need();
  return new EncryptJWT({ rt: refreshToken })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setSubject(uid)
    .setIssuedAt()
    .encrypt(key);
};

/** Open a pass. It only opens for the person it was sealed for. */
export const openPass = async (pass: string, uid: string): Promise<string> => {
  const { key } = need();
  try {
    const { payload } = await jwtDecrypt(pass, key, { subject: uid });
    if (typeof payload.rt !== "string" || !payload.rt) throw new Error("empty");
    return payload.rt;
  } catch {
    throw new PassError("bad_pass", "This Calendar connection can't be used. Connect again.");
  }
};

interface TokenReply {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

const postForm = async (url: string, body: Record<string, string>): Promise<{ status: number; data: TokenReply }> => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as TokenReply;
  return { status: res.status, data };
};

export interface AccessToken {
  accessToken: string;
  expiresIn: number;
  /** What the token may do: an older connection may lack a newer permission. */
  scope?: string;
}

/** Revoke a token at Google. Revoking either token ends the whole grant. Best effort. */
export const revokeAtGoogle = async (token: string): Promise<void> => {
  await postForm(REVOKE_URL, { token }).catch(() => undefined);
};

/** Connect: trade the code from Google's window for an access token and a sealed pass. */
export const connectWithCode = async (code: string, uid: string): Promise<AccessToken & { pass: string }> => {
  const { clientId, secret } = need();
  const { status, data } = await postForm(TOKEN_URL, {
    code,
    client_id: clientId,
    client_secret: secret,
    // The code came from Google's popup window, not a redirect.
    redirect_uri: "postmessage",
    grant_type: "authorization_code",
  });
  if (status !== 200 || !data.access_token) {
    throw new PassError("google", data.error_description || data.error || "Google didn't accept the sign-in.");
  }
  if (!hasAllGoogleScopes(data.scope)) {
    await revokeAtGoogle(data.access_token);
    throw new PassError("missing_scopes", "MiOS needs every calendar permission to sync. Please tick all the boxes.");
  }
  if (!data.refresh_token) {
    // Google only hands out a long-lasting token on a fresh approval. Ending the
    // old approval makes the next Connect a fresh one.
    await revokeAtGoogle(data.access_token);
    throw new PassError("no_refresh", "Google needs you to approve MiOS once more. Press Connect again.");
  }
  return {
    accessToken: data.access_token,
    expiresIn: Number(data.expires_in ?? 3600),
    pass: await sealPass(data.refresh_token, uid),
  };
};

/** Renew: a fresh access token from a pass. */
export const renewWithPass = async (pass: string, uid: string): Promise<AccessToken> => {
  const { clientId, secret } = need();
  const refreshToken = await openPass(pass, uid);
  const { status, data } = await postForm(TOKEN_URL, {
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: secret,
    grant_type: "refresh_token",
  });
  if (data.error === "invalid_grant") {
    // Revoked in Google, expired (7 days while Calendar is invite-only), or the password changed.
    throw new PassError("expired", "Google ended MiOS's Calendar access. Press Sync now to connect again.");
  }
  if (status !== 200 || !data.access_token) {
    throw new PassError("google", data.error_description || data.error || "Google didn't renew the connection.");
  }
  return { accessToken: data.access_token, expiresIn: Number(data.expires_in ?? 3600), scope: data.scope };
};

/** Disconnect: end the approval at Google. */
export const revokePass = async (pass: string, uid: string): Promise<void> => {
  await revokeAtGoogle(await openPass(pass, uid));
};
