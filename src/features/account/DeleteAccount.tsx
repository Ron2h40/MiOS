"use client";

import { useState, type FormEvent } from "react";
import { addPassword, authMessage } from "@/integrations/firebase/auth";
import { accountRefreshed, deleteAccount, useAccount } from "@/state/account";
import { Button, Card, Dialog } from "@/ui/primitives";
import { useToast } from "@/ui/toast";
import { PasswordField } from "./PasswordField";
import { RestoreBackupDialog } from "./RestoreBackup";
import s from "./account.module.css";

/** Settings: who's signed in, and the way out. Shown only when signed in. */
export function AccountCard() {
  const account = useAccount((st) => st.account);
  const [deleting, setDeleting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [restoring, setRestoring] = useState(false);
  if (!account) return null;
  return (
    <Card title="Account" hint="Signed in, so your data also lives in your account and follows you to other devices.">
      <p className={s.lead}>
        {account.email}
        {account.provider === "google" ? (account.hasPassword ? " · Google, or email and password" : " · Google") : " · email and password"}
      </p>
      {account.provider === "google" && !account.hasPassword && (
        <p className={s.notice}>
          Add a password to also sign in with your email, without Google. Handy where Google sign-in gets in the way, like
          Chrome on iPhone and iPad switching its own account.
        </p>
      )}
      <div className={s.cardActions}>
        {account.provider === "google" && !account.hasPassword && <Button onClick={() => setAdding(true)}>Add a password</Button>}
        {account.verified && <Button onClick={() => setRestoring(true)}>Restore a backup</Button>}
        <Button variant="danger" onClick={() => setDeleting(true)}>
          Delete my account
        </Button>
      </div>
      {adding && <AddPasswordDialog onClose={() => setAdding(false)} />}
      {restoring && <RestoreBackupDialog onClose={() => setRestoring(false)} />}
      {deleting && <DeleteAccountDialog onClose={() => setDeleting(false)} />}
    </Card>
  );
}

/** A Google account gets a password too: same account, a second way in. */
function AddPasswordDialog({ onClose }: { onClose: () => void }) {
  const account = useAccount((st) => st.account)!;
  const toast = useToast((t) => t.show);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mismatch = confirm.length > 0 && confirm !== password;

  const go = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return;
    setBusy(true);
    setError("");
    try {
      accountRefreshed(await addPassword(password));
      toast(`Password added. You can now also sign in with ${account.email} and this password.`);
      onClose();
    } catch (err) {
      setError(authMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Add a password"
      actions={
        <>
          <Button variant="plain" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form="add-password" variant="primary" disabled={busy || !password || password !== confirm}>
            {busy ? "Adding…" : "Add password"}
          </Button>
        </>
      }
    >
      <p className={s.lead}>
        Then you can sign in as <strong>{account.email}</strong> with Continue with Google or with this password. It&apos;s
        the same account either way. Google may ask you to confirm it&apos;s you first.
      </p>
      <form id="add-password" className={s.form} onSubmit={(e) => void go(e)}>
        <PasswordField label="New password" autoComplete="new-password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} />
        <PasswordField
          label="Confirm password"
          autoComplete="new-password"
          required
          value={confirm}
          invalid={mismatch}
          onChange={(e) => setConfirm(e.target.value)}
        />
        {mismatch && <p className={s.error}>The passwords don&apos;t match.</p>}
        {error && (
          <p className={s.error} role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}

function DeleteAccountDialog({ onClose }: { onClose: () => void }) {
  const account = useAccount((st) => st.account)!;
  const toast = useToast((t) => t.show);
  const [password, setPassword] = useState("");
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const google = account.provider === "google";

  const go = async () => {
    setBusy(true);
    setError("");
    try {
      await deleteAccount(google ? undefined : password);
      toast("Your account and everything in it are deleted.");
      onClose();
    } catch (e) {
      const code = (e as { code?: string })?.code ?? "";
      setError(
        code.startsWith("auth/")
          ? authMessage(e)
          : code === "permission-denied"
            ? "The server refused to delete your synced data, so nothing was deleted. Its security rules may be out of date."
            : "Couldn't finish deleting. Check your connection and try again; your account is still there.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Delete your account?"
      actions={
        <>
          <Button variant="plain" onClick={onClose} disabled={busy}>
            Keep my account
          </Button>
          <Button variant="danger" onClick={() => void go()} disabled={busy || !sure || (!google && !password)}>
            {busy ? "Deleting…" : "Delete for good"}
          </Button>
        </>
      }
    >
      <p className={s.lead}>
        This deletes your MiOS account ({account.email}) and everything synced to it: tasks, history, stats, calendars and
        AI notes, on every device. This browser is cleared too. It can&apos;t be undone. If you want a copy, use Export
        JSON in Settings first.
      </p>
      <p className={s.lead}>
        Events MiOS added to the &ldquo;MiOS&rdquo; calendar in your Google Calendar stay there; delete that calendar in
        Google if you don&apos;t want them.
      </p>
      <div className={s.form}>
        {google ? (
          <p className={s.notice}>Google will ask you to confirm it&apos;s you.</p>
        ) : (
          <PasswordField
            label="Your password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        )}
        <label className={s.check}>
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
          I understand this can&apos;t be undone
        </label>
        {error && (
          <p className={s.error} role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
