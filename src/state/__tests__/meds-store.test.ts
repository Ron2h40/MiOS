import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dayMark, medDayOf, medicinePresetFor, todaysReminders } from "@/core";
import { describeEvent, isB8Trigger } from "@/ai/backgroundLog";
import { exportSnapshot, useMios } from "../store";
import { MIOS_COLLECTIONS } from "../syncCollections";
import { logPreset } from "@/features/resources/logPreset";
import { PRESETS_BY_ID } from "@/core";

const st = () => useMios.getState();
const at = (h: number, m = 0) => new Date(2026, 10, 11, h, m);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at(7));
  st().reset();
});
afterEach(() => vi.useRealTimers());

const addVitaminD = () =>
  st().addMed({ name: "  Vitamin D ", doses: [{ id: "am", trigger: { kind: "time", at: "08:00" } }], days: { kind: "daily" }, remind: true });

describe("daily medicines in the store", () => {
  it("logging a due dose settles today's reminder, and undo brings it back", () => {
    const med = addVitaminD();
    expect(med.name).toBe("Vitamin D");
    vi.setSystemTime(at(8, 40));
    expect(todaysReminders(st().meds, st().medLogs, st().resourceEntries, Date.now())[0].state.kind).toBe("due");
    const log = st().takeDose(med.id, "am")!;
    expect(todaysReminders(st().meds, st().medLogs, st().resourceEntries, Date.now())[0].state.kind).toBe("taken");
    st().undoMedLog(log.id);
    expect(todaysReminders(st().meds, st().medLogs, st().resourceEntries, Date.now())[0].state.kind).toBe("due");
  });

  it("habit events say how late, never which medicine; dismissing is logged too", () => {
    const med = addVitaminD();
    vi.setSystemTime(at(8, 40));
    st().takeDose(med.id, "am");
    st().dismissDose(med.id, "am"); // a second answer for the same dose replaces the first
    const events = st().events.filter((e) => e.type === "med_logged" || e.type === "med_dismissed");
    expect(events.map((e) => e.type)).toEqual(["med_logged", "med_dismissed"]);
    expect(events[0]).toMatchObject({ scheduled: true, lateMinutes: 40 });
    expect(st().medLogs).toHaveLength(1);
    expect(st().medLogs[0].status).toBe("dismissed");
    const text = events.map((e) => describeEvent(e, new Map())).join(" ");
    expect(text).toContain("40 min after its time");
    expect(text).not.toMatch(/vitamin d/i);
    expect(events.every(isB8Trigger)).toBe(true);
  });

  it("'taken earlier' records the real time, and on time counts as on time", () => {
    const med = addVitaminD();
    vi.setSystemTime(at(10));
    st().takeDose(med.id, "am", at(7, 55).toISOString());
    expect(st().medLogs[0].at).toBe(at(7, 55).toISOString());
    expect(st().events.at(-1)).toMatchObject({ type: "med_logged", lateMinutes: 0 });
  });

  it("a preset medicine also moves the charts; undo removes that too. A typed-in one never does", () => {
    const ritalin = st().addMed({ name: "Ritalin", presetId: "methylphenidate-ir", doses: [], days: { kind: "daily" }, remind: false });
    const log = st().takeDose(ritalin.id)!;
    expect(st().resourceEntries.map((e) => e.itemId)).toEqual(["methylphenidate-ir"]);
    st().undoMedLog(log.id);
    expect(st().resourceEntries).toHaveLength(0);
    const typed = addVitaminD();
    st().takeDose(typed.id);
    expect(st().resourceEntries).toHaveLength(0);
    // It answers today's 8:00 dose, taken before it was due.
    expect(st().events.at(-1)).toMatchObject({ scheduled: true, lateMinutes: 0 });
  });

  it("removing stops reminders but keeps the history; pausing can be undone", () => {
    const med = addVitaminD();
    st().takeDose(med.id, "am");
    st().setMedPaused(med.id, true);
    expect(todaysReminders(st().meds, st().medLogs, st().resourceEntries, Date.now())).toHaveLength(0);
    st().setMedPaused(med.id, false);
    expect(st().meds[0].pausedAt).toBeUndefined();
    st().removeMed(med.id);
    expect(st().meds).toHaveLength(1);
    expect(st().medLogs).toHaveLength(1);
    expect(todaysReminders(st().meds, st().medLogs, st().resourceEntries, Date.now())).toHaveLength(0);
  });

  it("logging later: never in the future, and a fixed time keeps a linked medicine log in step", () => {
    vi.setSystemTime(at(10));
    const future = st().logResource("coffee", { at: at(12).toISOString() });
    expect(future.at).toBe(at(10).toISOString());
    const coffee = st().logResource("coffee", { at: at(8, 30).toISOString() });
    expect(coffee.at).toBe(at(8, 30).toISOString());

    const ritalin = st().addMed({ name: "Ritalin", presetId: "methylphenidate-ir", doses: [], days: { kind: "daily" }, remind: false });
    const log = st().takeDose(ritalin.id, undefined, at(9).toISOString())!;
    st().moveResource(log.entryId!, at(8, 45).toISOString());
    expect(st().resourceEntries.find((e) => e.id === log.entryId)?.at).toBe(at(8, 45).toISOString());
    expect(st().medLogs[0].at).toBe(at(8, 45).toISOString());
    st().moveResource(log.entryId!, at(23).toISOString());
    expect(st().medLogs[0].at).toBe(at(10).toISOString());
  });

  it("medicines sync, export and import with everything else", () => {
    const med = addVitaminD();
    st().takeDose(med.id, "am");
    expect(MIOS_COLLECTIONS.map((c) => c.name)).toEqual(expect.arrayContaining(["meds", "medLogs"]));
    const json = exportSnapshot();
    st().reset();
    st().importData(json);
    expect(st().meds.map((m) => m.name)).toEqual(["Vitamin D"]);
    expect(st().medLogs).toHaveLength(1);
  });
});

