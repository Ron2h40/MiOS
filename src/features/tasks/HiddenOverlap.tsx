"use client";

import { findProtectedConflicts, type ISODateTime } from "@/core";
import { useHiddenBusy } from "@/state/hooks";
import { useMios } from "@/state/store";
import s from "./tasks.module.css";

/**
 * Hidden calendars don't block time, but planning a task over one of their
 * items says so, so nothing gets planned over them by accident.
 */
export function HiddenOverlapNote({ start, estimateMinutes }: { start?: ISODateTime; estimateMinutes?: number }) {
  const hiddenBusy = useHiddenBusy();
  const fallback = useMios((st) => st.settings.defaultEstimateMinutes);
  if (!start || !hiddenBusy.length) return null;
  const hit = findProtectedConflicts(start, estimateMinutes ?? fallback, [], hiddenBusy)[0];
  if (!hit) return null;
  return (
    <p className={`${s.callout} ${s.calloutInfo}`} role="status">
      Heads up: this overlaps “{hit.label}”{hit.calendar ? ` on ${hit.calendar}` : ""}, a calendar you hid.
    </p>
  );
}
