"use client";

import { useEffect, useState } from "react";
import { accountBackups, restoreBackup, type BackupInfo } from "@/state/account";
import { Button, Dialog } from "@/ui/primitives";
import { useToast } from "@/ui/toast";
import s from "./account.module.css";

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** "12 tasks · 30 resource logs": the kinds people recognize, in a fixed order. */
const summary = (counts: Record<string, number>) => {
  const kinds: [string, string][] = [
    ["tasks", "tasks"],
    ["repeats", "repeating tasks"],
    ["resources", "resource logs"],
    ["meds", "medicines"],
    ["events", "days of activity"],
  ];
  const parts = kinds.filter(([k]) => counts[k]).map(([k, label]) => `${counts[k]} ${label}`);
  return parts.length ? parts.join(" · ") : "Nothing saved yet";
};

/** Settings → Account: the account's backups from the last 14 days, and putting one back. */
export function RestoreBackupDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast((t) => t.show);
  const [list, setList] = useState<BackupInfo[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    accountBackups()
      .then((b) => live && setList(b))
      .catch(() => live && setError("Couldn't load your backups. Check your connection and try again."));
    return () => {
      live = false;
    };
  }, []);

  const restore = async (b: BackupInfo) => {
    if (!confirm(`Replace your data on every device with the backup from ${when(b.at)}? MiOS saves a backup of your data as it is now first, so you can undo this.`)) return;
    setBusy(b.id);
    setError("");
    try {
      await restoreBackup(b.id);
      toast(`Restored the backup from ${when(b.at)}.`);
      onClose();
    } catch (e) {
      setError(e instanceof Error && e.message.startsWith("MiOS") ? e.message : "Couldn't restore that backup. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Restore a backup"
      actions={
        <Button variant="plain" onClick={onClose} disabled={!!busy}>
          Close
        </Button>
      }
    >
      <p className={s.lead}>
        MiOS saves a backup of your account each day, and before anything that deletes a lot at once. Each one is kept for 14
        days.
      </p>
      {error && <p className={s.error}>{error}</p>}
      {!list && !error && <p className={s.notice}>Loading your backups…</p>}
      {list?.length === 0 && <p className={s.notice}>No backups yet. The first one is saved the next time MiOS syncs.</p>}
      {!!list?.length && (
        <ul className={s.backups}>
          {list.map((b) => (
            <li key={b.id}>
              <div>
                <strong>{when(b.at)}</strong>
                <span>{b.reason}</span>
                <span>{summary(b.counts)}</span>
              </div>
              <Button onClick={() => void restore(b)} disabled={!!busy}>
                {busy === b.id ? "Restoring…" : "Restore"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
