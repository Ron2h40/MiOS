import type { Metadata } from "next";
import { DemoPresenter } from "@/features/demo/DemoPresenter";

/** The demo, for presenting MiOS: made-up data kept in this tab, never anyone's account. */
export const metadata: Metadata = {
  title: { absolute: "MiOS demo engine" },
  robots: { index: false, follow: false },
};

export default function DemoPage() {
  return <DemoPresenter />;
}
