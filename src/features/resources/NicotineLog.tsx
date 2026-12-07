"use client";

import { NICOTINE_PRESETS, type ResourceItem } from "@/core";
import { useMios } from "@/state/store";
import s from "./resources.module.css";

const MAX_PUFFS = 200;

/**
 * Resources → Log: the nicotine presets, the vape session's puff count, which
 * presets sit on the Focus card, and the "most days" switch. Neutral wording
 * throughout: a log, never a boost.
 */
export function NicotineLog({ onLog }: { onLog: (item: ResourceItem) => void }) {
  const settings = useMios((st) => st.settings);
  const updateSettings = useMios((st) => st.updateSettings);
  const shortcuts = settings.nicotineShortcuts ?? [];
  const puffs = settings.vapePuffs ?? 10;

  const toggleShortcut = (id: string) =>
    updateSettings({ nicotineShortcuts: shortcuts.includes(id) ? shortcuts.filter((x) => x !== id) : [...shortcuts, id] });

  return (
    <div className={s.group}>
      <span className={s.groupTitle}>Nicotine</span>
      <div className={s.presetGrid}>
        {NICOTINE_PRESETS.map((p) => (
          <button key={p.id} type="button" className={s.preset} onClick={() => onLog(p)}>
            <span className={s.presetName}>
              {p.icon} {p.name}
            </span>
            <span className={s.presetSub}>{p.count ? `${puffs} ${p.count.unit}` : p.serving}</span>
          </button>
        ))}
      </div>
      <label className={s.inline}>
        Puffs per vape session
        <input
          type="number"
          min={1}
          max={MAX_PUFFS}
          step={1}
          value={puffs}
          onChange={(e) => {
            const n = Math.round(Number(e.target.value));
            if (n >= 1 && n <= MAX_PUFFS) updateSettings({ vapePuffs: n });
          }}
        />
      </label>
      <div className={s.group}>
        <span className={s.presetSub}>Shortcuts on the Focus card:</span>
        <div className={s.toggles}>
          {NICOTINE_PRESETS.map((p) => (
            <button key={p.id} type="button" className={s.toggle} aria-pressed={shortcuts.includes(p.id)} onClick={() => toggleShortcut(p.id)}>
              {p.name}
            </button>
          ))}
        </div>
      </div>
      <label className={s.check}>
        <input type="checkbox" checked={!!settings.dailyNicotine} onChange={(e) => updateSettings({ dailyNicotine: e.target.checked })} />
        <span>
          I use nicotine most days
          <span className={s.presetSub}>
            {" "}
            The chart then shows the dip below your normal level between doses, and doses close together counting for less. Patches have
            neither.
          </span>
        </span>
      </label>
      <span className={s.presetSub}>Tracking only, not medical advice. Every curve is an estimate; details and sources below the chart.</span>
    </div>
  );
}
