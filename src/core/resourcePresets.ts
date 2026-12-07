import type { ResourceItem, SourceRef } from "./resources";

/**
 * C3: one-tap presets.
 *
 * Medicine shapes are built from FDA prescribing information on DailyMed
 * (read 2026-11-05). Labels give time to peak and sometimes how long effects
 * lasted in studies; none of them states an onset time. Anything a label
 * doesn't state is marked as a MiOS estimate, and every user can adjust
 * strength and duration (C4). Effect sizes (percentage points) are MiOS's own
 * modeling choice, not label data.
 */

const RITALIN: SourceRef = {
  title: "Ritalin (methylphenidate HCl) tablets, FDA label",
  url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=d6fb2750-cdab-4749-ba0d-7534840a5892",
  revised: "2/2025",
  section: "12.3 Pharmacokinetics",
  quote: "Peak plasma concentrations … were reached on an average of 2 hours after administration of 10 mg tablet.",
};

const CONCERTA_PK: SourceRef = {
  title: "Concerta (methylphenidate HCl) extended-release tablets, FDA label",
  url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=1a88218c-5b18-4220-8f56-526de1a276cd",
  revised: "4/2026",
  section: "12.3 Pharmacokinetics",
  quote:
    "Reached an initial maximum concentration at about 1 hour, followed by gradual ascending concentrations over the next 5 to 9 hours … Mean times to reach peak plasma concentrations across all doses of CONCERTA occurred between 6 and 10 hours.",
};
const CONCERTA_EFFECT: SourceRef = {
  ...CONCERTA_PK,
  section: "14.2 Clinical Studies (children 6–12)",
  quote: "These results were maintained through 12 hours after dosing.",
};
const CONCERTA_HALF: SourceRef = {
  ...CONCERTA_PK,
  quote: "The half-life of methylphenidate in adults and adolescents following oral CONCERTA administration was approximately 3.5 hours.",
};

const ADDERALL: SourceRef = {
  title: "Adderall (mixed amphetamine salts) tablets, FDA label",
  url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=f22635fe-821d-4cde-aa12-419f8b53db81",
  revised: "5/2024",
  section: "Clinical Pharmacology",
  quote:
    "Following administration of a single dose 10 or 30 mg of Adderall® to healthy volunteers under fasted conditions, peak plasma concentrations occurred approximately 3 hours post-dose for both d-amphetamine and l-amphetamine.",
};
const ADDERALL_HALF: SourceRef = {
  ...ADDERALL,
  quote: "The mean elimination half-life (t1/2) for d-amphetamine was shorter than the t1/2 of the l-isomer (9.77 to 11 hours vs. 11.5 to 13.8 hours).",
};

const ADDERALL_XR: SourceRef = {
  title: "Adderall XR (mixed amphetamine salts) extended-release capsules, FDA label",
  url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=aff45863-ffe1-4d4f-8acf-c7081512a6c0",
  revised: "4/2026",
  section: "12.3 Pharmacokinetics",
  quote:
    "The time to reach maximum plasma concentration (Tmax) for ADDERALL XR is about 7 hours, which is about 4 hours longer compared to ADDERALL (immediate-release).",
};
const ADDERALL_XR_EFFECT: SourceRef = {
  ...ADDERALL_XR,
  section: "14 Clinical Studies (children 6–12)",
  quote: "Patients who received ADDERALL XR showed behavioral improvements in both morning and afternoon assessments compared to patients on placebo.",
};
const ADDERALL_XR_HALF: SourceRef = { ...ADDERALL_XR, quote: "The mean elimination half-life for d-amphetamine is 10 hours in adults." };

const VYVANSE_PK: SourceRef = {
  title: "Vyvanse (lisdexamfetamine dimesylate), FDA label",
  url: "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=704e4378-ca83-445c-8b45-3cfa51c1ecad",
  revised: "4/2026",
  section: "12.3 Pharmacokinetics",
  quote: "Food prolongs Tmax by approximately 1 hour (from 3.8 hours at fasted state to 4.7 hours after a high fat meal or to 4.2 hours with yogurt).",
};
const VYVANSE_EFFECT: SourceRef = {
  ...VYVANSE_PK,
  section: "14.1 Clinical Studies (Study 8, adults)",
  quote:
    "The PERMP assessments were administered at pre-dose (-0.5 hours) and at 2, 4, 8, 10, 12, and 14 hours post-dose … resulted in a statistically significant improvement in attention across all post-dose time points.",
};
const VYVANSE_HALF: SourceRef = {
  ...VYVANSE_PK,
  section: "12.3 Pharmacokinetics",
  quote: "The plasma elimination half-life of dextroamphetamine was approximately … 10 to 11.3 hours in healthy adults.",
};

