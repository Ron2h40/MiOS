import type { Metadata } from "next";
import { ActivityScreen } from "@/features/activity/ActivityScreen";
import { HydrationGate } from "@/ui/HydrationGate";

export const metadata: Metadata = { title: "Activity" };

export default function ActivityPage() {
  return (
    <HydrationGate>
      <ActivityScreen />
    </HydrationGate>
  );
}
