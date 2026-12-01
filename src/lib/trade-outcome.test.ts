import { describe, expect, it } from "bun:test";
import {
  checkOutcomeConflict,
  getTradeDisplayLifecycleAndOutcome,
  inferOutcomeFromPnlCents,
  normalizeOutcomeSelection,
  resolveTradeStatusAndOutcome,
} from "./trade-outcome";
import { calculateTradeMetrics } from "./financial-engine";
import { resolveInstrument } from "./instrument-catalog";
import {
  assessInstrumentEconomics,
  resolveQuoteToAccountConversion,
  shouldTrustEconomicsForFinalizedMetrics,
  toInstrumentEconomics,
} from "./instrument-bridge";

describe("Explicit Trade Outcome Selection & Lifecycle Separation", () => {
  it("normalizes outcome aliases cleanly", () => {
    expect(normalizeOutcomeSelection("win")).toBe("win");
    expect(normalizeOutcomeSelection("WIN")).toBe("win");
    expect(normalizeOutcomeSelection("loss")).toBe("loss");
    expect(normalizeOutcomeSelection("be")).toBe("breakeven");
    expect(normalizeOutcomeSelection("breakeven")).toBe("breakeven");
    expect(normalizeOutcomeSelection("partial")).toBe("partial");
    expect(normalizeOutcomeSelection("open")).toBe("pending");
    expect(normalizeOutcomeSelection(undefined)).toBeNull();
  });

  it("infers outcome strictly from signed realized cents", () => {
    expect(inferOutcomeFromPnlCents(12500)).toBe("win");
    expect(inferOutcomeFromPnlCents(-4500)).toBe("loss");
    expect(inferOutcomeFromPnlCents(0)).toBe("breakeven");
  });

  it("enforces conflict rules between closed P&L and contradictory outcome selection", () => {
    const winWithLossPnl = checkOutcomeConflict({
      lifecycle: "closed",
      selectedOutcome: "win",
      hasRealizedPnl: true,
      realizedNetPnlCents: -5000,
      economicsTrusted: true,
    });
    expect(winWithLossPnl.valid).toBe(false);
    expect(winWithLossPnl.error).toContain("Loss");

    const lossWithWinPnl = checkOutcomeConflict({
      lifecycle: "closed",
      selectedOutcome: "loss",
      hasRealizedPnl: true,
      realizedNetPnlCents: 15000,
      economicsTrusted: true,
    });
    expect(lossWithWinPnl.valid).toBe(false);
    expect(lossWithWinPnl.error).toContain("Win");

    // Unverified economics does not fabricate P&L or block qualitative outcome selection
    const unverifiedManual = checkOutcomeConflict({
      lifecycle: "closed",
      selectedOutcome: "win",
      hasRealizedPnl: false,
      realizedNetPnlCents: null,
      economicsTrusted: false,
    });
    expect(unverifiedManual.valid).toBe(true);
    expect(unverifiedManual.warning).toBeTruthy();
  });

  it("blocks closed/partial finalizing outcomes on active open/planned trades", () => {
    const res = resolveTradeStatusAndOutcome({
      requestedStatus: "open",
      requestedOutcome: "win",
      isDraft: false,
      hasExitFill: false,
      engineStatus: "open",
      engineOutcome: "open",
      netPnlCents: 0,
      economicsTrusted: true,
    });
    expect(res.ok).toBe(false);

    const validOpen = resolveTradeStatusAndOutcome({
      requestedStatus: "open",
      requestedOutcome: "pending",
      isDraft: false,
      hasExitFill: false,
      engineStatus: "open",
      engineOutcome: "open",
      netPnlCents: 0,
      economicsTrusted: true,
    });
    expect(validOpen.ok).toBe(true);
    expect(validOpen.persistedStatus).toBe("open");
    expect(validOpen.selectedOutcome).toBe("pending");
  });

  it("resolves closed Win / Loss / Breakeven and Partial Exit without inventing fake dollars", () => {
    const winRes = resolveTradeStatusAndOutcome({
      requestedStatus: "closed",
      requestedOutcome: "win",
      isDraft: false,
      hasExitFill: true,
      engineStatus: "closed",
      engineOutcome: "win",
      netPnlCents: 20000,
      economicsTrusted: true,
    });
    expect(winRes.ok).toBe(true);
    expect(winRes.persistedStatus).toBe("win");
    expect(winRes.selectedOutcome).toBe("win");

    const partialRes = resolveTradeStatusAndOutcome({
      requestedStatus: "partial",
      requestedOutcome: "partial",
      isDraft: false,
      hasExitFill: true,
      engineStatus: "partial",
      engineOutcome: "partial_win",
      netPnlCents: 6000,
      economicsTrusted: true,
    });
    expect(partialRes.ok).toBe(true);
    expect(partialRes.persistedStatus).toBe("partial_win");
    expect(partialRes.selectedOutcome).toBe("partial");
    const partialFromEngineDisplay = getTradeDisplayLifecycleAndOutcome({
      status: partialRes.persistedStatus,
      netPnlCents: 6000,
    });
    expect(partialFromEngineDisplay.lifecycleKey).toBe("partial");
    expect(partialFromEngineDisplay.outcomeKey).toBe("partial");

    // Unverified closed economics keeps persisted status as "closed" while preserving qualitative selection
    const unverifiedClosed = resolveTradeStatusAndOutcome({
      requestedStatus: "closed",
      requestedOutcome: "win",
      isDraft: false,
      hasExitFill: true,
      engineStatus: "closed",
      engineOutcome: "win",
      netPnlCents: 0,
      economicsTrusted: false,
    });
    expect(unverifiedClosed.ok).toBe(true);
    expect(unverifiedClosed.persistedStatus).toBe("closed");
    expect(unverifiedClosed.selectedOutcome).toBe("win");

    // Historical trade stored with status="win" still maps to lifecycle="closed", outcome="win"
    const histDisplay = getTradeDisplayLifecycleAndOutcome({
      status: "win",
      netPnlCents: 12000,
      isDraft: false,
    });
    expect(histDisplay.lifecycleKey).toBe("closed");
    expect(histDisplay.outcomeKey).toBe("win");
    expect(histDisplay.outcomeLabel).toBe("Win");

    // Partial preserves Partial badge without conflating closed status
    const partialDisplay = getTradeDisplayLifecycleAndOutcome({
      status: "partial",
      netPnlCents: 0,
      setupJson: JSON.stringify({
        _outcomeSelection: { selectedOutcome: "partial", source: "user" },
      }),
    });
    expect(partialDisplay.lifecycleKey).toBe("partial");
    expect(partialDisplay.outcomeKey).toBe("partial");
    expect(partialDisplay.outcomeLabel).toBe("Partial");
  });
});

