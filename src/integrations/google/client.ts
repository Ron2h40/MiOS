import { appStorage, isDemo } from "@/state/demo";
import { MIOS_CALENDAR, type GEvent } from "./mapping";
import { GOOGLE_SCOPES, hasAllGoogleScopes } from "./scopes";

/**
 * E2: talking to Google from the browser, with Google Identity Services.
 * Several Google accounts can be connected; each has its own access token.
 * Google's access token lasts about an hour; it's kept in this browser until
 * then, so a reload or a new visit within the hour doesn't ask again. Tokens
 * are removed on Disconnect and on sign-out.
 *  - Guests use the token model: no server, and a click about once an hour.
 *  - Signed-in people (when the server is set up) use the code model: the
 *    server keeps the connection alive (see ./server.ts and ./renew.ts).
 */

export { GOOGLE_SCOPES };

const API = "https://www.googleapis.com/calendar/v3";
const GIS_SRC = "https://accounts.google.com/gsi/client";

/** None in the demo: it never connects to Google Calendar. */
export const googleClientId = (): string | undefined => (isDemo() ? undefined : process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || undefined);

// ---------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------

interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
  error_description?: string;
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
    login_hint?: string;
    callback: (r: CodeResponse) => void;
    error_callback?: (e: { type: string; message?: string }) => void;
  }): { requestCode(): void };
  initTokenClient(config: {
    client_id: string;
    scope: string;
    login_hint?: string;
    callback: (r: TokenResponse) => void;
    error_callback?: (e: { type: string; message?: string }) => void;
  }): { requestAccessToken(overrides?: { prompt?: string }): void };
  revoke(token: string, done?: () => void): void;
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

export class GoogleAuthError extends Error {}

const popupError = (e: { type: string; message?: string }) =>
  new GoogleAuthError(
    e.type === "popup_closed"
      ? "The Google window was closed."
      : e.type === "popup_failed_to_open"
        ? "Your browser blocked the Google window. Allow pop-ups for this site."
        : e.message || "Google sign-in failed.",
  );

export const MISSING_SCOPES = "MiOS needs every calendar permission to sync. Please tick all the boxes.";

export interface AccessToken {
  accessToken: string;
  expiresIn: number;
}

/**
 * Guests: ask Google for an access token (call from a click: Google shows a
 * popup). `hint`: the account to pre-pick; `chooseAccount` lets the person pick.
 */
export const requestToken = async (clientId: string, opts: { chooseAccount?: boolean; hint?: string } = {}): Promise<AccessToken> => {
  const oauth2 = await loadGis();
  return new Promise<AccessToken>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_SCOPES,
      ...(opts.hint ? { login_hint: opts.hint } : {}),
      callback: (r) => {
        if (r.error || !r.access_token) return reject(new GoogleAuthError(r.error_description || r.error || "Google sign-in failed."));
        if (!hasAllGoogleScopes(r.scope)) return reject(new GoogleAuthError(MISSING_SCOPES));
        resolve({ accessToken: r.access_token, expiresIn: Number(r.expires_in ?? 3600) });
      },
      error_callback: (e) => reject(popupError(e)),
    });
    client.requestAccessToken({ prompt: opts.chooseAccount ? "select_account" : "" });
  });
};

/**
 * Signed-in people: ask Google for a one-time code (call from a click: Google
 * shows a popup). The server trades it for a connection that lasts.
 */
export const requestCode = async (clientId: string, opts: { chooseAccount?: boolean; hint?: string } = {}): Promise<string> => {
  const oauth2 = await loadGis();
  return new Promise<string>((resolve, reject) => {
    const client = oauth2.initCodeClient({
      client_id: clientId,
      scope: GOOGLE_SCOPES,
      ux_mode: "popup",
      select_account: !!opts.chooseAccount,
      ...(opts.hint ? { login_hint: opts.hint } : {}),
      callback: (r) => {
        if (r.error || !r.code) return reject(new GoogleAuthError(r.error_description || r.error || "Google sign-in failed."));
        resolve(r.code);
      },
      error_callback: (e) => reject(popupError(e)),
    });
    client.requestCode();
  });
};

// ---------------------------------------------------------------------------
// Access tokens, one per Google account
// ---------------------------------------------------------------------------

type Token = { value: string; expiresAt: number };

const TOKENS_KEY = "mios:google-tokens";
/** Before several accounts: one token for the one account. */
const OLD_TOKEN_KEY = "mios:google-token";
let tokens: Map<string, Token> | null = null;

const persist = () => {
  try {
    if (tokens?.size) appStorage().setItem(TOKENS_KEY, JSON.stringify(Object.fromEntries(tokens)));
    else appStorage().removeItem(TOKENS_KEY);
  } catch {
    // Storage blocked: the tokens still work for this page.
  }
};