const CAFFEINE: SourceRef = {
  title: "Caffeine, PubChem (citing ASHP Drug Information 2013)",
  url: "https://pubchem.ncbi.nlm.nih.gov/compound/Caffeine",
  revised: "read 2026-11-05",
  section: "Absorption, Distribution and Excretion",
  quote: "Following oral administration of 100 mg of caffeine (as coffee), peak plasma concentrations of about 1.5-1.8 ug/mL are reached after 50-75 minutes.",
};
const CAFFEINE_HALF: SourceRef = { ...CAFFEINE, section: "Biological Half-Life", quote: "Caffeine has a plasma half-life (t1/2) of 3 to 5 hours in adults." };

const NO_ONSET = { value: "not stated", basis: "estimate" as const, note: "The label gives no onset time. MiOS starts the rise right after you take it." };

export const RESOURCE_PRESETS: readonly ResourceItem[] = [
  // Drinks
  {
    id: "water",
    name: "Water",
    icon: "💧",
    kind: "drink",
    serving: "1 glass (250 ml)",
    effects: { hydration: 25 },
    shape: [[0, 0], [0.25, 1], [3, 0.6], [6, 0]],
  },
  {
    id: "coffee",
    name: "Coffee",
    icon: "☕",
    kind: "drink",
    serving: "1 cup (about 95 mg caffeine)",
    caffeine: true,
    effects: { focus: 20, energy: 12, hydration: 5 },
    // Peak about 1 h, then halves roughly every 4 h (3–5 h half-life).
    shape: [[0, 0], [0.25, 0.4], [1, 1], [5, 0.5], [9, 0.25], [13, 0]],
    facts: {
      peak: { value: "50–75 minutes", basis: "reference", source: CAFFEINE },
      halfLife: { value: "3–5 hours", basis: "reference", source: CAFFEINE_HALF },
    },
  },
  {
    id: "tea",
    name: "Tea",
    icon: "🍵",
    kind: "drink",
    serving: "1 cup (about 45 mg caffeine)",
    caffeine: true,
    effects: { focus: 10, energy: 6, hydration: 12 },
    shape: [[0, 0], [0.25, 0.4], [1, 1], [5, 0.5], [9, 0.25], [13, 0]],
  },
  // Food
  {
    id: "meal",
    name: "Meal",
    icon: "🍽",
    kind: "food",
    serving: "1 full meal",
    effects: { energy: 35, hydration: 5 },
    shape: [[0, 0], [0.5, 0.6], [1, 1], [3, 0.6], [5, 0]],
  },
  {
    id: "snack",
    name: "Snack",
    icon: "🍪",
    kind: "food",
    serving: "1 snack",
    effects: { energy: 12 },
    shape: [[0, 0], [0.3, 1], [1.5, 0.3], [2, 0]],
  },
  // Sleep
  {
    id: "sleep",
    name: "Sleep",
    icon: "😴",
    kind: "sleep",
    serving: "Hours slept last night",
    effects: {},
    shape: [[0, 0]],
  },
  // Medicines (prescription focus medications)
  {
    id: "methylphenidate-ir",
    name: "Ritalin",
    detail: "Methylphenidate HCl, immediate-release",
    icon: "💊",
    kind: "medicine",
    serving: "1 dose as prescribed",
    effects: { focus: 40 },
    shape: [[0, 0], [0.5, 0.4], [2, 1], [3, 0.8], [4, 0.3], [5, 0]],
    facts: {
      onset: NO_ONSET,
      peak: { value: "about 2 hours", basis: "label", source: RITALIN },
      duration: { value: "about 4 hours", basis: "estimate", note: "Not stated in the label. Adjust duration under tolerance to match your experience." },
    },
  },
  {
    id: "methylphenidate-er",
    name: "Concerta",
    detail: "Methylphenidate HCl, extended-release",
    icon: "💊",
    kind: "medicine",
    serving: "1 dose as prescribed",
    effects: { focus: 40 },
    // Early bump at ~1 h, rising to a peak at ~6.8 h, effects through ~12 h.
    shape: [[0, 0], [1, 0.6], [2, 0.65], [6.8, 1], [10, 0.85], [12, 0.6], [14, 0]],
    facts: {
      onset: NO_ONSET,
      peak: { value: "first rise at about 1 hour, peak at 6–10 hours", basis: "label", source: CONCERTA_PK },
      duration: { value: "through 12 hours", basis: "label", source: CONCERTA_EFFECT, note: "Measured in children 6–12. MiOS fades it out over the next 2 hours." },
      halfLife: { value: "about 3.5 hours", basis: "label", source: CONCERTA_HALF },
    },
  },
  {
    id: "amphetamine-ir",
    name: "Adderall",
    detail: "Mixed amphetamine salts, immediate-release",
    icon: "💊",
    kind: "medicine",
    serving: "1 dose as prescribed",
    effects: { focus: 40, energy: 10 },
    shape: [[0, 0], [0.5, 0.3], [3, 1], [5, 0.6], [7, 0]],
    facts: {
      onset: NO_ONSET,
      peak: { value: "about 3 hours", basis: "label", source: ADDERALL },
      duration: { value: "about 6 hours", basis: "estimate", note: "Not stated in the label. Half-life (about 10 hours) is longer than the felt effect." },
      halfLife: { value: "about 10–11 hours (d-amphetamine)", basis: "label", source: ADDERALL_HALF },
    },
  },
  {
    id: "amphetamine-xr",
    name: "Adderall XR",
    detail: "Mixed amphetamine salts, extended-release",
    icon: "💊",
    kind: "medicine",
    serving: "1 dose as prescribed",
    effects: { focus: 40, energy: 10 },
    shape: [[0, 0], [1, 0.4], [3, 0.75], [7, 1], [10, 0.8], [12, 0.4], [14, 0]],
    facts: {
      onset: NO_ONSET,
      peak: { value: "about 7 hours (later after a high-fat meal)", basis: "label", source: ADDERALL_XR },
      duration: { value: "about 12 hours", basis: "estimate", source: ADDERALL_XR_EFFECT, note: "The label reports morning and afternoon effects but no hours. MiOS assumes about 12." },
      halfLife: { value: "about 10 hours (d-amphetamine, adults)", basis: "label", source: ADDERALL_XR_HALF },
    },
  },
  {
    id: "lisdexamfetamine",
    name: "Vyvanse",
    detail: "Lisdexamfetamine dimesylate",
    icon: "💊",
    kind: "medicine",
    serving: "1 dose as prescribed",
    effects: { focus: 40, energy: 10 },
    shape: [[0, 0], [1, 0.25], [2, 0.6], [3.8, 1], [10, 0.9], [14, 0.5], [16, 0]],
    facts: {
      onset: NO_ONSET,
      peak: { value: "about 3.8 hours fasted, 4.7 after a high-fat meal", basis: "label", source: VYVANSE_PK },
      duration: { value: "through 14 hours (adult study)", basis: "label", source: VYVANSE_EFFECT, note: "MiOS fades it out over the following 2 hours." },
      halfLife: { value: "about 10–11 hours (dextroamphetamine, adults)", basis: "label", source: VYVANSE_HALF },
    },
  },
];

