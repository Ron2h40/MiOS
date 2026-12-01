import type { GEvent } from "./mapping";
import { GOOGLE_SCOPES } from "./scopes";

/**
 * E2: talking to Google from the browser, with Google Identity Services.
 * Google's access token lasts about an hour; it's kept in this browser until
 * then, so a reload or a new visit within the hour doesn't ask again. It's
 * removed on Disconnect and on sign-out.
 *  - Guests use the token model: no server, and a click about once an hour.
 *  - Signed-in people (when the server is set up) use the code model: the
 *    server keeps the connection alive (see ./server.ts and ./renew.ts).
 */

export { GOOGLE_SCOPES };

const API = "https://www.googleapis.com/calendar/v3";
const GIS_SRC = "https://accounts.google.com/gsi/client";

export const googleClientId = (): string | undefined => process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || undefined;

// ---------------------------------------------------------------------------
// Sign-in (token model)
// ---------------------------------------------------------------------------

interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface TokenClient {
  requestAccessToken(overrides?: { prompt?: string }): void;
}

interface CodeResponse {
  code?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GoogleOAuth2 {
  initCodeClient(config: {
    client_id: string;
    scope: string;
    ux_mode: "popup";
    select_account?: boolean;
    callback: (r: CodeResponse) => void;
    error_callback?: (e: { type: string; message?: string }) => void;
  }): { requestCode(): void };
  initTokenClient(config: {
    client_id: string;
    scope: string;
    callback: (r: TokenResponse) => void;
    error_callback?: (e: { type: string; message?: string }) => void;
  }): TokenClient;
  revoke(token: string, done?: () => void): void;
  hasGrantedAllScopes(r: TokenResponse, ...scopes: string[]): boolean;
}

declare global {
  interface Window {
    google?: { accounts?: { oauth2?: GoogleOAuth2 } };
  }
}

let gisLoading: Promise<GoogleOAuth2> | null = null;

const loadGis = (): Promise<GoogleOAuth2> => {
  if (window.google?.accounts?.oauth2) return Promise.resolve(window.google.accounts.oauth2);
  gisLoading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = GIS_SRC;
    script.async = true;
    script.onload = () => (window.google?.accounts?.oauth2 ? resolve(window.google.accounts.oauth2) : reject(new Error("Google sign-in didn't load.")));
    script.onerror = () => {
      gisLoading = null;
      reject(new Error("Couldn't reach Google sign-in. Check your connection."));
    };
    document.head.appendChild(script);
  });
  return gisLoading;
};

/** Load the sign-in library early, so the Connect click can open the popup right away. */
export const preloadGoogle = () => {
  void loadGis().catch(() => {});
};

type Token = { value: string; expiresAt: number };

const TOKEN_KEY = "mios:google-token";
let token: Token | null = null;
let loaded = false;

/** The token, read from this browser once per page. Expired ones are dropped. */
const current = (): Token | null => {
  if (!loaded) {
    loaded = true;
    try {
      const saved = JSON.parse(localStorage.getItem(TOKEN_KEY) ?? "null") as Token | null;
      if (saved && typeof saved.value === "string" && saved.expiresAt > Date.now()) token = saved;
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      token = null;
    }
  }
  return token;
};

const setToken = (t: Token | null) => {
  token = t;
  loaded = true;
  try {
    if (t) localStorage.setItem(TOKEN_KEY, JSON.stringify(t));
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage blocked: the token still works for this page.
  }
};

/** Keep an access token the server handed over (see ./renew.ts). */
export const saveToken = (accessToken: string, expiresIn: number) =>
  setToken({ value: accessToken, expiresAt: Date.now() + expiresIn * 1000 });

/** On sign-out: forget the token here, without revoking MiOS's access in Google. */
export const forgetGoogleToken = () => setToken(null);

export const hasValidToken = () => {
  const t = current();
  return !!t && t.expiresAt > Date.now() + 60_000;
};

export class GoogleAuthError extends Error {}

const popupError = (e: { type: string; message?: string }) =>
  new GoogleAuthError(
    e.type === "popup_closed"
      ? "The Google window was closed."
      : e.type === "popup_failed_to_open"
        ? "Your browser blocked the Google window. Allow pop-ups for this site."
        : e.message || "Google sign-in failed.",
  );

/**
 * Ask Google for an access token. Call from a click: Google shows a popup.
 * Once the user has agreed, later calls close the popup by themselves.
 */
export const requestToken = async (clientId: string, prompt: "" | "consent" | "select_account" = ""): Promise<void> => {
  const oauth2 = await loadGis();
  await new Promise<void>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_SCOPES,
      callback: (r) => {
        if (r.error || !r.access_token) return reject(new GoogleAuthError(r.error_description || r.error || "Google sign-in failed."));
        const scopes = GOOGLE_SCOPES.split(" ");
        if (!oauth2.hasGrantedAllScopes(r, scopes[0], ...scopes.slice(1))) {
          return reject(new GoogleAuthError("MiOS needs both calendar permissions to sync. Please tick both boxes."));
        }
        setToken({ value: r.access_token, expiresAt: Date.now() + Number(r.expires_in ?? 3600) * 1000 });
        resolve();
      },
      error_callback: (e) => reject(popupError(e)),
    });
    client.requestAccessToken({ prompt });
  });
};

