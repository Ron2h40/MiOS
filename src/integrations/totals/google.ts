import "server-only";

import type { MiosEvent } from "@/core";
import type { Cell } from "@/core/totals";

/**
 * What the daily totals job may do at Google, as the service account
 * `mios-totals`: list accounts, read Firestore, and write to the one Google
 * Sheet shared with it. It can't change anyone's data. There is no stored key:
 * Vercel vouches for this deployment with a short-lived token, and Google
 * trades it for an hour's access.
 *
 * Reading is limited further here: only the date an account was made, and the
 * activity log (no task titles, notes, or medicine names).
 */

const POOL = "vercel";
const PROVIDER = "vercel";
const SCOPES = [
  "https://www.googleapis.com/auth/datastore",
  "https://www.googleapis.com/auth/identitytoolkit",
  "https://www.googleapis.com/auth/spreadsheets",
];

export interface TotalsConfig {
  projectId: string;
  projectNumber: string;
  sheetId: string;
}

/** null when this server isn't set up for the job. */
export const totalsConfig = (): TotalsConfig | null => {
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim();
  const projectNumber = process.env.GCP_PROJECT_NUMBER?.trim();
  const sheetId = process.env.TOTALS_SHEET_ID?.trim();
  return projectId && projectNumber && sheetId ? { projectId, projectNumber, sheetId } : null;
};

/** Which step failed and Google's status, for the server log. Never the response: it could hold someone's data. */
export class TotalsError extends Error {
  constructor(
    readonly step: string,
    readonly status: number,
  ) {
    super(`${step} failed (${status})`);
  }
}

const call = async <T>(step: string, url: string, init: RequestInit): Promise<T> => {
  const res = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new TotalsError(step, res.status);
  return (await res.json()) as T;
};

const post = (body: unknown, token?: string): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});

/** Trade Vercel's token for an hour of the service account's access. */
export const signIn = async (c: TotalsConfig, vercelToken: string): Promise<string> => {
  const federated = await call<{ access_token: string }>(
    "sign-in",
    "https://sts.googleapis.com/v1/token",
    post({
      grantType: "urn:ietf:params:oauth:grant-type:token-exchange",
      audience: `//iam.googleapis.com/projects/${c.projectNumber}/locations/global/workloadIdentityPools/${POOL}/providers/${PROVIDER}`,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      requestedTokenType: "urn:ietf:params:oauth:token-type:access_token",
      subjectTokenType: "urn:ietf:params:oauth:token-type:jwt",
      subjectToken: vercelToken,
    }),
  );
  const account = `mios-totals@${c.projectId}.iam.gserviceaccount.com`;
  const r = await call<{ accessToken: string }>(
    "service account",
    `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${account}:generateAccessToken`,
    post({ scope: SCOPES, lifetime: "3600s" }, federated.access_token),
  );
  return r.accessToken;
};

export interface Account {
  uid: string;
  createdAt: number;
}

/** Every account's id and the date it was made. `fields` keeps emails and names out of the answer. */
export const listAccounts = async (c: TotalsConfig, token: string): Promise<Account[]> => {
  const out: Account[] = [];
  let page = "";
  do {
    const query = new URLSearchParams({ maxResults: "1000", fields: "users(localId,createdAt),nextPageToken", ...(page ? { nextPageToken: page } : {}) });
    const r = await call<{ users?: { localId: string; createdAt: string }[]; nextPageToken?: string }>(
      "accounts",
      `https://identitytoolkit.googleapis.com/v1/projects/${c.projectId}/accounts:batchGet?${query}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    for (const u of r.users ?? []) out.push({ uid: u.localId, createdAt: Number(u.createdAt) });
    page = r.users?.length ? (r.nextPageToken ?? "") : "";
  } while (page);
  return out;
};

/** One person's activity log from a day on ("YYYY-MM-DD", UTC: how the log is grouped), oldest first. */
export const readActivity = async (c: TotalsConfig, token: string, uid: string, fromDay: string): Promise<MiosEvent[]> => {
  const parent = `projects/${c.projectId}/databases/(default)/documents/users/${encodeURIComponent(uid)}`;
  const rows = await call<{ document?: { fields?: { v?: { stringValue?: string } } } }[]>(
    "activity",
    `https://firestore.googleapis.com/v1/${parent}:runQuery`,
    post(
      {
        structuredQuery: {
          select: { fields: [{ fieldPath: "v" }] },
          from: [{ collectionId: "events" }],
          where: {
            fieldFilter: {
              field: { fieldPath: "__name__" },
              op: "GREATER_THAN_OR_EQUAL",
              value: { referenceValue: `projects/${c.projectId}/databases/(default)/documents/users/${uid}/events/${fromDay}` },
            },
          },
        },
      },
      token,
    ),
  );
  return rows
    .flatMap((r) => {
      try {
        return JSON.parse(r.document?.fields?.v?.stringValue ?? "[]") as MiosEvent[];
      } catch {
        return []; // One unreadable day shouldn't stop everyone's totals.
      }
    })
    .sort((a, b) => a.at.localeCompare(b.at));
};

const sheets = (c: TotalsConfig) => `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(c.sheetId)}`;

/** The first column of the sheet's "Weeks" tab, header included. The tab is made if it isn't there. */
export const readWeeks = async (c: TotalsConfig, token: string, tab: string): Promise<string[]> => {
  const auth = { headers: { Authorization: `Bearer ${token}` } };
  const info = await call<{ sheets?: { properties: { title: string } }[] }>("sheet", `${sheets(c)}?fields=sheets.properties.title`, auth);
  if (!info.sheets?.some((s) => s.properties.title === tab)) {
    await call("new tab", `${sheets(c)}:batchUpdate`, post({ requests: [{ addSheet: { properties: { title: tab, gridProperties: { frozenRowCount: 1 } } } }] }, token));
    return [];
  }
  const r = await call<{ values?: string[][] }>("read weeks", `${sheets(c)}/values/${encodeURIComponent(`${tab}!A:A`)}`, auth);
  return (r.values ?? []).map((row) => row[0] ?? "");
};

/** Write whole rows, each at its own row number (1 = the header). Columns to the right of ours are left alone. */
export const writeRows = async (c: TotalsConfig, token: string, tab: string, rows: readonly { row: number; cells: readonly Cell[] }[]): Promise<void> => {
  await call(
    "write totals",
    `${sheets(c)}/values:batchUpdate`,
    post({ valueInputOption: "RAW", data: rows.map(({ row, cells }) => ({ range: `${tab}!A${row}`, values: [cells] })) }, token),
  );
};