// ---------------------------------------------------------------------------
// Nicotine (research of 2026-12-02)
//
// Three ways in: fast inhaled, slower oral, and the patch (a steady infusion).
// Nicotine clears at about the same rate whatever the form (half-life about
// 2 h), so forms differ in how fast and how much gets in. Sizes are relative
// to coffee (Focus +20, Energy +12): one cigarette for a regular user is about
// 0.5x for Focus and 0.3x for Energy. Every size and curve point is a MiOS
// estimate; onset, peak and half-life come from published studies where one
// exists. No hydration effect.
// ---------------------------------------------------------------------------

/** A: fast inhaled (cigarette, vape session, heated tobacco). */
const INHALED = [[0, 0], [0.05, 0.8], [0.12, 1], [0.5, 0.6], [1, 0.35], [2, 0.15], [3, 0.05], [4, 0]] as const;
/** B: oral (gum, lozenge, pouch). */
const ORAL = [[0, 0], [0.25, 0.45], [0.5, 0.8], [0.75, 1], [1.5, 0.75], [3, 0.4], [5, 0.12], [7, 0]] as const;
/** C1: a patch worn 24 h. */
const PATCH_24 = [[0, 0], [1, 0.05], [2, 0.4], [4, 0.85], [6, 1], [24, 0.9], [27, 0.45], [30, 0.2], [33, 0.08], [36, 0]] as const;
/** C2: a patch taken off at bedtime (16 h). */
const PATCH_16 = [[0, 0], [1, 0.05], [3, 0.5], [6, 0.85], [9, 1], [16, 0.9], [19, 0.45], [22, 0.22], [25, 0.1], [28, 0]] as const;
/** Dips below normal between doses, for people who use nicotine most days (withdrawal starts within 30 min). */
const INHALED_DIP = [[0, 0], [0.75, 0], [1.25, -0.1], [2, -0.2], [4, -0.15], [6, 0]] as const;
const ORAL_DIP = [[0, 0], [2.5, 0], [4, -0.1], [6, -0.05], [8, 0]] as const;

