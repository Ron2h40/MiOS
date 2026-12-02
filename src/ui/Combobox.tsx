"use client";

import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import s from "./combobox.module.css";

export interface ComboOption {
  value: string;
  /** A second line, e.g. the generic name. */
  detail?: string;
  icon?: string;
}

/**
 * A text field with MiOS's own dropdown of suggestions. Typing narrows the
 * list (names that start with what you typed come first); free text is
 * allowed too. Arrow keys move, Enter picks, Escape closes.
 */
export function Combobox({
  value,
  onChange,
  options,
  placeholder,
  maxLength,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  options: readonly ComboOption[];
  placeholder?: string;
  maxLength?: number;
  ariaLabel?: string;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);

  const shown = useMemo(() => {
    const q = value.trim().toLowerCase();
    if (!q) return [...options];
    const hits = options.filter((o) => `${o.value} ${o.detail ?? ""}`.toLowerCase().includes(q));
    // Names that start with what was typed come first.
    return hits.sort((a, b) => Number(!a.value.toLowerCase().startsWith(q)) - Number(!b.value.toLowerCase().startsWith(q)));
  }, [value, options]);

  const exact = shown.length === 1 && shown[0].value.toLowerCase() === value.trim().toLowerCase();
  const visible = open && shown.length > 0 && !exact;

  const pick = (o: ComboOption) => {
    onChange(o.value);
    setOpen(false);
    setActive(-1);
    input.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(shown.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter" && visible && active >= 0 && shown[active]) {
      e.preventDefault();
      pick(shown[active]);
    } else if (e.key === "Escape" && visible) {
      e.preventDefault();
      setOpen(false);
    }
  };

  /** What was typed, in bold, inside the name. */
  const mark = (text: string) => {
    const q = value.trim();
    const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
    if (i < 0) return text;
    return (
      <>
        {text.slice(0, i)}
        <strong>{text.slice(i, i + q.length)}</strong>
        {text.slice(i + q.length)}
      </>
    );
  };

  return (
    <div className={s.combo}>
      <input
        ref={input}
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        aria-label={ariaLabel}
        role="combobox"
        aria-expanded={visible}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={visible && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {visible && (
        <ul className={s.list} id={listId} role="listbox">
          {shown.map((o, i) => (
            <li
              key={o.value}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={`${s.option} ${i === active ? s.active : ""}`}
              // Keep focus in the field, so the list doesn't close before the pick lands.
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(o)}
            >
              {o.icon && (
                <span className={s.icon} aria-hidden>
                  {o.icon}
                </span>
              )}
              <span className={s.text}>
                <span className={s.name}>{mark(o.value)}</span>
                {o.detail && <span className={s.detail}>{o.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
