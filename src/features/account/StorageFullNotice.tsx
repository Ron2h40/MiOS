"use client";

import Link from "next/link";
import { useAccount } from "@/state/account";
import { useStorageHealth } from "@/state/storageHealth";
import s from "./account.module.css";

/** Shown while this browser's storage for MiOS is full and changes can't be saved on this device. */
export function StorageFullNotice() {
  const full = useStorageHealth((st) => st.full);
  const syncing = useAccount((st) => !!st.account && st.phase !== "off" && st.phase !== "error");
  if (!full) return null;
  return (
    <section className={s.storageFull} role="alert">
      <div>
        <div className={s.storageFullTitle}>This device&apos;s storage for MiOS is full</div>
        <div className={s.storageFullSub}>
          {syncing
            ? "New changes can't be saved on this device, but they're still saved to your account."
            : "New changes can't be saved on this device and will be lost when MiOS closes. Export your data, or sign in to keep it in your account."}
        </div>
      </div>
      <Link href="/settings">Settings</Link>
    </section>
  );
}