const est = (value: string, note?: string) => ({ value, basis: "estimate" as const, ...(note ? { note } : {}) });
const ref = (value: string, note: string) => ({ value, basis: "reference" as const, note });

const HALF_LIFE = ref("about 2 hours", "Benowitz, Hukkanen and Jacob 2009, Handb Exp Pharmacol.");
const FELT_INHALED = est("strongest for 10–20 minutes, mostly gone in 1–2 hours", "No study measures how long it's felt.");
const FELT_ORAL = est("builds over 30–60 minutes, fades over 3–5 hours", "No study measures how long it's felt.");

const inhaled = (id: string, name: string, icon: string, serving: string, focus: number, energy: number, peak: ReturnType<typeof ref>, extra: Partial<ResourceItem> = {}): ResourceItem => ({
  id,
  name,
  icon,
  kind: "nicotine",
  serving,
  nicotine: { form: "inhaled" },
  effects: { focus, energy },
  shape: INHALED,
  tail: INHALED_DIP,
  facts: { onset: est("seconds"), peak, halfLife: HALF_LIFE, duration: FELT_INHALED },
  ...extra,
});

const oral = (id: string, name: string, icon: string, serving: string, focus: number, energy: number, peak: ReturnType<typeof ref>, onset: string, halfLife = HALF_LIFE): ResourceItem => ({
  id,
  name,
  icon,
  kind: "nicotine",
  serving,
  nicotine: { form: "oral" },
  effects: { focus, energy },
  shape: ORAL,
  tail: ORAL_DIP,
  facts: { onset: est(onset), peak, halfLife, duration: FELT_ORAL },
});

const POUCH_PEAK = ref("20–65 minutes (studies disagree)", "Front Pharmacol 2024; Azzopardi et al. 2022.");
const POUCH_HALF = ref("2.2–2.4 hours", "Front Pharmacol 2024; Azzopardi et al. 2022.");

export const NICOTINE_PRESETS: readonly ResourceItem[] = [
  inhaled("cigarette", "Cigarette", "🚬", "1 cigarette (about 1–1.5 mg absorbed)", 10, 4, ref("4–7 minutes", "Hajek et al. 2017; Azzopardi et al. 2022."), {
    nicotine: { form: "inhaled", smoke: true },
    facts: {
      onset: ref("10–20 seconds to the brain", "Benowitz, Hukkanen and Jacob 2009."),
      peak: ref("4–7 minutes", "Hajek et al. 2017; Azzopardi et al. 2022."),
      halfLife: HALF_LIFE,
      duration: FELT_INHALED,
    },
  }),
  inhaled("vape-session", "Vape session", "💨", "10 puffs (about 0.5–1 mg absorbed)", 6, 2, ref("4–6 minutes", "Hajek et al. 2017."), {
    count: { unit: "puffs", perServing: 10 },
  }),
  inhaled("heated-tobacco", "Heated tobacco", "🔥", "1 stick (about 0.5–1 mg absorbed)", 6, 2, ref("a few minutes", "Phillips-Waller et al. 2021.")),
  oral("pouch-6mg", "Pouch, 6 mg", "🟤", "1 pouch, kept in 30–60 min", 8, 3, POUCH_PEAK, "5–10 minutes", POUCH_HALF),
  oral("pouch-3mg", "Pouch, 3 mg", "🟤", "1 pouch", 5, 2, POUCH_PEAK, "5–10 minutes", POUCH_HALF),
  oral("gum-4mg", "Gum, 4 mg", "🍬", "1 piece, chewed about 30 min", 8, 3, ref("about 30 minutes", "Benowitz, Hukkanen and Jacob 2009, Table 1."), "5–10 minutes"),
  oral("gum-2mg", "Gum, 2 mg", "🍬", "1 piece, chewed about 30 min", 5, 2, ref("about 30 minutes", "Benowitz, Hukkanen and Jacob 2009, Table 1."), "5–10 minutes"),
  oral("lozenge-4mg", "Lozenge, 4 mg", "🔹", "1 lozenge, dissolves in 20–30 min", 8, 3, ref("about 66 minutes", "Benowitz, Hukkanen and Jacob 2009, Table 1."), "10–15 minutes"),
  oral("lozenge-2mg", "Lozenge, 2 mg", "🔹", "1 lozenge, dissolves in 20–30 min", 4, 1, ref("about 60 minutes", "Benowitz, Hukkanen and Jacob 2009, Table 1."), "10–15 minutes"),
  {
    id: "patch-24h",
    name: "Patch, 24 h",
    icon: "🩹",
    kind: "nicotine",
    serving: "1 patch (21 mg), worn 24 hours",
    nicotine: { form: "patch" },
    effects: { focus: 3, energy: 1 },
    shape: PATCH_24,
    facts: {
      onset: ref("about 1 hour", "Benowitz, Hukkanen and Jacob 2009."),
      peak: ref("levels off after 2–4 hours", "WHO PQT 2023; Benowitz 2009 gives 3–7 hours."),
      halfLife: ref("about 2.8 hours after taking it off", "Skin keeps releasing nicotine. Transdermal vs IV nicotine study, Br J Clin Pharmacol."),
      duration: est("steady while worn, then about 6 hours", "Almost no felt hit: mainly fewer cravings."),
    },
  },
  {
    id: "patch-16h",
    name: "Patch, 16 h",
    icon: "🩹",
    kind: "nicotine",
    serving: "1 patch, taken off at bedtime",
    nicotine: { form: "patch" },
    effects: { focus: 3, energy: 1 },
    shape: PATCH_16,
    facts: {
      onset: ref("about 1 hour", "Benowitz, Hukkanen and Jacob 2009."),
      peak: ref("about 9 hours", "WHO PQT 2023."),
      halfLife: ref("about 3 hours after taking it off", "WHO PQT 2023."),
      duration: est("steady while worn, then about 6 hours", "Almost no felt hit: mainly fewer cravings."),
    },
  },
];

