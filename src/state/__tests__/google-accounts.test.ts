import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GEvent } from "@/integrations/google/mapping";

/**
 * Google Calendar with several accounts, end to end against a stand-in for
 * Google: which calendars are read, where tasks are written, moving tasks to
 * another account, removing an account, and one account failing on its own.
 */

const google = vi.hoisted(() => {
  type Cal = { id: string; summary?: string; primary?: boolean };
  const accounts = new Map<string, { calendars: Cal[]; events: Map<string, GEvent[]> }>();
  const log: string[] = [];
  const add = (account: string, calendars: Cal[], events: Record<string, GEvent[]> = {}) =>
    accounts.set(account, { calendars, events: new Map(calendars.map((c) => [c.id, events[c.id] ?? []])) });
  return { accounts, log, add };
});

vi.mock("@/integrations/google/client", async (orig) => {
  const real = await orig<typeof import("@/integrations/google/client")>();
  const of = (account: string) => {
    const a = google.accounts.get(account);
    if (!a) throw new Error(`no such account ${account}`);
    return a;
  };
  return {
    ...real,
    // Google's own revoke script needs a browser; here it only forgets the token.
    revokeGoogle: async (account: string) => {
      google.log.push(`revoke ${account}`);
      real.dropToken(account);
    },
    googleApi: (account: string) => ({
      listCalendars: async () => of(account).calendars,
      createCalendar: async (summary: string) => {
        const id = `mios@${account}`;
        of(account).calendars.push({ id, summary });
        of(account).events.set(id, []);
        google.log.push(`create ${account}`);
        return { id };
      },
      getCalendar: async (id: string) => {
        if (!of(account).events.has(id)) throw new real.GoogleApiError(404, "Not found");
        return { id };
      },
      deleteCalendar: async (id: string) => {
        google.log.push(`delete-calendar ${account}`);
        of(account).events.delete(id);
        of(account).calendars = of(account).calendars.filter((c) => c.id !== id);
      },
      listEvents: async (calendarId: string) => ({ items: [...(of(account).events.get(calendarId) ?? [])] }),
      insertEvent: async (calendarId: string, body: GEvent) => {
        of(account).events.get(calendarId)!.push(body);
        return body;
      },
      updateEvent: async (calendarId: string, id: string, body: object) => {
        const list = of(account).events.get(calendarId)!;
        const i = list.findIndex((e) => e.id === id);
        if (i < 0) throw new real.GoogleApiError(404, "Not found");
        list[i] = { ...list[i], ...body };
        return list[i];
      },
      deleteEvent: async (calendarId: string, id: string) => {
        const list = of(account).events.get(calendarId)!;
        of(account).events.set(calendarId, list.filter((e) => e.id !== id));
      },
    }),
  };
});
vi.mock("@/integrations/google/renew", async (orig) => ({
  ...(await orig<object>()),
  renewSupported: () => true,
  renewWithPass: async (p: string) => ({ accessToken: `at-${p}`, expiresIn: 3600 }),
  revokePass: async () => {},
}));
vi.mock("@/integrations/firebase/auth", async (orig) => ({ ...(await orig<object>()), idToken: async () => null }));

const storage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, String(v)),
    removeItem: (k: string) => void storage.delete(k),
  },
  document: { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} },
});

const { useMios, googleAccounts } = await import("../store");
const { useAccount } = await import("../account");
const { syncGoogle, sendTasksTo, removeGoogleAccount, setCalendarRead, googleNeedsUpgrade, useGoogleRuntime } = await import("../google");
const { hiddenSourceIds } = await import("../hooks");
const { saveToken, forgetGoogleToken } = await import("@/integrations/google/client");

const st = () => useMios.getState();
const ME = "me@gmail.com";
const WORK = "work@co.com";

const event = (id: string, title: string, hour: number): GEvent => ({
  id,
  iCalUID: `${id}@google.com`,
  summary: title,
  start: { dateTime: new Date(2026, 11, 2, hour).toISOString() },
  end: { dateTime: new Date(2026, 11, 2, hour + 1).toISOString() },
});

