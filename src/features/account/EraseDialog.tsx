"use client";

import { useState } from "react";
import { authMessage } from "@/integrations/firebase/auth";
import { useAccount } from "@/state/account";
import { Button, Dialog } from "@/ui/primitives";
import { PasswordField } from "./PasswordField";
import s from "./account.module.css";

/**
 * Erase everything, for an account with sealed months: they're protected in
 * the account, so erasing them needs the person to confirm it's them first,
 * as deleting the account does. `erase` does the rest once that worked.
 */
export function EraseDialog({ onClose, erase }: { onClose: () => void; erase: (password?: string) => Promise<void> }) {
  const account = useAccount((st) => st.account)!;
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const google = account.provider === "google";

  const go = async () => {
    setBusy(true);
    setError("");
    try {
      await erase(google ? undefined : password);
      onClose();
    } catch (e) {
      const code = (e as { code?: string })?.code ?? "";
      setError(
        code.startsWith("auth/")
          ? authMessage(e)
          : "Couldn't finish erasing. Check your connection and try again; anything not erased yet is still there.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Erase everything?"
      actions={
        <>
          <Button variant="plain" onClick={onClose} disabled={busy}>
            Keep my data
          </Button>
          <Button variant="danger" onClick={() => void go()} disabled={busy || (!google && !password)}>
            {busy ? "Erasing…" : "Erase everything"}
          </Button>
        </>
      }
    >
      <p className={s.lead}>
        This erases all tasks, stats, AI notes and settings in your account and on every device. MiOS saves a backup of
        them first, which you can restore for 14 days.
      </p>
      <p className={s.lead}>
        Older months filed away as history are erased too, for good: backups don&apos;t hold them. They&apos;re protected
        in your account, so confirm it&apos;s you first.
      </p>
      <div className={s.form}>
        {google ? (
          <p className={s.notice}>Google will ask you to confirm it&apos;s you.</p>
        ) : (
          <PasswordField label="Your password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        )}
        {error && (
          <p className={s.error} role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
