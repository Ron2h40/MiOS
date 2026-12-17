"use client";

import { appStorage } from "@/state/demo";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ERROR_TEXT } from "@/features/ai/AiHelp";
import { usePhoneUi } from "@/features/phone/phoneUi";
import { callAi } from "@/state/ai";
import s from "./guide.module.css";

/**
 * The quick guide: MiOS's help assistant, one tap away on every page. It only
 * explains how MiOS works. It knows the open page, never the user's data, and
 * it's there at every stage. The first visit shows one note saying it exists.
 */

type Message = { from: "you" | "guide"; text: string; error?: boolean };

const SEEN_KEY = "mios:guide-seen";
const HELLO = "Hi! I'm MiOS's helper. Ask me how anything in MiOS works: tasks, stages, calendars, resources, settings.";
const STARTERS = ["What is MiOS for?", "How do the stages work?", "How do I add a repeating task?", "Where do I connect Google Calendar?"];

const PAGE_NAMES: Record<string, string> = {
  "/focus": "Focus",
  "/calendar": "Calendar",
  "/resources": "Resources",
  "/progress": "Progress",
  "/history": "History",
  "/activity": "Activity",
  "/settings": "Settings",
  "/privacy": "Privacy",
};
const PHONE_TABS = { home: "Home", schedule: "Schedule", me: "Me" } as const;

const pageName = (pathname: string, phone: boolean, tab: keyof typeof PHONE_TABS): string => {
  const mode = pathname.match(/^\/m\/([\w-]+)/)?.[1];
  if (phone && mode) return `Phone · ${PHONE_TABS[tab]} page`;
  const page = mode ? `${mode === "daily-life" ? "Daily life" : mode[0].toUpperCase() + mode.slice(1)} mode screen` : (PAGE_NAMES[pathname] ?? "MiOS");
  return phone ? `Phone · ${page}` : page;
};

const readSeen = () => {
  try {
    // The demo starts with the note seen: its own step points at help.
    return appStorage({ [SEEN_KEY]: () => "1" }).getItem(SEEN_KEY) === "1";
  } catch {
    return true;
  }
};
const markSeen = () => {
  try {
    appStorage().setItem(SEEN_KEY, "1");
  } catch {
    // Storage blocked: the note shows again next visit, which is harmless.
  }
};

export function GuideFloater({ phone = false }: { phone?: boolean }) {
  const pathname = usePathname();
  const tab = usePhoneUi((st) => st.tab);
  const [open, setOpen] = useState(false);
  // Mounted only after the app has loaded in the browser, so storage can be read right away.
  const [seen, setSeen] = useState(readSeen);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages, busy]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const dismissNote = () => {
    markSeen();
    setSeen(true);
  };

  const ask = async (question: string) => {
    const q = question.trim().slice(0, 500);
    if (!q || busy) return;
    const history = messages.filter((m) => !m.error).map(({ from, text }) => ({ from, text }));
    setMessages((m) => [...m, { from: "you", text: q }]);
    setDraft("");
    setBusy(true);
    const r = await callAi("guide", { question: q, page: pageName(pathname, phone, tab), history: history.slice(-6) });
    setBusy(false);
    setMessages((m) => [...m, r.ok ? { from: "guide", text: r.result.answer } : { from: "guide", text: ERROR_TEXT[r.error], error: true }]);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask(draft);
  };

  return (
    <div className={`${s.root} ${phone ? s.phone : ""}`}>
      {open && (
        <section className={s.panel} role="dialog" aria-label="MiOS help">
          <header className={s.head}>
            <div>
              <h2 className={s.title}>MiOS help</h2>
              <p className={s.hint}>Ask how anything in MiOS works.</p>
            </div>
            <button type="button" className={s.close} onClick={() => setOpen(false)} aria-label="Close help">
              ✕
            </button>
          </header>
          <div className={s.messages} ref={list} aria-live="polite">
            <p className={`${s.bubble} ${s.guide}`}>{HELLO}</p>
            {!messages.length && (
              <div className={s.starters}>
                {STARTERS.map((q) => (
                  <button key={q} type="button" onClick={() => void ask(q)}>
                    {q}
                  </button>
                ))}
              </div>
            )}
            {messages.map((m, i) => (
              <p key={i} className={`${s.bubble} ${m.from === "you" ? s.you : s.guide} ${m.error ? s.error : ""}`}>
                {m.text}
              </p>
            ))}
            {busy && <p className={`${s.bubble} ${s.guide} ${s.typing}`}>Thinking…</p>}
          </div>
          <form className={s.form} onSubmit={submit}>
            <label htmlFor="guide-input" className="visually-hidden">
              Ask about MiOS
            </label>
            <input
              id="guide-input"
              ref={input}
              className={s.input}
              value={draft}
              maxLength={500}
              placeholder="Ask about MiOS…"
              autoComplete="off"
              onChange={(e) => setDraft(e.target.value)}
            />
            <button type="submit" className={s.send} disabled={!draft.trim() || busy}>
              Ask
            </button>
          </form>
          <p className={s.footnote}>It only knows how MiOS works, not your tasks.</p>
        </section>
      )}

      {!open && !seen && (
        <div className={s.note} role="status">
          <span>New to MiOS? Ask me how anything works.</span>
          <button type="button" onClick={dismissNote} aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}

      <button
        type="button"
        className={s.fab}
        aria-label={open ? "Close MiOS help" : "Open MiOS help"}
        aria-expanded={open}
        onClick={() => {
          dismissNote();
          setOpen((o) => !o);
        }}
      >
        {open ? "✕" : "?"}
      </button>
    </div>
  );
}
