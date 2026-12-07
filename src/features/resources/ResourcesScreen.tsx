"use client";

import { useState } from "react";
import {
  DEFAULT_TOLERANCE,
  MEDICINE_DISCLAIMER,
  NICOTINE_PRESETS,
  PRESETS_BY_ID,
  RESOURCE_PRESETS,
  TOLERANCE_RANGE,
  type CurveFact,
  type ResourceEntry,
  type ResourceItem,
  type ResourceKey,
} from "@/core";
import { useNow, useResources } from "@/state/hooks";
import { useMios } from "@/state/store";
import { formatTime, fromLocalInput, toLocalInput } from "@/ui/format";
import { Button, Card, Empty } from "@/ui/primitives";
import { useToast } from "@/ui/toast";
import { MedsCard } from "@/features/meds/MedsCard";
import { ChartLegend, ChartTable, DayChart, RESOURCE_LABEL } from "./DayChart";
import { logPreset } from "./logPreset";
import { NicotineLog } from "./NicotineLog";
import { DrainReset } from "./DrainReset";
import { ResourceStrip } from "./ResourceStrip";
import s from "./resources.module.css";

const DAY_MS = 24 * 3_600_000;
const BASIS_LABEL = { label: "FDA label", reference: "Reference", estimate: "MiOS estimate" } as const;

export function ResourcesScreen() {
  const now = useNow(60_000);
  const nowMs = Date.parse(now);
  const [offset, setOffset] = useState(0);
  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  const dayStart = today.getTime() + offset * DAY_MS;
  const { series, at, drain } = useResources(now, dayStart);
  const [showTable, setShowTable] = useState(false);

  const dayName =
    offset === 0
      ? "Today"
      : offset === -1
        ? "Yesterday"
        : new Date(dayStart).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

  return (
    <div className={s.screen}>
      <header>
        <h1 className={s.pageTitle}>Resources</h1>
        <p className={s.lead}>What you eat, drink, sleep and take moves your Focus, Energy and Hydration. Rough estimates, not measurements.</p>
      </header>

      <ResourceStrip />

      <div className={s.columns}>
        <div className={s.stack}>
          <Card
            title="Your day"
            action={
              <div className={s.toolbar}>
                <Button size="sm" variant="icon" onClick={() => setOffset((o) => o - 1)} aria-label="Previous day">
                  ‹
                </Button>
                <span className={s.dayLabel}>{dayName}</span>
                <Button size="sm" variant="icon" onClick={() => setOffset((o) => o + 1)} disabled={offset >= 0} aria-label="Next day">
                  ›
                </Button>
              </div>
            }
          >
            <div className={s.stack}>
              <ChartLegend />
              <DayChart series={series} dayStart={dayStart} now={at} />
              <div className={s.toolbar}>
                <Button size="sm" variant="plain" onClick={() => setShowTable((v) => !v)} aria-expanded={showTable}>
                  {showTable ? "Hide table" : "Show as table"}
                </Button>
                <DrainReset drain={offset === 0 ? drain : null} />
              </div>
              {showTable && <ChartTable series={series} />}
            </div>
          </Card>

          <MedsCard now={nowMs} />
          <MedicineCard />
        </div>

        <aside className={s.stack}>
          <LogCard />
          <HistoryCard dayStart={dayStart} />
          <ToleranceCard />
        </aside>
      </div>
    </div>
  );
}

/** Logs, grouped by the resource each one mostly moves. */
const FOCUS_DRINKS = RESOURCE_PRESETS.filter((p) => p.kind === "drink" && p.effects.focus);
const MEDICINES = RESOURCE_PRESETS.filter((p) => p.kind === "medicine");
const FOODS = RESOURCE_PRESETS.filter((p) => p.kind === "food");
const OTHER_DRINKS = RESOURCE_PRESETS.filter((p) => p.kind === "drink" && !p.effects.focus);

