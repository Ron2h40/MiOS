import type { ReactNode } from "react";
import s from "./calendar.module.css";

/** A titled part inside a card (e.g. Google, then calendar files, inside "Calendars"). */
export function Subsection({ title, hint, action, children }: { title: ReactNode; hint?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className={s.subsection}>
      <header className={s.subsectionHead}>
        <div>
          <h3 className={s.subsectionTitle}>{title}</h3>
          {hint && <p className={s.subsectionHint}>{hint}</p>}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}
