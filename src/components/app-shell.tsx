"use client";

import { useEffect, useState, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNav, type ViewKey } from "@/lib/nav-store";
import {
  buildScrollRouteKey,
  getViewUserScope,
  readScopedScrollPosition,
  writeScopedScrollPosition,
} from "@/lib/view-state";
import { useAuth } from "@/lib/auth-store";
import { scheduleTier2BackgroundPrefetch } from "@/lib/prefetch-manager";
import { Skeleton } from "@/components/ui/skeleton";
import { Sidebar } from "@/components/sidebar";
import { MobileNav } from "@/components/mobile-nav";
import { MobileDrawer } from "@/components/mobile-drawer";
import { TopBar } from "@/components/top-bar";
import { GlobalBreadcrumbs } from "@/components/navigation/global-breadcrumbs";
import { CommandPalette } from "@/components/command-palette";
import { DashboardView } from "@/components/views/dashboard-view";
import { NoTradeDialog } from "@/components/no-trades/no-trade-dialog";
import { Mt5LiveSyncWatcher } from "@/components/mt5/mt5-workspace-panel";
import { useWorkspaceStore } from "@/lib/workspace-store";
import dynamic from "next/dynamic";
import { KeyboardShortcutsDialog } from "@/components/keyboard-shortcuts-dialog";
import { useGlobalKeyboardShortcuts } from "@/lib/use-keyboard-shortcuts";
import { cn } from "@/lib/utils";

function ViewLoadingFallback() {
  return (
    <div className="p-4 md:p-6 max-w-6xl space-y-4">
      <div className="flex items-center justify-between gap-4">
        <Skeleton className="h-8 w-44 rounded-lg" />
        <Skeleton className="h-9 w-36 rounded-lg" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
      </div>
      <Skeleton className="h-72 w-full rounded-xl" />
    </div>
  );
}

const TradesLogView = dynamic(
  () => import("@/components/views/trades-log-view").then((m) => m.TradesLogView),
  { loading: ViewLoadingFallback },
);
const TradeDetailView = dynamic(
  () => import("@/components/views/trade-detail-view").then((m) => m.TradeDetailView),
  { loading: ViewLoadingFallback },
);
const TradeFormView = dynamic(
  () => import("@/components/views/trade-form-view").then((m) => m.TradeFormView),
  { loading: ViewLoadingFallback },
);
const CalendarView = dynamic(
  () => import("@/components/views/calendar-view").then((m) => m.CalendarView),
  { loading: ViewLoadingFallback },
);
const AnalyticsView = dynamic(
  () => import("@/components/views/analytics-view").then((m) => m.AnalyticsView),
  { loading: ViewLoadingFallback },
);
const PlaybooksView = dynamic(
  () => import("@/components/views/playbooks-view").then((m) => m.PlaybooksView),
  { loading: ViewLoadingFallback },
);
const AccountsView = dynamic(
  () => import("@/components/views/accounts-view").then((m) => m.AccountsView),
  { loading: ViewLoadingFallback },
);
const PropChallengesView = dynamic(
  () => import("@/components/views/prop-challenges-view").then((m) => m.PropChallengesView),
  { loading: ViewLoadingFallback },
);
const RiskCalculatorView = dynamic(
  () => import("@/components/views/risk-calculator-view").then((m) => m.RiskCalculatorView),
  { loading: ViewLoadingFallback },
);
const TradingTodoView = dynamic(
  () => import("@/components/views/trading-todo-view").then((m) => m.TradingTodoView),
  { loading: ViewLoadingFallback },
);
const SettingsView = dynamic(
  () => import("@/components/views/settings-view").then((m) => m.SettingsView),
  { loading: ViewLoadingFallback },
);
const BackupView = dynamic(
  () => import("@/components/views/backup-view").then((m) => m.BackupView),
  { loading: ViewLoadingFallback },
);
const NoTradesView = dynamic(
  () => import("@/components/views/no-trades-view").then((m) => m.NoTradesView),
  { loading: ViewLoadingFallback },
);
const ArchivedView = dynamic(
  () => import("@/components/views/archived-view").then((m) => m.ArchivedView),
  { loading: ViewLoadingFallback },
);
const MultiPanelWorkspace = dynamic(
  () => import("@/components/workspace/multi-panel-workspace").then((m) => m.MultiPanelWorkspace),
  { loading: ViewLoadingFallback },
);

const FloatingWidgetsLayer = dynamic(
  () => import("@/components/floating/floating-widgets-layer").then((m) => m.FloatingWidgetsLayer),
  { ssr: false }
);