/** C2 + C3: one-tap presets, sleep, and logging at another time. */
function LogCard() {
  const logResource = useMios((st) => st.logResource);
  const removeResource = useMios((st) => st.removeResource);
  const toast = useToast((st) => st.show);
  const [at, setAt] = useState("");
  const [sleep, setSleep] = useState("7.5");

  const log = (item: ResourceItem) => {
    const { entry, text } = logPreset(item, fromLocalInput(at));
    toast(text, "info", { label: "Undo", onClick: () => removeResource(entry.id) });
    // An earlier time is for this one item; the next tap is "now" again.
    setAt("");
  };

  const grid = (items: readonly ResourceItem[], sub: (p: ResourceItem) => string | undefined) => (
    <div className={s.presetGrid}>
      {items.map((p) => (
        <button key={p.id} type="button" className={s.preset} onClick={() => log(p)}>
          <span className={s.presetName}>
            {p.icon} {p.name}
          </span>
          <span className={s.presetSub}>{sub(p)}</span>
        </button>
      ))}
    </div>
  );

  return (
    <Card title="Log" hint="One tap logs it now, or pick a time first.">
      <div className={s.stack}>
        <label>
          When (leave empty for now)
          <input type="datetime-local" value={at} max={toLocalInput(new Date().toISOString())} onChange={(e) => setAt(e.target.value)} />
        </label>
        {at && (
          <span className={s.presetSub}>
            The next item you tap is logged at {formatTime(fromLocalInput(at)!)}, then this goes back to now.{" "}
            <button type="button" className={s.linkButton} onClick={() => setAt("")}>
              Clear
            </button>
          </span>
        )}

        <LogPart resource="focus">
          <LogDrop icon="☕" title="Drinks" items={FOCUS_DRINKS}>
            {grid(FOCUS_DRINKS, (p) => p.serving)}
          </LogDrop>
          <LogDrop icon="💊" title="Medicine" items={MEDICINES}>
            {grid(MEDICINES, (p) => p.detail)}
            <span className={s.presetSub}>Tracking only, not medical advice. Details and sources below the chart.</span>
          </LogDrop>
          <LogDrop icon="🚬" title="Nicotine" items={NICOTINE_PRESETS}>
            <NicotineLog onLog={log} />
          </LogDrop>
        </LogPart>

        <LogPart resource="energy">
          {grid(FOODS, (p) => p.serving)}
          <div className={s.row}>
            <label>
              Hours slept
              <input type="number" min={0} max={16} step={0.5} value={sleep} onChange={(e) => setSleep(e.target.value)} />
            </label>
            <Button
              disabled={!(Number(sleep) >= 0 && Number(sleep) <= 16)}
              onClick={() => {
                logResource("sleep", { at: fromLocalInput(at), hours: Number(sleep) });
                toast(`${sleep} hours of sleep logged.`);
                setAt("");
              }}
            >
              😴 Log sleep
            </Button>
          </div>
          <span className={s.presetSub}>Log sleep when you wake up. It sets the day&apos;s starting Energy and Focus.</span>
        </LogPart>

        <LogPart resource="hydration">{grid(OTHER_DRINKS, (p) => p.serving)}</LogPart>
      </div>
    </Card>
  );
}

/** One resource's part of the Log card, in that resource's color. */
function LogPart({ resource, children }: { resource: ResourceKey; children: React.ReactNode }) {
  return (
    <section className={`${s.logPart} ${s[resource]}`} aria-label={`Log for ${RESOURCE_LABEL[resource]}`}>
      <span className={s.logPartTitle}>
        <span className={s.swatch} aria-hidden />
        {RESOURCE_LABEL[resource]}
      </span>
      {children}
    </section>
  );
}

/** A collapsed group of presets; its summary names what's inside, once per form ("Gum", not each strength). */
function LogDrop({ icon, title, items, children }: { icon: string; title: string; items: readonly ResourceItem[]; children: React.ReactNode }) {
  return (
    <details className={s.drop}>
      <summary>
        <span className={s.dropTitle}>
          <span aria-hidden>{icon}</span> {title}
        </span>
        <span className={s.dropNames}>{[...new Set(items.map((p) => p.name.split(",")[0]))].join(", ")}</span>
      </summary>
      <div className={s.dropBody}>{children}</div>
    </details>
  );
}

function HistoryCard({ dayStart }: { dayStart: number }) {
  const entries = useMios((st) => st.resourceEntries);
  const removeResource = useMios((st) => st.removeResource);
  const day = entries
    .filter((e) => Date.parse(e.at) >= dayStart && Date.parse(e.at) < dayStart + DAY_MS)
    .sort((a, b) => b.at.localeCompare(a.at));

  return (
    <Card title="Logged" hint="Tap a time to change it. Remove anything logged by mistake.">
      {day.length ? (
        <ul className={s.entries}>
          {day.map((e) => (
            <LoggedEntry key={e.id} entry={e} onRemove={() => removeResource(e.id)} />
          ))}
        </ul>
      ) : (
        <Empty>Nothing logged this day.</Empty>
      )}
    </Card>
  );
}