/**
 * Signed-in people: ask Google for a one-time code (call from a click: Google
 * shows a popup). The server trades it for a connection that lasts.
 */
export const requestCode = async (clientId: string, chooseAccount: boolean): Promise<string> => {
  const oauth2 = await loadGis();
  return new Promise<string>((resolve, reject) => {
    const client = oauth2.initCodeClient({
      client_id: clientId,
      scope: GOOGLE_SCOPES,
      ux_mode: "popup",
      select_account: chooseAccount,
      callback: (r) => {
        if (r.error || !r.code) return reject(new GoogleAuthError(r.error_description || r.error || "Google sign-in failed."));
        resolve(r.code);
      },
      error_callback: (e) => reject(popupError(e)),
    });
    client.requestCode();
  });
};

/** Forget the token and tell Google to revoke MiOS's access. */
export const revokeGoogle = async (): Promise<void> => {
  const t = current()?.value;
  setToken(null);
  if (!t) return;
  const oauth2 = await loadGis().catch(() => null);
  await new Promise<void>((resolve) => (oauth2 ? oauth2.revoke(t, resolve) : resolve()));
};

// ---------------------------------------------------------------------------
// Calendar API
// ---------------------------------------------------------------------------

export class GoogleApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const call = async <T>(path: string, init: RequestInit = {}, attempt = 0): Promise<T> => {
  if (!hasValidToken()) throw new GoogleAuthError("Google sign-in expired.");
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${current()!.value}`, "Content-Type": "application/json", ...init.headers },
  });
  if (res.status === 401) {
    setToken(null);
    throw new GoogleAuthError("Google sign-in expired.");
  }
  // Rate limits: back off and retry a few times (Google's advice).
  if ((res.status === 429 || res.status === 403) && attempt < 3) {
    const body = await res.clone().json().catch(() => null);
    const reason = body?.error?.errors?.[0]?.reason ?? "";
    if (res.status === 429 || /rateLimit|usageLimit/i.test(reason)) {
      await sleep(2 ** attempt * 1000 + Math.random() * 500);
      return call<T>(path, init, attempt + 1);
    }
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new GoogleApiError(res.status, body?.error?.message ?? `Google Calendar error ${res.status}`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
};

const enc = encodeURIComponent;

export const createCalendar = (summary: string, timeZone: string) =>
  call<{ id: string }>("/calendars", {
    method: "POST",
    body: JSON.stringify({ summary, description: "Tasks planned in MiOS. MiOS keeps this calendar up to date.", timeZone }),
  });

export const getCalendar = (id: string) => call<{ id: string }>(`/calendars/${enc(id)}`);

export interface ListResult {
  items: GEvent[];
  nextSyncToken?: string;
}

/**
 * Every event page by page. Pass a sync token for "what changed since last
 * time", or timeMin for a first full read. Google answers 410 when a sync
 * token is too old; the caller then starts over with a full read.
 */
export const listEvents = async (calendarId: string, opts: { syncToken?: string; timeMin?: string }): Promise<ListResult> => {
  const items: GEvent[] = [];
  let pageToken: string | undefined;
  let nextSyncToken: string | undefined;
  do {
    const q = new URLSearchParams({ singleEvents: "true", maxResults: "250" });
    if (opts.syncToken) q.set("syncToken", opts.syncToken);
    else if (opts.timeMin) q.set("timeMin", opts.timeMin);
    if (pageToken) q.set("pageToken", pageToken);
    const page = await call<{ items?: GEvent[]; nextPageToken?: string; nextSyncToken?: string }>(
      `/calendars/${enc(calendarId)}/events?${q}`,
    );
    items.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
    nextSyncToken = page.nextSyncToken ?? nextSyncToken;
  } while (pageToken);
  return { items, nextSyncToken };
};

export const insertEvent = (calendarId: string, body: object & { id: string }) =>
  call<GEvent>(`/calendars/${enc(calendarId)}/events`, { method: "POST", body: JSON.stringify(body) });

/** Full replace; also brings back an event the user deleted (status "confirmed"). */
export const updateEvent = (calendarId: string, id: string, body: object) =>
  call<GEvent>(`/calendars/${enc(calendarId)}/events/${enc(id)}`, {
    method: "PUT",
    body: JSON.stringify({ ...body, status: "confirmed" }),
  });

export const deleteEvent = (calendarId: string, id: string) =>
  call<void>(`/calendars/${enc(calendarId)}/events/${enc(id)}`, { method: "DELETE" });
