"use client";

import { useEffect, useRef, useState } from "react";
import { aiAccessNotice } from "@/ai/access";
import { firebaseConfigured } from "@/integrations/firebase/client";
import { chooseFirstSync, retrySync, startAccountWatch, useAccount } from "@/state/account";
import { sealedToday, sealOldMonths } from "@/state/sealing";
import { formatWhen } from "@/ui/format";
import { Button, Dialog } from "@/ui/primitives";
import { FeedbackLink } from "./FeedbackLink";
import { SignInDialog, VerifyDialog } from "./SignInDialog";
import { SignOutDialog } from "./SignOutDialog";
import s from "./account.module.css";

/**
 * History in chunks: once a day per device (checked hourly), months old
 * enough are sealed, after sync has settled when signed in. A failure leaves
 * everything in place and is tried again at the next check.
 */
function useSealing() {
  const status = useAccount((st) => st.status);
  const phase = useAccount((st) => st.phase);
  useEffect(() => {
    if (status === "loading") return;
    const check = () => {
      if (sealedToday()) return;
      void sealOldMonths().catch((e) => console.warn("MiOS couldn't file away older months:", e));
    };
    check();
    const timer = setInterval(check, 3_600_000);
    return () => clearInterval(timer);
  }, [status, phase]);
}

/** Mounted once in the app shell: follows sign-in, and asks the first-sync question when needed. */
export function AccountRuntime() {
  useEffect(() => startAccountWatch(), []);
  useSealing();
  const choice = useAccount((st) => st.choice);
  if (!choice) return <SyncProgress />;
  return (
    <Dialog
      open
      onClose={() => chooseFirstSync(true)}
      title="This browser has tasks too"
      actions={
        <>
          <Button variant="plain" onClick={() => chooseFirstSync(false)}>
            Use only my account&apos;s
          </Button>
          <Button variant="primary" onClick={() => chooseFirstSync(true)}>
            Add them to my account
          </Button>
        </>
      }
    >
      <p>
        Your account has {choice.remoteTasks} {choice.remoteTasks === 1 ? "task" : "tasks"}, and this browser has{" "}
        {choice.localTasks} from before you signed in. Add this browser&apos;s tasks and stats to your account, or replace
        them with your account&apos;s?
      </p>
    </Dialog>
  );
}

/** Wait this long before showing the syncing pill, so a quick sync doesn't flash it. */
const SHOW_AFTER_MS = 400;

/**
 * A small pill at the top while MiOS gets the account's data (opening the
 * app, signing in), so old or empty data on screen isn't mistaken for the
 * real thing.
 */
function SyncProgress() {
  const starting = useAccount((st) => st.phase === "starting");
  const firstSync = useAccount((st) => !!st.firstSync);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!starting) return;
    const t = setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => {
      clearTimeout(t);
      setShown(false);
    };
  }, [starting]);

  if (!starting || !shown) return null;
  return (
    <div className={s.syncPill} role="status">
      <span className={s.spinner} aria-hidden />
      {firstSync ? "Getting your tasks from your account…" : "Syncing your data…"}
    </div>
  );
}

const PHASE_TEXT = {
  off: "",
  starting: "Syncing…",
  choose: "Waiting for your choice",
  saving: "Saving…",
  synced: "Synced",
  partial: "Partly synced",
  error: "Sync stopped",
} as const;

/** The header control: "Sign in" for guests, the account menu when signed in. */
export function AccountButton() {
  const status = useAccount((st) => st.status);
  const account = useAccount((st) => st.account);
  const phase = useAccount((st) => st.phase);
  const [open, setOpen] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  if (!firebaseConfigured() || status === "loading") return null;

  if (!account) {
    return (
      <>
        <Button size="sm" variant="primary" onClick={() => setSigningIn(true)}>
          Sign in
        </Button>
        {signingIn && <SignInDialog onClose={() => setSigningIn(false)} />}
      </>
    );
  }

  const initial = (account.name || account.email || "?").trim()[0]?.toUpperCase();
  const warn = !account.verified || phase === "error" || phase === "partial";

  return (
    <div className={s.wrap} ref={ref}>
      <button
        type="button"
        className={`${s.avatar} ${warn ? s.warn : ""}`}
        aria-label={`Account: ${account.email ?? account.name ?? "signed in"}${warn ? " (needs attention)" : ""}`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {initial}
      </button>
      {open && <AccountMenu />}
    </div>
  );
}

function AccountMenu() {
  const account = useAccount((st) => st.account)!;
  const phase = useAccount((st) => st.phase);
  const message = useAccount((st) => st.message);
  const lastSyncedAt = useAccount((st) => st.lastSyncedAt);
  const notice = useAccount((st) => st.notice);
  const [verifying, setVerifying] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  return (
    <div className={s.menu} role="dialog" aria-label="Account">
      <div className={s.who}>
        {account.name && <strong>{account.name}</strong>}
        <span>{account.email}</span>
      </div>

      {account.verified ? (
        <p className={`${s.sync} ${phase === "error" || phase === "partial" ? s.syncError : ""}`}>
          {PHASE_TEXT[phase]}
          {phase === "synced" && lastSyncedAt ? ` · ${formatWhen(lastSyncedAt)}` : ""}
          {(phase === "error" || phase === "partial") && message ? `. ${message}` : ""}
          {phase === "error" && (
            <button type="button" className={s.link} onClick={retrySync}>
              Try again
            </button>
          )}
        </p>
      ) : (
        <p className={`${s.sync} ${s.syncError}`}>
          Verify your email to start syncing.
          <button type="button" className={s.link} onClick={() => setVerifying(true)}>
            Verify
          </button>
        </p>
      )}

      {notice && <p className={s.notice}>{notice}</p>}

      <p className={s.fine}>{aiAccessNotice(true)}</p>

      <FeedbackLink className={s.fine} />

      <Button size="sm" onClick={() => setSigningOut(true)}>
        Sign out
      </Button>
      {verifying && <VerifyDialog onClose={() => setVerifying(false)} />}
      {signingOut && <SignOutDialog onClose={() => setSigningOut(false)} />}
    </div>
  );
}
