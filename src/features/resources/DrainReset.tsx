"use client";

import type { ResourceKey } from "@/core";
import { useMios } from "@/state/store";
import { Button } from "@/ui/primitives";
import { useToast } from "@/ui/toast";
import s from "./resources.module.css";

/**
 * Under a resources chart: how much running tasks have drained today, and a
 * reset for when a task was left running by mistake (forgotten, or restarted
 * by a sync glitch). Pass a drain only for today's chart.
 */
export function DrainReset({ drain }: { drain: Partial<Record<ResourceKey, number>> | null }) {
  const resetDrain = useMios((st) => st.resetDrain);
  const toast = useToast((t) => t.show);
  const focus = Math.round(drain?.focus ?? 0);
  const energy = Math.round(drain?.energy ?? 0);

  return (
    <>
      <span className={s.presetSub}>
        Running tasks drain Focus and Energy too{focus > 0 ? `: −${focus} Focus and −${energy} Energy today so far.` : "."}
      </span>
      {focus > 0 && (
        <Button
          size="sm"
          variant="plain"
          onClick={() => {
            const ok = confirm(
              "Reset the drain? Today's drain from running tasks so far stops counting, so Focus and Energy go back to what your sleep, food, drinks and medicine give. Use it when a task was left running by mistake. Tasks you run from now on drain as usual.",
            );
            if (!ok) return;
            resetDrain();
            toast("Drain reset. Focus and Energy are back to what you've logged.");
          }}
        >
          Reset the drain
        </Button>
      )}
    </>
  );
}