/** One logged item. Its time can be fixed when it was logged late. */
function LoggedEntry({ entry: e, onRemove }: { entry: ResourceEntry; onRemove: () => void }) {
  const moveResource = useMios((st) => st.moveResource);
  const [editing, setEditing] = useState<string | null>(null);
  const item = PRESETS_BY_ID.get(e.itemId);
  return (
    <li className={s.entry}>
      {editing === null ? (
        <button type="button" className={`${s.time} ${s.linkButton}`} onClick={() => setEditing(toLocalInput(e.at))} aria-label={`Change the time of ${item?.name ?? "this item"}`}>
          {formatTime(e.at)}
        </button>
      ) : (
        <span className={s.editTime}>
          <input
            type="datetime-local"
            aria-label="When"
            value={editing}
            max={toLocalInput(new Date().toISOString())}
            onChange={(ev) => setEditing(ev.target.value)}
          />
          <Button
            size="sm"
            variant="primary"
            disabled={!editing}
            onClick={() => {
              moveResource(e.id, fromLocalInput(editing)!);
              setEditing(null);
            }}
          >
            Save
          </Button>
          <Button size="sm" variant="plain" onClick={() => setEditing(null)}>
            Cancel
          </Button>
        </span>
      )}
      <span>
        {item?.icon} {item?.name ?? e.itemId}
        {e.hours !== undefined && ` · ${e.hours} h`}
        {e.count !== undefined && item?.count && ` · ${e.count} ${item.count.unit}`}
      </span>
      <Button size="sm" variant="plain" onClick={onRemove} aria-label={`Remove ${item?.name}`}>
        Remove
      </Button>
    </li>
  );
}

/** C3 medicine screen: disclaimer, and every number's source. */
function MedicineCard() {
  const meds = [...RESOURCE_PRESETS.filter((p) => p.kind === "medicine" || p.facts), ...NICOTINE_PRESETS];
  return (
    <Card title="Medicine, caffeine and nicotine details" hint="Where each curve comes from.">
      <p className={s.disclaimer} role="note">
        {MEDICINE_DISCLAIMER}
      </p>
      {meds.map((m) => (
        <div key={m.id} className={s.med}>
          <div className={s.medHead}>
            <strong>
              {m.icon} {m.name}
            </strong>
            {m.detail && <span className={s.presetSub}>{m.detail}</span>}
          </div>
          <div className={s.facts}>
            {(["onset", "peak", "duration", "halfLife"] as const).map((key) =>
              m.facts?.[key] ? <Fact key={key} label={{ onset: "Onset", peak: "Peak", duration: "Lasts", halfLife: "Half-life" }[key]} fact={m.facts[key]!} /> : null,
            )}
          </div>
        </div>
      ))}
    </Card>
  );
}

function Fact({ label, fact }: { label: string; fact: CurveFact }) {
  return (
    <div className={s.fact}>
      <span className={s.factLabel}>{label}</span>
      <span>
        {fact.value}
        <span className={`${s.basis} ${s[`basis_${fact.basis}`]}`}>{BASIS_LABEL[fact.basis]}</span>
        {fact.note && <span className={s.presetSub}> {fact.note}</span>}
        {fact.source && (
          <details>
            <summary className={s.presetSub}>Source</summary>
            <blockquote className={s.quote}>
              &ldquo;{fact.source.quote}&rdquo;
              <br />
              <a href={fact.source.url} target="_blank" rel="noopener noreferrer">
                {fact.source.title}
              </a>
              {fact.source.section && `, ${fact.source.section}`}, revised {fact.source.revised}
            </blockquote>
          </details>
        )}
      </span>
    </div>
  );
}

/** C4: personal tolerance for any item. */
function ToleranceCard() {
  const tolerances = useMios((st) => st.tolerances);
  const setTolerance = useMios((st) => st.setTolerance);
  const [itemId, setItemId] = useState("coffee");
  const item = PRESETS_BY_ID.get(itemId)!;
  const tol = tolerances[itemId] ?? DEFAULT_TOLERANCE;
  const adjusted = Object.keys(tolerances);

  const slider = (key: "strength" | "duration", label: string) => (
    <label className={s.slider}>
      {label}
      <input
        type="range"
        min={TOLERANCE_RANGE.min * 100}
        max={TOLERANCE_RANGE.max * 100}
        step={5}
        value={Math.round(tol[key] * 100)}
        onChange={(e) => setTolerance(itemId, { ...tol, [key]: Number(e.target.value) / 100 })}
      />
      <span>{Math.round(tol[key] * 100)}%</span>
    </label>
  );

  return (
    <Card title="Your tolerance" hint="Make any item match how it works for you.">
      <div className={s.stack}>
        <label>
          Item
          <select value={itemId} onChange={(e) => setItemId(e.target.value)}>
            {[...RESOURCE_PRESETS, ...NICOTINE_PRESETS].map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {tolerances[p.id] ? " (adjusted)" : ""}
              </option>
            ))}
          </select>
        </label>
        <div className={s.tol}>
          <div className={s.tolHead}>
            <span>
              {item.icon} {item.name}
            </span>
            {tolerances[itemId] && (
              <Button size="sm" variant="plain" onClick={() => setTolerance(itemId, null)}>
                Reset
              </Button>
            )}
          </div>
          {slider("strength", "Strength")}
          {slider("duration", "Duration")}
        </div>
        {adjusted.length > 0 && (
          <span className={s.presetSub}>Adjusted: {adjusted.map((id) => PRESETS_BY_ID.get(id)?.name ?? id).join(", ")}</span>
        )}
      </div>
    </Card>
  );
}