describe("a dose logged without its reminder", () => {
  const reminderState = () => todaysReminders(st().meds, st().medLogs, st().resourceEntries, Date.now())[0].state.kind;
  const todayMark = (medId: string) => {
    const med = st().meds.find((m) => m.id === medId)!;
    return dayMark(med, medDayOf(Date.now()), st().medLogs, st().resourceEntries, Date.now()).kind;
  };

  it("from the Medicines card, it answers today's dose: the reminder goes and today's square fills", () => {
    const med = addVitaminD();
    vi.setSystemTime(at(8, 40));
    const log = st().takeDose(med.id)!;
    expect(log.doseId).toBe("am");
    expect(reminderState()).toBe("taken");
    expect(todayMark(med.id)).toBe("all");
    expect(st().events.filter((e) => e.type === "med_logged").at(-1)).toMatchObject({ scheduled: true, lateMinutes: 40 });
  });

  it("taken earlier, before it was due, still answers it", () => {
    const med = addVitaminD();
    vi.setSystemTime(at(9));
    st().takeDose(med.id, undefined, at(7, 45).toISOString());
    expect(reminderState()).toBe("taken");
  });

  it("once every dose is taken, the next one is an extra dose", () => {
    const med = addVitaminD();
    vi.setSystemTime(at(8, 40));
    st().takeDose(med.id);
    const extra = st().takeDose(med.id)!;
    expect(extra.doseId).toBeUndefined();
    expect(st().medLogs).toHaveLength(2);
  });

  it("logging the same medicine in Resources answers the dose, and removing that log brings the reminder back", () => {
    const med = st().addMed({ name: "Ritalin", presetId: "methylphenidate-ir", doses: [{ id: "am", trigger: { kind: "time", at: "08:00" } }], days: { kind: "daily" }, remind: true });
    vi.setSystemTime(at(8, 20));
    const entry = st().logResource("methylphenidate-ir");
    expect(reminderState()).toBe("taken");
    expect(st().medLogs[0]).toMatchObject({ medId: med.id, doseId: "am", entryId: entry.id });
    // Only one chart entry: the medicine log points at the one from Resources.
    expect(st().resourceEntries.filter((e) => e.itemId === "methylphenidate-ir")).toHaveLength(1);
    st().removeResource(entry.id);
    expect(reminderState()).toBe("due");
  });

  it("logging it from Daily medicines doesn't answer it twice or add two chart entries", () => {
    const med = st().addMed({ name: "Ritalin", presetId: "methylphenidate-ir", doses: [{ id: "am", trigger: { kind: "time", at: "08:00" } }], days: { kind: "daily" }, remind: true });
    vi.setSystemTime(at(8, 20));
    st().takeDose(med.id, "am");
    expect(st().medLogs).toHaveLength(1);
    expect(st().resourceEntries).toHaveLength(1);
  });

  it("a medicine without reminders just logs a dose, as before", () => {
    const med = st().addMed({ name: "Allergy", doses: [{ id: "x", trigger: { kind: "anytime" } }], days: { kind: "daily" }, remind: false });
    vi.setSystemTime(at(10));
    expect(st().takeDose(med.id)!.doseId).toBeUndefined();
  });
});