const titlesFrom = (sourceId: string) =>
  st()
    .calendarEvents.filter((e) => e.sourceId === sourceId)
    .map((e) => e.title)
    .sort();

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_GOOGLE_CLIENT_ID", "client-id");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 1, 9, 0));
  storage.clear();
  forgetGoogleToken();
  google.accounts.clear();
  google.log.length = 0;
  st().reset();
  useAccount.setState({ status: "signed-in", account: { uid: "u1", email: "a@b.c", name: null, verified: true, provider: "google" } });
  useGoogleRuntime.setState({ phase: "idle", message: undefined, lastResult: undefined });

  google.add(ME, [{ id: ME, summary: ME, primary: true }, { id: "family", summary: "Family" }], {
    [ME]: [event("e1", "Dentist", 10)],
    family: [event("e2", "Dinner with mom", 18)],
  });
  google.add(WORK, [{ id: WORK, summary: WORK, primary: true }, { id: "holidays", summary: "Holidays" }], {
    [WORK]: [event("e3", "Standup", 9)],
    holidays: [event("e4", "Company holiday", 0)],
  });
  st().updateGoogle({
    enabled: true,
    tasksAccount: ME,
    accounts: [
      {
        id: ME,
        pass: "p-me",
        calendars: [
          { id: ME, name: ME, primary: true, read: true },
          { id: "family", name: "Family", read: true },
        ],
      },
      {
        id: WORK,
        pass: "p-work",
        calendars: [
          { id: WORK, name: WORK, primary: true, read: true },
          { id: "holidays", name: "Holidays", read: false },
        ],
      },
    ],
  });
  st().addTask({ title: "Write report", mode: "work", priority: 2, scheduledStart: new Date(2026, 11, 2, 14).toISOString(), estimateMinutes: 60 });
});

