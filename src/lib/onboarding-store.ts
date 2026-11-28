"use client";

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

export const CURRENT_ONBOARDING_VERSION = 2;
export const CURRENT_WALKTHROUGH_VERSION = 2;
export const TOTAL_TOUR_STEPS = 12;
export const TOTAL_SETUP_STEPS = 5;

export type OnboardingState =
  | "not_started"
  | "welcome"
  | "setup"
  | "tour"
  | "completed"
  | "skipped";

export type SetupStep =
  | "welcome"
  | "instruments"
  | "account"
  | "preferences"
  | "alerts";

export interface SetupWizardDraft {
  theme: "nordic" | "terminal" | "institutional";
  density: "comfortable" | "compact";
  timezone: string;
  selectedSymbols: string[];
  createAccount: boolean;
  accountName: string;
  accountType: "live" | "demo" | "prop_eval" | "funded";
  accountBroker: string;
  accountCurrency: string;
  accountBalance: string;
  defaultSession: "asia" | "london" | "ny_am" | "ny_pm";
  defaultRiskPct: string;
  maxTradesPerDay: string;
  dailyLossLimitPct: string;
  enableDailySummary: boolean;
  telegramReminders: boolean;
}

const DEFAULT_DRAFT: SetupWizardDraft = {
  theme: "nordic",
  density: "comfortable",
  timezone:
    typeof Intl !== "undefined"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
      : "UTC",
  selectedSymbols: ["EURUSD", "XAUUSD"],
  createAccount: false,
  accountName: "",
  accountType: "demo",
  accountBroker: "",
  accountCurrency: "USD",
  accountBalance: "10000",
  defaultSession: "ny_am",
  defaultRiskPct: "1.0",
  maxTradesPerDay: "3",
  dailyLossLimitPct: "3.0",
  enableDailySummary: true,
  telegramReminders: false,
};

interface OnboardingStore {
  state: OnboardingState;
  setupStep: number; // 0-4
  tourStep: number; // 0-(TOTAL_TOUR_STEPS-1)
  completedSteps: SetupStep[];
  setupDraft: SetupWizardDraft;
  lastStrategyId: string | null;
  userId: string | null;
  tourJustFinished: boolean;
  setState: (s: OnboardingState) => void;
  setSetupStep: (n: number) => void;
  nextSetupStep: () => void;
  prevSetupStep: () => void;
  completeStep: (step: SetupStep) => void;
  updateDraft: (patch: Partial<SetupWizardDraft>) => void;
  resetDraft: () => void;
  setTourStep: (n: number) => void;
  nextTourStep: () => void;
  prevTourStep: () => void;
  skipTour: () => void;
  finishTour: () => void;
  dismissCompletion: () => void;
  setLastStrategyId: (id: string | null) => void;
  replaySetup: () => void;
  replayTour: () => void;
  reset: () => void;
  bindToUser: (userId: string) => void;
}

async function persistOnboardingProgress(payload: Record<string, unknown>) {
  if (typeof window === "undefined") return;
  try {
    await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    // Non-fatal background sync
  }
}

export const useOnboarding = create<OnboardingStore>()(
  persist(
    (set, get) => ({
      state: "not_started",
      setupStep: 0,
      tourStep: 0,
      completedSteps: [],
      setupDraft: DEFAULT_DRAFT,
      lastStrategyId: null,
      userId: null,
      tourJustFinished: false,
      setState: (s) => set({ state: s }),
      setSetupStep: (n) =>
        set({ setupStep: Math.max(0, Math.min(TOTAL_SETUP_STEPS - 1, n)) }),
      nextSetupStep: () =>
        set((s) => ({
          setupStep: Math.min(TOTAL_SETUP_STEPS - 1, s.setupStep + 1),
        })),
      prevSetupStep: () =>
        set((s) => ({ setupStep: Math.max(0, s.setupStep - 1) })),
      completeStep: (step) =>
        set((s) =>
          s.completedSteps.includes(step)
            ? s
            : { completedSteps: [...s.completedSteps, step] },
        ),
      updateDraft: (patch) =>
        set((s) => ({ setupDraft: { ...s.setupDraft, ...patch } })),
      resetDraft: () => set({ setupDraft: DEFAULT_DRAFT }),
      setTourStep: (n) =>
        set({ tourStep: Math.max(0, Math.min(TOTAL_TOUR_STEPS - 1, n)) }),
      nextTourStep: () =>
        set((s) => ({
          tourStep: Math.min(TOTAL_TOUR_STEPS - 1, s.tourStep + 1),
        })),
      prevTourStep: () =>
        set((s) => ({ tourStep: Math.max(0, s.tourStep - 1) })),
      skipTour: () => {
        set({ state: "skipped", tourStep: 0, tourJustFinished: false });
        void persistOnboardingProgress({
          walkthroughVersion: CURRENT_WALKTHROUGH_VERSION,
          walkthroughCompletedAt: true,
        });
      },
      finishTour: () => {
        set({ state: "completed", tourStep: 0, tourJustFinished: true });
        void persistOnboardingProgress({
          walkthroughVersion: CURRENT_WALKTHROUGH_VERSION,
          walkthroughCompletedAt: true,
        });
      },
      dismissCompletion: () => set({ tourJustFinished: false }),
      setLastStrategyId: (id) => set({ lastStrategyId: id }),
      replaySetup: () =>
        set({ state: "setup", setupStep: 0, tourJustFinished: false }),
      replayTour: () =>
        set({ state: "tour", tourStep: 0, tourJustFinished: false }),
      reset: () =>
        set({
          state: "welcome",
          setupStep: 0,
          tourStep: 0,
          completedSteps: [],
          setupDraft: DEFAULT_DRAFT,
          lastStrategyId: null,
          tourJustFinished: false,
        }),
      bindToUser: (userId) => {
        const current = get();
        if (current.userId === userId) return;
        set({
          userId,
          state: "not_started",
          setupStep: 0,
          tourStep: 0,
          completedSteps: [],
          setupDraft: DEFAULT_DRAFT,
          lastStrategyId: null,
          tourJustFinished: false,
        });
      },
    }),
    {
      name: "dnd-onboarding",
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({
        state: s.state,
        setupStep: s.setupStep,
        tourStep: s.tourStep,
        completedSteps: s.completedSteps,
        setupDraft: s.setupDraft,
        lastStrategyId: s.lastStrategyId,
        userId: s.userId,
      }),
    },
  ),
);
