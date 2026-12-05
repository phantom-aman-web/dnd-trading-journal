import { describe, it, expect, beforeEach } from "bun:test";
import { useBackgroundOpsStore } from "./background-ops-store";
import {
  evaluateSplashVisibility,
  SPLASH_DISPLAY_THRESHOLD_MS,
  SPLASH_MIN_DURATION_MS,
} from "./use-bootstrap";
import {
  getTradeDisplayLifecycleAndOutcome,
  getTradeFinancialDisplay,
} from "./trade-outcome";
import { resolveDashboardRange } from "./dashboard-service";
import { QUERY_POLICIES, QUERY_KEYS } from "./query-policies";

describe("AlphaPips Global UX, Splash & Background Ops Architecture", () => {
  beforeEach(() => {
    useBackgroundOpsStore.getState().resetAll();
  });

  describe("Global Background Operations Store", () => {
    it("deduplicates concurrent operations sharing a dedupeKey and allows re-run after completion", () => {
      const store = useBackgroundOpsStore.getState();

      const first = store.startOp({
        dedupeKey: "mt5-backfill:conn-1",
        kind: "mt5_backfill",
        label: "MT5 Backfill #7761803",
        progressPct: null,
        targetView: "settings",
      });
      expect(first.deduplicated).toBe(false);

      const second = store.startOp({
        dedupeKey: "mt5-backfill:conn-1",
        kind: "mt5_backfill",
        label: "MT5 Backfill #7761803",
        progressPct: null,
      });
      expect(second.deduplicated).toBe(true);
      expect(second.id).toBe(first.id);
      expect(useBackgroundOpsStore.getState().operations.length).toBe(1);

      // Unknown total preserves indeterminate null even on completion unless explicitly specified
      store.completeOp(first.id, "Synced 14 deals");
      const completed = useBackgroundOpsStore.getState().operations[0];
      expect(completed.status).toBe("completed");
      expect(completed.detail).toBe("Synced 14 deals");
      expect(completed.progressPct).toBeNull();

      // After completion, starting same dedupeKey creates a new distinct operation
      const third = store.startOp({
        dedupeKey: "mt5-backfill:conn-1",
        kind: "mt5_backfill",
        label: "MT5 Backfill #7761803",
        totalCount: 10,
        processedCount: 4,
        progressPct: 40,
      });
      expect(third.deduplicated).toBe(false);
      expect(third.id).not.toBe(first.id);

      store.completeOp(third.id, "All 10 windows synced");
      const completedKnownTotal = useBackgroundOpsStore.getState().operations[0];
      expect(completedKnownTotal.progressPct).toBe(100);
    });

    it("supports honest failure recovery, retry callbacks, and durable server op reconciliation", async () => {
      const store = useBackgroundOpsStore.getState();
      let retried = 0;

      const op = store.startOp({
        kind: "prop_reconcile",
        label: "Prop Ledger Reconciliation",
      });

      store.failOp(op.id, "Timeout from broker snapshot", async () => {
        retried += 1;
      });
      expect(useBackgroundOpsStore.getState().hasRetryHandler(op.id)).toBe(true);

      await store.triggerRetry(op.id);
      expect(retried).toBe(1);

      // Server reconciliation preserves local client ops while updating durable server jobs
      store.reconcileServerOps([
        {
          id: "server-cal-1",
          kind: "calendar_import",
          label: "ForexFactory Week 49",
          status: "running",
          progressPct: 50,
          processedCount: 25,
          totalCount: 50,
          targetView: "calendar",
          startedAt: "2026-12-05T10:00:00.000Z",
          updatedAt: "2026-12-05T10:05:00.000Z",
        },
      ]);

      const ops = useBackgroundOpsStore.getState().operations;
      expect(ops.some((o) => o.id === "server-cal-1" && o.source === "server")).toBe(true);
      expect(ops.some((o) => o.id === op.id && o.source === "client")).toBe(true);

      store.clearFinished();
      const activeOnly = useBackgroundOpsStore.getState().operations;
      expect(activeOnly.length).toBe(1);
      expect(activeOnly[0].id).toBe("server-cal-1");
    });
  });

  describe("Branded Startup Splash Visibility Policy", () => {
    it("strictly enforces auth gate and suppresses splash during sign-out", () => {
      expect(
        evaluateSplashVisibility({
          isAuthenticated: false,
          isSigningOut: false,
          hasCompletedInitialBoot: false,
          isLoadingBootstrap: true,
          elapsedSinceBootStartMs: 500,
          splashWasRevealed: false,
          elapsedSinceSplashShownMs: 0,
        }),
      ).toEqual({ shouldShow: false, shouldBeginExit: false });

      expect(
        evaluateSplashVisibility({
          isAuthenticated: true,
          isSigningOut: true,
          hasCompletedInitialBoot: false,
          isLoadingBootstrap: true,
          elapsedSinceBootStartMs: 500,
          splashWasRevealed: true,
          elapsedSinceSplashShownMs: 100,
        }),
      ).toEqual({ shouldShow: false, shouldBeginExit: false });
    });

    it("prevents splash flash on sub-80ms warm loads and sub-navigation", () => {
      // Under threshold while loading -> do not show yet
      expect(
        evaluateSplashVisibility({
          isAuthenticated: true,
          isSigningOut: false,
          hasCompletedInitialBoot: false,
          isLoadingBootstrap: true,
          elapsedSinceBootStartMs: SPLASH_DISPLAY_THRESHOLD_MS - 10,
          splashWasRevealed: false,
          elapsedSinceSplashShownMs: 0,
        }),
      ).toEqual({ shouldShow: false, shouldBeginExit: false });

      // Completed before threshold elapsed -> never revealed
      expect(
        evaluateSplashVisibility({
          isAuthenticated: true,
          isSigningOut: false,
          hasCompletedInitialBoot: false,
          isLoadingBootstrap: false,
          elapsedSinceBootStartMs: SPLASH_DISPLAY_THRESHOLD_MS - 20,
          splashWasRevealed: false,
          elapsedSinceSplashShownMs: 0,
        }),
      ).toEqual({ shouldShow: false, shouldBeginExit: false });

      // After initial boot finishes -> never shown again on sub-navigation
      expect(
        evaluateSplashVisibility({
          isAuthenticated: true,
          isSigningOut: false,
          hasCompletedInitialBoot: true,
          isLoadingBootstrap: true,
          elapsedSinceBootStartMs: 500,
          splashWasRevealed: false,
          elapsedSinceSplashShownMs: 0,
        }),
      ).toEqual({ shouldShow: false, shouldBeginExit: false });
    });

    it("reveals splash past threshold and respects minimum visible dwell before exit", () => {
      expect(
        evaluateSplashVisibility({
          isAuthenticated: true,
          isSigningOut: false,
          hasCompletedInitialBoot: false,
          isLoadingBootstrap: true,
          elapsedSinceBootStartMs: SPLASH_DISPLAY_THRESHOLD_MS,
          splashWasRevealed: false,
          elapsedSinceSplashShownMs: 0,
        }),
      ).toEqual({ shouldShow: true, shouldBeginExit: false });

      // Bootstrap completes just 50ms after splash appeared -> hold until min duration
      expect(
        evaluateSplashVisibility({
          isAuthenticated: true,
          isSigningOut: false,
          hasCompletedInitialBoot: false,
          isLoadingBootstrap: false,
          elapsedSinceBootStartMs: 150,
          splashWasRevealed: true,
          elapsedSinceSplashShownMs: 50,
        }),
      ).toEqual({ shouldShow: true, shouldBeginExit: false });

      // Minimum dwell satisfied -> start fade exit
      expect(
        evaluateSplashVisibility({
          isAuthenticated: true,
          isSigningOut: false,
          hasCompletedInitialBoot: false,
          isLoadingBootstrap: false,
          elapsedSinceBootStartMs: 400,
          splashWasRevealed: true,
          elapsedSinceSplashShownMs: SPLASH_MIN_DURATION_MS,
        }),
      ).toEqual({ shouldShow: true, shouldBeginExit: true });
    });
  });

  describe("Class C Provisional Financial Truth Guard", () => {
    it("never fabricates Win/Loss outcome, P&L, or Actual R while a trade row is provisional", () => {
      const display = getTradeDisplayLifecycleAndOutcome({
        status: "closed",
        netPnlCents: 35000,
        _isProvisional: true,
      });

      expect(display.outcomeLabel).toBe("Saving…");
      expect(display.outcomeKey).toBe("pending");

      const fin = getTradeFinancialDisplay({
        status: "closed",
        netPnlCents: 35000,
        actualR: "2.50",
        _isProvisional: true,
      });

      expect(fin.pnlAvailable).toBe(false);
      expect(fin.actualRAvailable).toBe(false);
      expect(fin.unavailableReason).toBe("Saving trade to server…");
    });
  });

  describe("Dashboard Range Resolution & Domain Query Policies", () => {
    it("resolves all date range presets deterministically", () => {
      expect(resolveDashboardRange("today").preset).toBe("today");
      expect(resolveDashboardRange("thisWeek").from).toBeInstanceOf(Date);
      expect(resolveDashboardRange("thisMonth").from?.getDate()).toBe(1);
      expect(resolveDashboardRange("thisQuarter").from).toBeInstanceOf(Date);
      expect(resolveDashboardRange("thisYear").from?.getMonth()).toBe(0);
      expect(resolveDashboardRange("all").from).toBeUndefined();
      const custom = resolveDashboardRange("custom", "2026-01-01", "2026-01-31");
      expect(custom.preset).toBe("custom");
      expect(custom.from?.toISOString().startsWith("2026-01-01")).toBe(true);
    });

    it("enforces tiered freshness policies and canonical user-scoped account query keys", () => {
      expect(QUERY_POLICIES.MT5_LIVE.staleTime).toBeLessThan(QUERY_POLICIES.PROP_CHALLENGES.staleTime);
      expect(QUERY_POLICIES.PROP_CHALLENGES.staleTime).toBeLessThan(QUERY_POLICIES.ANALYTICS.staleTime);
      expect(QUERY_POLICIES.ANALYTICS.staleTime).toBeLessThanOrEqual(QUERY_POLICIES.PREFERENCES.staleTime);
      expect(QUERY_POLICIES.DASHBOARD_METRICS.refetchOnWindowFocus).toBe(false);

      expect(QUERY_KEYS.accounts("user-123")).toEqual(["accounts", "user-123"]);
      expect(QUERY_KEYS.bootstrap("user-123")).toEqual(["app-bootstrap", "user-123"]);
    });
  });
});