export function AppShell() {
  const { view, params, selectedAccountId, noTradeFormOpen, setNoTradeFormOpen } = useNav();
  const { user } = useAuth();
  const qc = useQueryClient();
  const userScope = getViewUserScope(user?.id ?? null);
  const scrollKey = buildScrollRouteKey(view, params, selectedAccountId);
  const { shortcutsOpen, setShortcutsOpen } = useGlobalKeyboardShortcuts();
  const isWorkspaceActive = useWorkspaceStore((s) => s.isActive);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const restoreRef = useRef<string | null>(null);
  const restoredKeyRef = useRef<string | null>(null);
  const userScrolledRef = useRef(false);

  const { data: mt5ConnCount } = useQuery<number>({
    queryKey: ["mt5-connections-count", user?.id],
    queryFn: async () => 0,
    enabled: false,
  });

  // Keep-Alive view cache
  const [visitedViews, setVisitedViews] = useState<Set<ViewKey>>(() => new Set([view]));

  useEffect(() => {
    if (user?.id) {
      import("@/lib/offline-sync-engine").then(({ syncEngine }) => {
        syncEngine.init(user.id);
      });
    }
  }, [user?.id]);

  // Tier 2 high-value background preloading gently after initial Dashboard paint
  useEffect(() => {
    if (!user?.id || view !== "dashboard") return;
    return scheduleTier2BackgroundPrefetch(qc, {
      userId: user.id,
      accountId: selectedAccountId || undefined,
    });
  }, [user?.id, view, selectedAccountId, qc]);

  useEffect(() => {
    setVisitedViews((prev) => {
      if (prev.has(view)) return prev;
      const next = new Set(prev);
      next.add(view);
      return next;
    });
  }, [view]);

  useEffect(() => {
    setMobileNavOpen(false);
  }, [view]);

  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const savedScroll = readScopedScrollPosition(scrollKey, userScope) ?? 0;

    let restoreTimer: ReturnType<typeof setTimeout> | null = null;
    let raf1: number | null = null;
    let raf2: number | null = null;
    let observer: ResizeObserver | null = null;
    userScrolledRef.current = false;

    const cancelRestore = () => {
      restoreRef.current = null;
      restoredKeyRef.current = scrollKey;
      userScrolledRef.current = true;
      if (restoreTimer) clearTimeout(restoreTimer);
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      if (observer) {
        observer.disconnect();
        observer = null;
      }
    };

    main.addEventListener("wheel", cancelRestore, { passive: true, once: true });
    main.addEventListener("touchstart", cancelRestore, { passive: true, once: true });
    main.addEventListener("pointerdown", cancelRestore, { passive: true, once: true });

    if (savedScroll > 0) {
      restoreRef.current = scrollKey;
      restoredKeyRef.current = null;
      let attempts = 0;
      const tryRestore = () => {
        if (restoreRef.current !== scrollKey) return;
        attempts++;
        main.scrollTop = savedScroll;
        const canReach = main.scrollHeight >= savedScroll + Math.min(main.clientHeight * 0.4, 200);
        if ((canReach && Math.abs(main.scrollTop - savedScroll) <= 4) || attempts >= 25) {
          restoreRef.current = null;
          restoredKeyRef.current = scrollKey;
          if (observer) {
            observer.disconnect();
            observer = null;
          }
        } else {
          restoreTimer = setTimeout(tryRestore, 100);
        }
      };

      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => {
          if (restoreRef.current === scrollKey) {
            main.scrollTop = savedScroll;
          }
        });
        observer.observe(main);
        Array.from(main.children).forEach((ch) => observer?.observe(ch));
      }

      restoreTimer = setTimeout(() => {
        raf1 = requestAnimationFrame(() => {
          raf2 = requestAnimationFrame(tryRestore);
        });
      }, 20);
    } else {
      restoreRef.current = null;
      restoredKeyRef.current = scrollKey;
      main.scrollTop = 0;
    }

    return () => {
      if (restoreTimer) clearTimeout(restoreTimer);
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      restoreRef.current = null;
      main.removeEventListener("wheel", cancelRestore);
      main.removeEventListener("touchstart", cancelRestore);
      main.removeEventListener("pointerdown", cancelRestore);
    };
  }, [scrollKey, userScope]);

  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    let timeout: ReturnType<typeof setTimeout>;
    const persistNow = () => {
      if (restoreRef.current === scrollKey || restoredKeyRef.current !== scrollKey) return;
      if (main.scrollTop === 0 && !userScrolledRef.current) return;
      writeScopedScrollPosition(scrollKey, main.scrollTop, userScope);
    };
    const onScroll = () => {
      if (restoreRef.current === scrollKey || restoredKeyRef.current !== scrollKey) return;
      userScrolledRef.current = true;
      clearTimeout(timeout);
      timeout = setTimeout(persistNow, 100);
    };
    main.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", persistNow);
    window.addEventListener("beforeunload", persistNow);
    return () => {
      main.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", persistNow);
      window.removeEventListener("beforeunload", persistNow);
      clearTimeout(timeout);
      persistNow();
    };
  }, [scrollKey, userScope]);

  return (
    <div className="h-[100dvh] max-h-[100dvh] flex bg-background overflow-hidden">
      <div className="hidden md:flex">
        <Sidebar />
      </div>

      <MobileDrawer open={mobileNavOpen} onClose={() => setMobileNavOpen(false)} />

      <div className="flex-1 flex flex-col min-w-0 h-full max-h-[100dvh] overflow-hidden">
        <TopBar
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onOpenShortcuts={() => setShortcutsOpen(true)}
        />
        <GlobalBreadcrumbs />
        <main
          ref={mainRef}
          className="flex-1 overflow-y-auto overflow-x-hidden pb-20 md:pb-0 scroll-thin bg-background relative overscroll-y-contain"
        >
          {isWorkspaceActive ? (
            <MultiPanelWorkspace />
          ) : (
            <>
              {visitedViews.has("dashboard") && (
                <div className={cn(view !== "dashboard" ? "hidden" : "alphapips-view-enter")}>
                  <DashboardView />
                </div>
              )}
              {visitedViews.has("tradesLog") && (
                <div className={cn(view !== "tradesLog" ? "hidden" : "alphapips-view-enter")}>
                  <TradesLogView />
                </div>
              )}
              {view === "tradeDetail" && (
                <div className="alphapips-view-enter">
                  <TradeDetailView />
                </div>
              )}
              {view === "tradeNew" && (
                <div className="alphapips-view-enter">
                  <TradeFormView />
                </div>
              )}
              {visitedViews.has("calendar") && (
                <div className={cn(view !== "calendar" ? "hidden" : "alphapips-view-enter")}>
                  <CalendarView />
                </div>
              )}
              {visitedViews.has("analytics") && (
                <div className={cn(view !== "analytics" ? "hidden" : "alphapips-view-enter")}>
                  <AnalyticsView />
                </div>
              )}
              {visitedViews.has("setups") && (
                <div className={cn(view !== "setups" ? "hidden" : "alphapips-view-enter")}>
                  <PlaybooksView />
                </div>
              )}
              {visitedViews.has("accounts") && (
                <div className={cn(view !== "accounts" ? "hidden" : "alphapips-view-enter")}>
                  <AccountsView />
                </div>
              )}
              {visitedViews.has("noTrades" as ViewKey) && (
                <div className={cn(view !== ("noTrades" as ViewKey) ? "hidden" : "alphapips-view-enter")}>
                  <NoTradesView />
                </div>
              )}
              {visitedViews.has("archived" as ViewKey) && (
                <div className={cn(view !== ("archived" as ViewKey) ? "hidden" : "alphapips-view-enter")}>
                  <ArchivedView />
                </div>
              )}
              {visitedViews.has("propChallenges") && (
                <div className={cn(view !== "propChallenges" ? "hidden" : "alphapips-view-enter")}>
                  <PropChallengesView />
                </div>
              )}
              {visitedViews.has("riskCalculator") && (
                <div className={cn(view !== "riskCalculator" ? "hidden" : "alphapips-view-enter")}>
                  <RiskCalculatorView />
                </div>
              )}
              {visitedViews.has("tradingTodo") && (
                <div className={cn(view !== "tradingTodo" ? "hidden" : "alphapips-view-enter")}>
                  <TradingTodoView />
                </div>
              )}
              {visitedViews.has("settings") && (
                <div className={cn(view !== "settings" ? "hidden" : "alphapips-view-enter")}>
                  <SettingsView />
                </div>
              )}
              {visitedViews.has("backup") && (
                <div className={cn(view !== "backup" ? "hidden" : "alphapips-view-enter")}>
                  <BackupView />
                </div>
              )}
            </>
          )}
        </main>
        <MobileNav />
      </div>

      {user?.id && (
        <Mt5LiveSyncWatcher enabled={(mt5ConnCount ?? 0) > 0 || (view === "settings" && params?.tab === "mt5") || view === "accounts"} />
      )}
      <FloatingWidgetsLayer />
      <NoTradeDialog open={noTradeFormOpen} onOpenChange={setNoTradeFormOpen} />
      <CommandPalette onOpenShortcuts={() => setShortcutsOpen(true)} />
      <KeyboardShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </div>
  );
}