describe("which preset a medicine is, from its name", () => {
  const id = (name: string) => medicinePresetFor(name)?.id;

  it("brand names in any case, with or without the dose", () => {
    expect(id("Concerta")).toBe("methylphenidate-er");
    expect(id("  concerta ")).toBe("methylphenidate-er");
    expect(id("Concerta 36 mg")).toBe("methylphenidate-er");
    expect(id("Adderall XR 20mg")).toBe("amphetamine-xr");
    expect(id("Adderall")).toBe("amphetamine-ir");
  });

  it("a small typo still finds it", () => {
    expect(id("Conserta")).toBe("methylphenidate-er");
    expect(id("Aderall")).toBe("amphetamine-ir");
    expect(id("Ritalni")).toBe("methylphenidate-ir");
  });

  it("not a preset, or a generic name two presets share: tracking only", () => {
    expect(id("Vitamin D")).toBeUndefined();
    expect(id("Methylphenidate")).toBeUndefined();
    expect(id("Iron")).toBeUndefined();
    expect(id("")).toBeUndefined();
  });

  it("a medicine set up without the preset link still moves the charts when its name is a preset's", () => {
    const med = st().addMed({ name: "conserta 36 mg", doses: [{ id: "am", trigger: { kind: "time", at: "08:00" } }], days: { kind: "daily" }, remind: true });
    vi.setSystemTime(at(8));
    st().takeDose(med.id, "am");
    expect(st().resourceEntries.map((e) => e.itemId)).toEqual(["methylphenidate-er"]);
    // Logging the same preset in Resources answers its dose too.
    st().reset();
    const again = st().addMed({ name: "Conserta", doses: [{ id: "am", trigger: { kind: "time", at: "08:00" } }], days: { kind: "daily" }, remind: true });
    st().logResource("methylphenidate-er");
    expect(st().medLogs.map((l) => l.medId)).toEqual([again.id]);
  });
});

describe("Reset the drain", () => {
  it("records the time, synced with the settings, and keeps only the last 30 days", () => {
    st().updateSettings({ drainResets: [new Date(at(7).getTime() - 40 * 86_400_000).toISOString()] });
    st().resetDrain();
    expect(st().settings.drainResets).toEqual([at(7).toISOString()]);
    expect(MIOS_COLLECTIONS.find((c) => c.name === "meta")!.read(st()).get("settings")).toContain("drainResets");
  });
});

describe("logging nicotine", () => {
  const item = (id: string) => PRESETS_BY_ID.get(id)!;

  it("a vape session is logged with the puff count last used, and says so", () => {
    st().updateSettings({ vapePuffs: 14 });
    const { entry, text } = logPreset(item("vape-session"));
    expect(entry.count).toBe(14);
    expect(text).toBe("Vape session (14 puffs) logged.");
    expect(logPreset(item("cigarette")).entry.count).toBeUndefined();
  });

  it("near the usual bedtime, it adds the sleep note (only for nicotine)", () => {
    // Slept 23:00–7:00 the night before.
    st().logResource("sleep", { at: at(7).toISOString(), hours: 8 });
    vi.setSystemTime(at(21));
    expect(logPreset(item("pouch-6mg")).text).toMatch(/4 hours before bed/);
    expect(logPreset(item("coffee")).text).toBe("Coffee logged.");
    vi.setSystemTime(at(15));
    expect(logPreset(item("pouch-6mg")).text).toBe("Pouch, 6 mg logged.");
  });

  it("shortcuts, puff count and the most-days switch sync with the settings", () => {
    st().updateSettings({ nicotineShortcuts: ["gum-4mg"], vapePuffs: 12, dailyNicotine: true });
    const settings = JSON.parse(MIOS_COLLECTIONS.find((c) => c.name === "meta")!.read(st()).get("settings")!);
    expect(settings).toMatchObject({ nicotineShortcuts: ["gum-4mg"], vapePuffs: 12, dailyNicotine: true });
  });
});
