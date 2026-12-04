"use client";

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import {
  buildNavUrlSearch,
  parseNavUrlSearch,
  readScopedScrollPosition,
  setActiveViewUserScope,
  writeScopedScrollPosition,
} from "./view-state";

export type ViewKey =
  | "landing"
  | "signin"
  | "signup"
  | "dashboard"
  | "calendar"
  | "accounts"
  | "setups"
  | "tradeNew"
  | "tradesLog"
  | "tradeDetail"
  | "noTrades"
  | "analytics"
  | "propChallenges"
  | "riskCalculator"
  | "tradingTodo"
  | "archived"
  | "settings"
  | "backup"
  | "terms"
  | "privacy"
  | "cookies";

export const ALL_APP_VIEWS: ViewKey[] = [
  "dashboard",
  "tradesLog",
  "tradeDetail",
  "tradeNew",
  "calendar",
  "analytics",
  "setups",
  "accounts",
  "propChallenges",
  "riskCalculator",
  "tradingTodo",
  "archived",
  "settings",
  "backup",
  "noTrades",
];

function syncBrowserUrl(
  view: ViewKey,
  params: Record<string, string>,
  selectedAccountId: string,
  mode: "push" | "replace" = "replace",
) {
  if (typeof window === "undefined") return;
  try {
    const nextSearch = buildNavUrlSearch(view, params, selectedAccountId);
    const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash || ""}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash || ""}`;
    if (nextUrl === currentUrl) return;
    const stateObj = { alphapipsNav: { view, params, selectedAccountId } };
    if (mode === "push") {
      window.history.pushState(stateObj, "", nextUrl);
    } else {
      window.history.replaceState(stateObj, "", nextUrl);
    }
  } catch {
    /* ignore history errors in restricted frames */
  }
}

interface NavState {
  view: ViewKey;
  params: Record<string, string>;
  selectedAccountId: string; // Persistent account filter ("" = all accounts)
  userIdScope: string;
  _hasHydrated: boolean;
  scrollPositions: Record<string, number>;
  sidebarCollapsed: boolean;
  commandOpen: boolean;
  tradeFormOpen: boolean;
  noTradeFormOpen: boolean;
  navigate: (view: ViewKey, params?: Record<string, string>, options?: { replace?: boolean }) => void;
  applyPopState: (view: ViewKey, params: Record<string, string>, selectedAccountId: string) => void;
  hydrateFromUrl: () => void;
  bindUser: (userId?: string | null) => void;
  setParams: (params: Record<string, string>) => void;
  setSelectedAccountId: (accountId: string) => void;
  toggleSidebar: () => void;
  setCommandOpen: (open: boolean) => void;
  setTradeFormOpen: (open: boolean) => void;
  setNoTradeFormOpen: (open: boolean) => void;
  saveScroll: (key: string, scrollY: number) => void;
  getScroll: (key: string) => number;
  clearScroll: (key: string) => void;
}

export const useNav = create<NavState>()(
  persist(
    (set, get) => ({
      view: "dashboard",
      params: {},
      selectedAccountId: "",
      userIdScope: "",
      _hasHydrated: false,
      scrollPositions: {},
      sidebarCollapsed: false,
      commandOpen: false,
      tradeFormOpen: false,
      noTradeFormOpen: false,
      navigate: (view, newParams = {}, options) =>
        set((s) => {
          const mergedParams: Record<string, string> = {
            ...(s.selectedAccountId ? { accountId: s.selectedAccountId } : {}),
            ...newParams,
          };
          const sameEntity =
            s.view === view &&
            (s.params.id || "") === (mergedParams.id || "") &&
            (s.params.challengeId || "") === (mergedParams.challengeId || "") &&
            (s.params.strategyId || "") === (mergedParams.strategyId || "");
          syncBrowserUrl(
            view,
            mergedParams,
            s.selectedAccountId,
            options?.replace || sameEntity ? "replace" : "push",
          );
          return {
            view,
            params: mergedParams,
          };
        }),
      applyPopState: (view, params, selectedAccountId) =>
        set({
          view,
          params,
          selectedAccountId,
        }),
      hydrateFromUrl: () => {
        if (typeof window === "undefined") return;
        const parsed = parseNavUrlSearch(window.location.search);
        if (!parsed.view) {
          set({ _hasHydrated: true });
          return;
        }
        set((s) => ({
          _hasHydrated: true,
          view: parsed.view as ViewKey,
          params: parsed.params,
          selectedAccountId: parsed.selectedAccountId || s.selectedAccountId,
        }));
      },
      bindUser: (userId) => {
        const cleanId = userId?.trim() || "";
        const { changed } = setActiveViewUserScope(cleanId || null);
        set((s) => {
          if (cleanId && s.userIdScope && s.userIdScope !== cleanId) {
            const nextParams = { ...s.params };
            delete nextParams.accountId;
            delete nextParams.id;
            delete nextParams.challengeId;
            delete nextParams.strategyId;
            if (changed) syncBrowserUrl(s.view, nextParams, "", "replace");
            return {
              userIdScope: cleanId,
              selectedAccountId: "",
              params: nextParams,
            };
          }
          return cleanId ? { userIdScope: cleanId } : s;
        });
      },
      setSelectedAccountId: (accountId: string) =>
        set((s) => {
          const cleanId = !accountId || accountId === "all" ? "" : accountId;
          const nextParams: Record<string, string> = { ...s.params };
          if (cleanId) nextParams.accountId = cleanId;
          else delete nextParams.accountId;
          syncBrowserUrl(s.view, nextParams, cleanId, "replace");
          return {
            selectedAccountId: cleanId,
            params: nextParams,
          };
        }),
      setParams: (newParams) =>
        set((s) => {
          const merged: Record<string, string> = { ...s.params };
          for (const [k, v] of Object.entries(newParams)) {
            if (!v) delete merged[k];
            else merged[k] = v;
          }
          const nextAccount =
            newParams.accountId !== undefined
              ? newParams.accountId === "all"
                ? ""
                : newParams.accountId
              : s.selectedAccountId;
          syncBrowserUrl(s.view, merged, nextAccount, "replace");
          return {
            params: merged,
            ...(newParams.accountId !== undefined ? { selectedAccountId: nextAccount } : {}),
          };
        }),
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setCommandOpen: (open) => set({ commandOpen: open }),
      setTradeFormOpen: (open) => set({ tradeFormOpen: open }),
      setNoTradeFormOpen: (open) => set({ noTradeFormOpen: open }),
      saveScroll: (key, scrollY) => {
        writeScopedScrollPosition(key, scrollY);
        set((s) => ({ scrollPositions: { ...s.scrollPositions, [key]: Math.max(0, Math.round(scrollY)) } }));
      },
      getScroll: (key) => {
        const fromSession = readScopedScrollPosition(key);
        if (fromSession !== null) return fromSession;
        return get().scrollPositions[key] ?? 0;
      },
      clearScroll: (key) =>
        set((s) => {
          const next = { ...s.scrollPositions };
          delete next[key];
          return { scrollPositions: next };
        }),
    }),
    {
      name: "dnd-nav",
      storage: createJSONStorage(() => localStorage),
      onRehydrateStorage: () => () => {
        queueMicrotask(() => {
          try {
            useNav.setState({ _hasHydrated: true });
          } catch {}
        });
      },
      partialize: (s) => ({
        view: s.view,
        params: s.params,
        selectedAccountId: s.selectedAccountId,
        userIdScope: s.userIdScope,
        sidebarCollapsed: s.sidebarCollapsed,
      }),
    },
  ),
);

export const useNavStore = useNav;

// Test & development instrumentation — strictly gated to non-production environments
if (typeof window !== "undefined" && process.env.NODE_ENV !== "production") {
  (window as any).__navStore = useNav;
  (window as any).__NAV_STORE__ = useNav;
}