/** The tokens, read from this browser once per page. Expired ones are dropped. */
const all = (): Map<string, Token> => {
  if (tokens) return tokens;
  tokens = new Map();
  try {
    const saved = JSON.parse(appStorage().getItem(TOKENS_KEY) ?? "{}") as Record<string, Token>;
    for (const [k, t] of Object.entries(saved)) if (t && typeof t.value === "string" && t.expiresAt > Date.now()) tokens.set(k, t);
    appStorage().removeItem(OLD_TOKEN_KEY);
  } catch {
    // Unreadable: start empty.
  }
  persist();
  return tokens;
};

/** Keep an access token for one account. */
export const saveToken = (account: string, t: AccessToken) => {
  all().set(account, { value: t.accessToken, expiresAt: Date.now() + t.expiresIn * 1000 });
  persist();
};

/** Forget one account's token here. */
export const dropToken = (account: string) => {
  all().delete(account);
  persist();
};

export const hasValidToken = (account: string) => {
  const t = all().get(account);
  return !!t && t.expiresAt > Date.now() + 60_000;
};

/** Where the last Calendar problem is kept in this browser (see lastGoogleProblem). */
export const GOOGLE_PROBLEM_KEY = "mios:google-last-error";

/** On sign-out: forget every token (and the last problem) here, without revoking MiOS's access in Google. */
export const forgetGoogleToken = () => {
  all().clear();
  persist();
  try {
    appStorage().removeItem(OLD_TOKEN_KEY);
    appStorage().removeItem(GOOGLE_PROBLEM_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
};

/** Forget one account's token and tell Google to end MiOS's access for it. */
export const revokeGoogle = async (account: string): Promise<void> => {
  const t = all().get(account)?.value;
  dropToken(account);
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
const enc = encodeURIComponent;

export interface ListResult {
  items: GEvent[];
  nextSyncToken?: string;
}

/** One of the account's calendars, as Google lists it. */
export interface GCalendar {
  id: string;
  summary?: string;
  summaryOverride?: string;
  description?: string;
  primary?: boolean;
  accessRole?: string;
}

/** Calendar calls made as one Google account. */
export const googleApi = (account: string) => {
  const call = async <T>(path: string, init: RequestInit = {}, attempt = 0): Promise<T> => {
    if (!hasValidToken(account)) throw new GoogleAuthError("Google sign-in expired.");
    const res = await fetch(`${API}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${all().get(account)!.value}`, "Content-Type": "application/json", ...init.headers },
    });
    if (res.status === 401) {
      dropToken(account);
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
      const reason = body?.error?.errors?.[0]?.reason ?? "";
      // A connection made before MiOS asked to see the calendar list.
      if (res.status === 403 && /insufficient/i.test(`${reason} ${body?.error?.status ?? ""}`)) throw new GoogleAuthError(MISSING_SCOPES);
      throw new GoogleApiError(res.status, body?.error?.message ?? `Google Calendar error ${res.status}`);
    }
    return (res.status === 204 ? undefined : await res.json()) as T;
  };

  return {
    /** The account's calendars, page by page. The primary one's id is the account's email. */
    async listCalendars(): Promise<GCalendar[]> {
      const items: GCalendar[] = [];
      let pageToken: string | undefined;
      do {
        const q = new URLSearchParams({ maxResults: "250" });
        if (pageToken) q.set("pageToken", pageToken);
        const page = await call<{ items?: GCalendar[]; nextPageToken?: string }>(`/users/me/calendarList?${q}`);
        items.push(...(page.items ?? []));
        pageToken = page.nextPageToken;
      } while (pageToken);
      return items;
    },

    /** The MiOS calendar for tasks (recognised later by its name and description). */
    createCalendar: (timeZone: string) =>
      call<{ id: string }>("/calendars", {
        method: "POST",
        body: JSON.stringify({ summary: MIOS_CALENDAR.name, description: MIOS_CALENDAR.description, timeZone }),
      }),

    getCalendar: (id: string) => call<{ id: string }>(`/calendars/${enc(id)}`),

    /** Only works for the calendar MiOS created. */
    deleteCalendar: (id: string) => call<void>(`/calendars/${enc(id)}`, { method: "DELETE" }),

    /**
     * Every event page by page. Pass a sync token for "what changed since last
     * time", or timeMin for a first full read. Google answers 410 when a sync
     * token is too old; the caller then starts over with a full read.
     */
    async listEvents(calendarId: string, opts: { syncToken?: string; timeMin?: string }): Promise<ListResult> {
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
    },

    insertEvent: (calendarId: string, body: object & { id: string }) =>
      call<GEvent>(`/calendars/${enc(calendarId)}/events`, { method: "POST", body: JSON.stringify(body) }),

    /** Full replace; also brings back an event the user deleted (status "confirmed"). */
    updateEvent: (calendarId: string, id: string, body: object) =>
      call<GEvent>(`/calendars/${enc(calendarId)}/events/${enc(id)}`, {
        method: "PUT",
        body: JSON.stringify({ ...body, status: "confirmed" }),
      }),

    deleteEvent: (calendarId: string, id: string) =>
      call<void>(`/calendars/${enc(calendarId)}/events/${enc(id)}`, { method: "DELETE" }),
  };
};

export type GoogleApi = ReturnType<typeof googleApi>;