export const PRESETS_BY_ID: ReadonlyMap<string, ResourceItem> = new Map([...RESOURCE_PRESETS, ...NICOTINE_PRESETS].map((p) => [p.id, p]));

export const MEDICINE_DISCLAIMER =
  "For personal tracking only. Not medical advice. Curves are rough shapes based on published prescribing information and averages from studies; your body may differ. Never change how you take a medicine because of this app. Talk to your prescriber.";

// ---------------------------------------------------------------------------
// Which preset a daily medicine is, from the name typed for it
// ---------------------------------------------------------------------------

/** Lower case, the dose dropped, punctuation as spaces: "Concerta 36 mg" → "concerta". */
const normalizeName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/\s+\d.*$/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** How many letters to add, remove, change or swap with the next one to turn one word into the other. */
const editDistance = (a: string, b: string): number => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
};

/** Every name a medicine preset goes by (brand, generic), each pointing at one preset only. */
const MEDICINE_NAMES: ReadonlyMap<string, ResourceItem> = (() => {
  const seen = new Map<string, ResourceItem | null>();
  for (const p of RESOURCE_PRESETS) {
    if (p.kind !== "medicine") continue;
    const generic = p.detail?.split(",")[0] ?? "";
    for (const n of new Set([p.name, generic, generic.split(" ")[0]].map(normalizeName).filter(Boolean))) {
      // A name two presets share (methylphenidate) can't tell them apart.
      seen.set(n, seen.has(n) && seen.get(n) !== p ? null : p);
    }
  }
  return new Map([...seen].filter((e): e is [string, ResourceItem] => e[1] !== null));
})();

/**
 * The medicine preset a typed name means: its brand or generic name, in any
 * case, with or without the dose, or with a small typo. Undefined when it's
 * none of them, or could be more than one.
 */
export const medicinePresetFor = (name: string): ResourceItem | undefined => {
  const key = normalizeName(name);
  if (!key) return undefined;
  const exact = MEDICINE_NAMES.get(key);
  if (exact) return exact;
  const allowed = key.length >= 8 ? 2 : key.length >= 5 ? 1 : 0;
  let best: ResourceItem | undefined;
  let bestDistance = Infinity;
  let tied = false;
  for (const [n, p] of MEDICINE_NAMES) {
    const d = editDistance(key, n);
    if (d < bestDistance) [best, bestDistance, tied] = [p, d, false];
    else if (d === bestDistance && p !== best) tied = true;
  }
  return bestDistance <= allowed && !tied ? best : undefined;
};

/** The preset a daily medicine is: chosen when it was set up, or recognized from its name. */
export const presetOfMed = (med: { name: string; presetId?: string }): string | undefined =>
  med.presetId ?? medicinePresetFor(med.name)?.id;