describe("several Google accounts", () => {
  it("reads the ticked calendars of every account, and writes tasks to one account only", async () => {
    await syncGoogle();
    expect(titlesFrom(`google:${ME}:${ME}`)).toEqual(["Dentist"]);
    expect(titlesFrom(`google:${ME}:family`)).toEqual(["Dinner with mom"]);
    expect(titlesFrom(`google:${WORK}:${WORK}`)).toEqual(["Standup"]);
    expect(titlesFrom(`google:${WORK}:holidays`)).toEqual([]);
    // The task is in the MiOS calendar of the tasks account, and nowhere else.
    expect(google.accounts.get(ME)!.events.get(`mios@${ME}`)?.map((e) => e.summary)).toEqual(["Write report"]);
    expect(google.accounts.get(WORK)!.events.has(`mios@${WORK}`)).toBe(false);
    expect(useGoogleRuntime.getState().phase).toBe("idle");
  });

  it("unticking a calendar takes its items out; ticking one reads it", async () => {
    await syncGoogle();
    setCalendarRead(ME, "family", false);
    expect(titlesFrom(`google:${ME}:family`)).toEqual([]);
    expect(st().calendarSources.some((c) => c.id === `google:${ME}:family`)).toBe(false);
    setCalendarRead(WORK, "holidays", true);
    await syncGoogle();
    expect(titlesFrom(`google:${WORK}:holidays`)).toEqual(["Company holiday"]);
  });

  it("sending tasks to another account moves them, so they never show twice", async () => {
    await syncGoogle();
    await sendTasksTo(WORK);
    expect(google.log).toContain(`delete-calendar ${ME}`);
    expect(google.accounts.get(ME)!.events.has(`mios@${ME}`)).toBe(false);
    expect(google.accounts.get(WORK)!.events.get(`mios@${WORK}`)?.map((e) => e.summary)).toEqual(["Write report"]);
    expect(st().google.tasksAccount).toBe(WORK);
  });

  it("removing the tasks account moves tasks to the next one, and its calendars leave", async () => {
    await syncGoogle();
    await removeGoogleAccount(ME);
    expect(googleAccounts(st().google).map((a) => a.id)).toEqual([WORK]);
    expect(google.log).toContain(`revoke ${ME}`);
    expect(st().google.tasksAccount).toBe(WORK);
    expect(titlesFrom(`google:${ME}:${ME}`)).toEqual([]);
    expect(google.accounts.get(WORK)!.events.get(`mios@${WORK}`)?.map((e) => e.summary)).toEqual(["Write report"]);
    // Tasks made from calendar items, and tasks themselves, stay.
    expect(st().tasks.map((t) => t.title)).toContain("Write report");
  });

  it("removing the last account disconnects Google", async () => {
    await syncGoogle();
    await removeGoogleAccount(WORK);
    await removeGoogleAccount(ME);
    expect(st().google.enabled).toBe(false);
    expect(st().calendarSources.filter((c) => c.kind === "google")).toEqual([]);
  });

  it("one account needing a click doesn't stop the others", async () => {
    st().updateGoogle((g) => ({ accounts: googleAccounts(g).map((a) => (a.id === WORK ? { ...a, pass: undefined } : a)) }));
    await syncGoogle();
    expect(titlesFrom(`google:${ME}:${ME}`)).toEqual(["Dentist"]);
    expect(titlesFrom(`google:${WORK}:${WORK}`)).toEqual([]);
    expect(useGoogleRuntime.getState().message).toContain(WORK);
  });

  it("a calendar that can't be read this time keeps what MiOS already had", async () => {
    await syncGoogle();
    st().updateGoogle((g) => ({ accounts: googleAccounts(g).map((a) => (a.id === WORK ? { ...a, pass: undefined } : a)) }));
    forgetGoogleToken();
    await syncGoogle();
    expect(titlesFrom(`google:${WORK}:${WORK}`)).toEqual(["Standup"]);
  });

  it("new calendars in Google show up unticked when the list is fetched again", async () => {
    google.accounts.get(ME)!.calendars.push({ id: "gym", summary: "Gym" });
    google.accounts.get(ME)!.events.set("gym", [event("e5", "Leg day", 7)]);
    await syncGoogle({ refreshLists: true });
    const gym = googleAccounts(st().google).find((a) => a.id === ME)!.calendars.find((c) => c.id === "gym");
    expect(gym).toEqual({ id: "gym", name: "Gym", read: false });
    expect(titlesFrom(`google:${ME}:gym`)).toEqual([]);
    // MiOS's own calendar isn't offered as one to read.
    expect(googleAccounts(st().google).find((a) => a.id === ME)!.calendars.some((c) => c.id === `mios@${ME}`)).toBe(false);
  });

  it("the old single account asks for one reconnect, and its main calendar keeps its colour", async () => {
    st().updateGoogle({ accounts: [], tasksAccount: undefined });
    expect(googleNeedsUpgrade()).toBe(true);
    st().applyGoogleItems({ sourceId: "google:primary", name: "Google Calendar", items: [], removedIds: [], full: true });
    st().setCalendarColor("google:primary", "#2f9e44");
    st().updateGoogle({ tasksAccount: ME, accounts: [{ id: ME, pass: "p-me", calendars: [{ id: ME, name: ME, primary: true, read: true }] }] });
    await syncGoogle();
    expect(st().calendarSources.find((c) => c.id === `google:${ME}:${ME}`)?.color).toBe("#2f9e44");
    expect(st().calendarSources.some((c) => c.id === "google:primary")).toBe(false);
  });

  it("guests' tokens work without a pass", async () => {
    useAccount.setState({ status: "guest", account: null });
    st().updateGoogle({ accounts: [{ id: ME, calendars: [{ id: ME, name: ME, primary: true, read: true }] }] });
    saveToken(ME, { accessToken: "guest-token", expiresIn: 3600 });
    await syncGoogle();
    expect(titlesFrom(`google:${ME}:${ME}`)).toEqual(["Dentist"]);
  });
});

describe("hidden calendars", () => {
  it("a calendar hidden on its own, or a whole hidden account, counts as hidden", async () => {
    await syncGoogle();
    st().setCalendarHidden(`google:${ME}:family`, true);
    expect([...hiddenSourceIds(st().calendarSources, st().google)]).toEqual([`google:${ME}:family`]);
    st().updateGoogle((g) => ({ accounts: googleAccounts(g).map((a) => (a.id === WORK ? { ...a, hidden: true } : a)) }));
    expect([...hiddenSourceIds(st().calendarSources, st().google)].sort()).toEqual([`google:${ME}:family`, `google:${WORK}:${WORK}`].sort());
    st().setCalendarHidden(`google:${ME}:family`, false);
    expect(st().calendarSources.find((c) => c.id === `google:${ME}:family`)).not.toHaveProperty("hidden");
  });

  it("hiding survives the next sync", async () => {
    await syncGoogle();
    st().setCalendarHidden(`google:${ME}:${ME}`, true);
    await syncGoogle();
    expect(st().calendarSources.find((c) => c.id === `google:${ME}:${ME}`)?.hidden).toBe(true);
  });
});