describe("Comprehensive Outcome Classification & Provenance Regression Suite (Cases 1-12)", () => {
  function runFullFlow(params: {
    symbol: string;
    accountCurrency: string;
    direction: "long" | "short";
    entry: string;
    stop?: string | null;
    target?: string | null;
    exit?: string | null;
    qty?: string;
    requestedStatus: string;
    requestedOutcome: "pending" | "win" | "loss" | "breakeven" | "partial";
    feesCents?: number;
    commissionCents?: number;
    swapCents?: number;
    slippageCents?: number;
    explicitRate?: number | null;
    explicitDirection?: "IDENTITY" | "MULTIPLY" | "DIVIDE" | null;
    confirmDiscrepancy?: boolean;
  }) {
    const def = resolveInstrument(params.symbol);
    const assessment = assessInstrumentEconomics(def);
    const economics = toInstrumentEconomics(def, params.accountCurrency);
    const fx = resolveQuoteToAccountConversion(
      economics.quoteCurrency,
      params.accountCurrency,
      params.explicitRate ?? null,
      params.explicitDirection ?? null,
    );
    const qty = params.qty ?? "1";
    const fills = [{ kind: "entry" as const, price: params.entry, quantity: qty }];
    const hasExit = Boolean(params.exit);
    if (params.exit) {
      const exitQty = params.requestedStatus === "partial" ? String(parseFloat(qty) * 0.5) : qty;
      fills.push({ kind: "exit" as const, price: params.exit, quantity: exitQty });
    }
    const engine = calculateTradeMetrics({
      direction: params.direction,
      instrument: economics,
      accountCurrency: params.accountCurrency,
      plannedEntryPrice: params.entry,
      plannedStopPrice: params.stop ?? null,
      plannedTargetPrice: params.target ?? null,
      fills,
      feesCents: params.feesCents ?? 0,
      commissionCents: params.commissionCents ?? 0,
      swapCents: params.swapCents ?? 0,
      slippageCents: params.slippageCents ?? 0,
      conversionRate: fx.conversionRate,
      conversionDirection: fx.conversionDirection,
    });
    const economicsTrusted = shouldTrustEconomicsForFinalizedMetrics(assessment.status);
    const isEstimated =
      !economicsTrusted ||
      (fx.rateSource === "benchmark" && !fx.isLiveBrokerFeed) ||
      fx.rateSource === "unavailable";
    const netPnlCents = economicsTrusted ? (engine.convertedNetPnlCents ?? 0) : 0;
    const resolution = resolveTradeStatusAndOutcome({
      requestedStatus: params.requestedStatus,
      requestedOutcome: params.requestedOutcome,
      hasExitFill: hasExit,
      engineStatus: engine.status,
      engineOutcome: engine.outcome,
      netPnlCents,
      economicsTrusted,
      isEstimated,
      confirmDiscrepancy: params.confirmDiscrepancy,
      currencyCode: params.accountCurrency,
    });
    return { engine, fx, assessment, economicsTrusted, isEstimated, netPnlCents, resolution };
  }

  it("1. Long trade ending in loss (exit < entry, even with planned TP set above entry) allows Loss", () => {
    const res = runFullFlow({
      symbol: "EURUSD",
      accountCurrency: "USD",
      direction: "long",
      entry: "1.1000",
      stop: "1.0950",
      target: "1.1200",
      exit: "1.0950",
      requestedStatus: "closed",
      requestedOutcome: "loss",
    });
    expect(res.netPnlCents).toBe(-50000);
    expect(res.resolution.ok).toBe(true);
    expect(res.resolution.persistedStatus).toBe("loss");
    expect(res.resolution.selectedOutcome).toBe("loss");
  });

  it("2. Short trade ending in loss (exit > entry) allows Loss", () => {
    const res = runFullFlow({
      symbol: "XAUUSD",
      accountCurrency: "USD",
      direction: "short",
      entry: "2400.00",
      stop: "2410.00",
      target: "2370.00",
      exit: "2410.00",
      requestedStatus: "closed",
      requestedOutcome: "loss",
    });
    expect(res.netPnlCents).toBe(-100000);
    expect(res.resolution.ok).toBe(true);
    expect(res.resolution.persistedStatus).toBe("loss");
    expect(res.resolution.selectedOutcome).toBe("loss");
  });

  it("3. Long trade ending in profit (exit > entry) allows Win", () => {
    const res = runFullFlow({
      symbol: "XAUUSD",
      accountCurrency: "USD",
      direction: "long",
      entry: "2400.00",
      stop: "2390.00",
      target: "2420.00",
      exit: "2420.00",
      requestedStatus: "closed",
      requestedOutcome: "win",
    });
    expect(res.netPnlCents).toBe(200000);
    expect(res.resolution.ok).toBe(true);
    expect(res.resolution.persistedStatus).toBe("win");
    expect(res.resolution.selectedOutcome).toBe("win");
  });

  it("4. Short trade ending in profit (exit < entry) allows Win", () => {
    const res = runFullFlow({
      symbol: "EURUSD",
      accountCurrency: "USD",
      direction: "short",
      entry: "1.1000",
      stop: "1.1050",
      target: "1.0900",
      exit: "1.0900",
      requestedStatus: "closed",
      requestedOutcome: "win",
    });
    expect(res.netPnlCents).toBe(100000);
    expect(res.resolution.ok).toBe(true);
    expect(res.resolution.persistedStatus).toBe("win");
    expect(res.resolution.selectedOutcome).toBe("win");
  });

  it("5. Breakeven trade allows Breakeven", () => {
    const res = runFullFlow({
      symbol: "EURUSD",
      accountCurrency: "USD",
      direction: "long",
      entry: "1.1000",
      stop: "1.0950",
      target: "1.1100",
      exit: "1.1000",
      requestedStatus: "closed",
      requestedOutcome: "breakeven",
    });
    expect(res.netPnlCents).toBe(0);
    expect(res.resolution.ok).toBe(true);
    expect(res.resolution.persistedStatus).toBe("breakeven");
    expect(res.resolution.selectedOutcome).toBe("breakeven");
  });

  it("6. Trade with gross profit turned into net loss by commission/swap allows Loss and rejects unconfirmed Win", () => {
    const lossRes = runFullFlow({
      symbol: "EURUSD",
      accountCurrency: "USD",
      direction: "long",
      entry: "1.10000",
      stop: "1.09500",
      exit: "1.10005", // +$5.00 gross on 1 lot
      commissionCents: 1000, // -$10.00 commission
      swapCents: 200, // -$2.00 swap -> -$7.00 net
      requestedStatus: "closed",
      requestedOutcome: "loss",
    });
    expect(lossRes.engine.grossPnlNativeCents).toBe(500);
    expect(lossRes.netPnlCents).toBe(-700);
    expect(lossRes.resolution.ok).toBe(true);
    expect(lossRes.resolution.persistedStatus).toBe("loss");

    const winRes = runFullFlow({
      symbol: "EURUSD",
      accountCurrency: "USD",
      direction: "long",
      entry: "1.10000",
      stop: "1.09500",
      exit: "1.10005",
      commissionCents: 1000,
      swapCents: 200,
      requestedStatus: "closed",
      requestedOutcome: "win",
    });
    expect(winRes.resolution.ok).toBe(false);
    expect(winRes.resolution.hasDiscrepancy).toBe(true);
  });

  it("7. Trade with explicit FX conversion ending in loss allows Loss", () => {
    const res = runFullFlow({
      symbol: "USDJPY",
      accountCurrency: "USD",
      direction: "long",
      entry: "150.000",
      stop: "149.000",
      exit: "149.000",
      explicitRate: 149.0,
      explicitDirection: "DIVIDE",
      requestedStatus: "closed",
      requestedOutcome: "loss",
    });
    expect(res.fx.rateSource).toBe("explicit");
    expect(res.isEstimated).toBe(false);
    expect(res.netPnlCents).toBeLessThan(0);
    expect(res.resolution.ok).toBe(true);
    expect(res.resolution.persistedStatus).toBe("loss");
    expect(res.resolution.selectedOutcome).toBe("loss");
  });

  it("8. Estimated / benchmark FX P&L conflicting with selected Loss does NOT falsely block", () => {
    // Non-authoritative estimated preview/benchmark FX conflicting with user's Loss selection
    const conflict = checkOutcomeConflict({
      lifecycle: "closed",
      selectedOutcome: "loss",
      hasRealizedPnl: true,
      realizedNetPnlCents: 15000,
      economicsTrusted: true,
      isEstimated: true,
      currencyCode: "USD",
    });
    expect(conflict.valid).toBe(true);
    expect(conflict.error).toBeNull();
    expect(conflict.warning).toContain("Estimated P&L");

    const display = getTradeDisplayLifecycleAndOutcome({
      status: "win",
      netPnlCents: 15000,
      setupJson: JSON.stringify({
        _outcomeSelection: { selectedOutcome: "loss", source: "user", isEstimatedResult: true },
      }),
    });
    expect(display.outcomeKey).toBe("loss");
  });

  it("9. Unverified / unavailable economics with selected Loss preserves outcome without fabricating P&L", () => {
    const res = runFullFlow({
      symbol: "CUSTOM_UNVERIFIED",
      accountCurrency: "USD",
      direction: "long",
      entry: "100",
      stop: "90",
      exit: "90",
      requestedStatus: "closed",
      requestedOutcome: "loss",
    });
    expect(res.economicsTrusted).toBe(false);
    expect(res.netPnlCents).toBe(0);
    expect(res.resolution.ok).toBe(true);
    expect(res.resolution.persistedStatus).toBe("closed");
    expect(res.resolution.selectedOutcome).toBe("loss");
    const display = getTradeDisplayLifecycleAndOutcome({
      status: res.resolution.persistedStatus,
      netPnlCents: res.netPnlCents,
      setupJson: JSON.stringify({
        _outcomeSelection: { selectedOutcome: "loss", source: "user", isEstimatedResult: true },
      }),
    });
    expect(display.lifecycleKey).toBe("closed");
    expect(display.outcomeKey).toBe("loss");
    expect(display.outcomeLabel).toBe("Loss");
  });

  it("10. Genuine trusted realized P&L conflict shows transparent discrepancy and supports explicit confirmation without altering P&L", () => {
    const blocked = runFullFlow({
      symbol: "EURUSD",
      accountCurrency: "USD",
      direction: "long",
      entry: "1.1000",
      stop: "1.0950",
      exit: "1.1100", // +$1,000.00 authoritative Win
      requestedStatus: "closed",
      requestedOutcome: "loss",
      confirmDiscrepancy: false,
    });
    expect(blocked.netPnlCents).toBe(100000);
    expect(blocked.resolution.ok).toBe(false);
    expect(blocked.resolution.hasDiscrepancy).toBe(true);
    expect(blocked.resolution.calculatedOutcome).toBe("win");
    expect(blocked.resolution.error).toContain("+$1000.00");

    const confirmed = runFullFlow({
      symbol: "EURUSD",
      accountCurrency: "USD",
      direction: "long",
      entry: "1.1000",
      stop: "1.0950",
      exit: "1.1100",
      requestedStatus: "closed",
      requestedOutcome: "loss",
      confirmDiscrepancy: true,
    });
    expect(confirmed.netPnlCents).toBe(100000); // P&L never silently altered!
    expect(confirmed.resolution.ok).toBe(true);
    expect(confirmed.resolution.hasDiscrepancy).toBe(true);
    expect(confirmed.resolution.selectedOutcome).toBe("loss");

    const display = getTradeDisplayLifecycleAndOutcome({
      status: confirmed.resolution.persistedStatus,
      netPnlCents: confirmed.netPnlCents,
      setupJson: JSON.stringify({
        _outcomeSelection: {
          selectedOutcome: "loss",
          source: "user",
          discrepancyConfirmed: true,
          calculatedOutcome: "win",
          authoritativeNetPnlCents: 100000,
        },
      }),
    });
    expect(display.outcomeKey).toBe("loss");
    expect(display.outcomeLabel).toBe("Loss");
  });

  it("11. Open trade remains Pending and blocks premature Win/Loss/Partial", () => {
    const openPending = runFullFlow({
      symbol: "EURUSD",
      accountCurrency: "USD",
      direction: "long",
      entry: "1.1000",
      stop: "1.0950",
      target: "1.1100",
      exit: null,
      requestedStatus: "open",
      requestedOutcome: "pending",
    });
    expect(openPending.resolution.ok).toBe(true);
    expect(openPending.resolution.persistedStatus).toBe("open");
    expect(openPending.resolution.selectedOutcome).toBe("pending");

    const openLossBlocked = runFullFlow({
      symbol: "EURUSD",
      accountCurrency: "USD",
      direction: "long",
      entry: "1.1000",
      stop: "1.0950",
      exit: null,
      requestedStatus: "open",
      requestedOutcome: "loss",
    });
    expect(openLossBlocked.resolution.ok).toBe(false);
  });

  it("12. Partial exit trade preserves Partial lifecycle and Partial outcome properly", () => {
    const partialRes = runFullFlow({
      symbol: "EURUSD",
      accountCurrency: "USD",
      direction: "long",
      entry: "1.1000",
      stop: "1.0950",
      exit: "1.0975", // 0.5 lot exit at a loss -> partial_loss
      qty: "1",
      requestedStatus: "partial",
      requestedOutcome: "partial",
    });
    expect(partialRes.netPnlCents).toBe(-12500);
    expect(partialRes.resolution.ok).toBe(true);
    expect(partialRes.resolution.persistedStatus).toBe("partial_loss");
    expect(partialRes.resolution.selectedOutcome).toBe("partial");
    const display = getTradeDisplayLifecycleAndOutcome({
      status: partialRes.resolution.persistedStatus,
      netPnlCents: partialRes.netPnlCents,
    });
    expect(display.lifecycleKey).toBe("partial");
    expect(display.outcomeKey).toBe("partial");
    expect(display.outcomeLabel).toBe("Partial");
  });
});
