"use client";

import { appStorage, isDemo } from "./demo";
import { mockResult } from "@/ai/mock";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { hasActiveBlockers, type Task } from "@/core";
import { B8_LOG_LIMIT, plainNames } from "@/ai/backgroundLog";
import { avoidList, emptyByFeature, isTapFormat, pickFormats, POPUP_STOCK_TARGET, rememberQuestion, TAP_FORMATS } from "@/ai/popup";
import type {
  AiFeature,
  AiKind,
  AiRequestMap,
  AiResponse,
  AiTask,
  AnalyzeResult,
  PopupQuestion,
} from "@/ai/types";
import { firebaseConfigured } from "@/integrations/firebase/client";
import { idToken } from "@/integrations/firebase/auth";
import type { DemoReason } from "@/ai/types";
import { followOtherTabs } from "./otherTabs";
import { useMios } from "./store";

/**
 * Browser side of the AI assistant: calls /api/ai, keeps the background
 * analysis log (B8), and the teen pop-up question stock and history.
 * Kept in its own store so the OS core state never depends on AI.
 */

export interface AnalysisEntry {
  id: string;
  at: string;
  triggers: string[];
  summary: string;
  notes: string[];
}

interface AiState {
  /** Background analysis log, newest first. */
  log: AnalysisEntry[];
  /** Prompts shown per feature; cleared at 30 (see POPUP_HISTORY_LIMIT). */
  popupHistory: Record<AiFeature, string[]>;
  /** Questions ready to show per feature. */
  popupStock: Record<AiFeature, PopupQuestion[]>;
  /** The last answer came from demo mode, and why. */
  demo: boolean;
  demoReason?: DemoReason;

  /** When "Clear what MiOS has learned" was last used (ms). Reviews sent before it are dropped. */
  learnedClearedAt: number;

  /** `sentAt`: when the review was asked for (ms); it's dropped if the notes were cleared since. */
  recordAnalysis(result: AnalyzeResult, triggers: string[], sentAt?: number): void;
  /** Forget the background review history and its notes, on every device. Pop-up questions stay. */
  clearLearned(): void;
  /** `tapOnly`: only questions answered by tapping (the phone). */
  takePopup(feature: AiFeature, tapOnly?: boolean): Promise<PopupQuestion | null>;
  refillPopups(feature: AiFeature, tapOnly?: boolean): Promise<void>;
  reset(): void;
}

const initial = () => ({
  log: [] as AnalysisEntry[],
  popupHistory: emptyByFeature<string[]>(() => []),
  popupStock: emptyByFeature<PopupQuestion[]>(() => []),
  demo: false,
  learnedClearedAt: 0,
});

/** Compact task shape sent to the model. */
export const toAiTask = (t: Task, byId: ReadonlyMap<string, Task>): AiTask => ({
  id: t.id,
  title: t.title,
  mode: t.mode,
  state: t.state,
  priority: t.priority,
  deadline: t.deadline,
  estimateMinutes: t.estimateMinutes,
  actualMinutes: Math.round(t.actualMinutes),
  scheduledStart: t.scheduledStart,
  blocked: hasActiveBlockers(t, byId),
});

const refilling = new Map<AiFeature, Promise<void>>();

/** Call the AI route with the shared context (stage, local time, learned notes). */
/** `notes: false`: leave out what MiOS has learned (a month's conclusion is written from its numbers only). */
export async function callAi<K extends AiKind>(kind: K, payload: AiRequestMap[K], opts: { notes?: boolean } = {}): Promise<AiResponse<K>> {
  const stage = useMios.getState().settings.stage;
  const notes = opts.notes === false ? [] : (useAi.getState().log[0]?.notes ?? []).map(plainNames);
  const now = new Date();
  if (isDemo()) {
    // The demo always gets MiOS's built-in demo answers: instant, the same every time, and no AI allowance used.
    const call = { kind, payload, context: { stage, now: now.toString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, notes } };
    useAi.setState({ demo: true, demoReason: "demo" });
    return { ok: true, result: mockResult(call), mock: true, demoReason: "demo" } as AiResponse<K>;
  }
  try {
    // Signed in: send the sign-in token, so the server counts this person's allowance.
    const token = firebaseConfigured() ? await idToken().catch(() => null) : null;
    const res = await fetch("/api/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({
        kind,
        payload,
        context: {
          stage,
          now: now.toString(),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          notes,
        },
      }),
    });
    const body = (await res.json()) as AiResponse<K>;
    if (body.ok) useAi.setState({ demo: body.mock, demoReason: body.demoReason });
    return body;
  } catch {
    return { ok: false, error: "unavailable", message: "Couldn't reach MiOS's AI service." };
  }
}

export const useAi = create<AiState>()(
  persist(
    (set, get) => ({
      ...initial(),

      recordAnalysis(result, triggers, sentAt = Date.now()) {
        // A review that was on its way when the notes were cleared would bring the old notes back.
        if (sentAt < get().learnedClearedAt) return;
        const entry: AnalysisEntry = { id: crypto.randomUUID(), at: new Date().toISOString(), triggers, ...result };
        set((s) => ({ log: [entry, ...s.log].slice(0, B8_LOG_LIMIT) }));
      },

      async takePopup(feature, tapOnly = false) {
        const fits = (q: PopupQuestion) => !tapOnly || isTapFormat(q.format);
        // A refill may already be on its way (or bring only typed questions): wait, then ask once more.
        for (let tries = 0; tries < 2 && !get().popupStock[feature].some(fits); tries++) await get().refillPopups(feature, tapOnly);
        const stock = get().popupStock[feature];
        const q = stock.find(fits);
        if (!q) return null;
        // Questions that need typing stay in stock for the computer.
        const rest = stock.filter((x) => x !== q);
        set((s) => ({
          popupStock: { ...s.popupStock, [feature]: rest },
          popupHistory: { ...s.popupHistory, [feature]: rememberQuestion(s.popupHistory[feature], q.prompt) },
        }));
        // Top the stock back up in the background so the next pop-up is instant.
        if (rest.filter(fits).length < 2) void get().refillPopups(feature, tapOnly);
        return q;
      },

      async refillPopups(feature, tapOnly = false) {
        const running = refilling.get(feature);
        if (running) return running;
        const job = (async () => {
          const { popupHistory, popupStock } = get();
          const have = popupStock[feature].filter((q) => !tapOnly || isTapFormat(q.format)).length;
          const need = Math.max(0, POPUP_STOCK_TARGET - have);
          if (!need) return;
          const r = await callAi("popup", {
            feature,
            formats: pickFormats(need, Math.random, tapOnly ? TAP_FORMATS : undefined),
            avoid: avoidList(popupHistory[feature], popupStock[feature]),
          });
          if (!r.ok) return;
          const fresh: PopupQuestion[] = r.result.questions.map((q) => ({ ...q, id: crypto.randomUUID(), feature }));
          set((s) => ({ popupStock: { ...s.popupStock, [feature]: [...s.popupStock[feature], ...fresh] } }));
        })();
        refilling.set(feature, job);
        try {
          await job;
        } finally {
          refilling.delete(feature);
        }
      },

      clearLearned() {
        set({ log: [], learnedClearedAt: Date.now() });
      },

      reset() {
        set(initial());
      },
    }),
    {
      name: "mios:ai:v1",
      version: 1,
      storage: createJSONStorage(() => appStorage()),
      partialize: ({ log, popupHistory, popupStock, learnedClearedAt }) => ({ log, popupHistory, popupStock, learnedClearedAt }),
    },
  ),
);

followOtherTabs("mios:ai:v1", () => useAi.persist.rehydrate());
