import { describe, expect, it } from "bun:test";
import {
  checkOutcomeConflict,
  computePositionExposure,
  getTradeDisplayLifecycleAndOutcome,
  getTradeFinancialDisplay,
  inferOutcomeFromPnlCents,
  normalizeOutcomeSelection,
  resolveTradeStatusAndOutcome,
} from "./trade-outcome";
import { calculateTradeMetrics } from "./financial-engine";
import { resolveInstrument } from "./instrument-catalog";
import {
  assessInstrumentEconomics,
  buildInitialRiskSnapshot,
  buildTradeProvenanceRecord,
  estimateCloseExitPreview,
  parseInitialRiskSnapshot,
  resolveQuoteToAccountConversion,
  shouldTrustEconomicsForFinalizedMetrics,
  toInstrumentEconomics,
} from "./instrument-bridge";

describe("Explicit Trade Outcome Selection & Lifecycle Separation", () => {
  it("normalizes outcome aliases cleanly (and maps legacy partial to pending)", () => {
    expect(normalizeOutcomeSelection("win")).toBe("win");
    expect(normalizeOutcomeSelection("WIN")).toBe("win");
    expect(normalizeOutcomeSelection("loss")).toBe("loss");
    expect(normalizeOutcomeSelection("be")).toBe("breakeven");
    expect(normalizeOutcomeSelection("breakeven")).toBe("breakeven");
    expect(normalizeOutcomeSelection("partial")).toBe("pending");
    expect(normalizeOutcomeSelection("pending")).toBe("pending");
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

  it("resolves closed Win / Loss / Breakeven, Qualitative Only, and Partially Closed (Pending Outcome)", () => {
    const winRes = resolveTradeStatusAndOutcome({
      requestedStatus: "closed",
      requestedOutcome: "win",
      isDraft: false,
      hasExitFill: true,
      engineStatus: "closed",
      engineOutcome: "win",
      netPnlCents: 20000,
      economicsTrusted: true,
      provenanceLevel: "calculated_verified",
      provenanceLabel: "Verified Execution Calculation",
    });
    expect(winRes.ok).toBe(true);
    expect(winRes.persistedStatus).toBe("win");
    expect(winRes.selectedOutcome).toBe("win");

    // Partial exit keeps Lifecycle = Partially Closed and Outcome = Pending
    const partialRes = resolveTradeStatusAndOutcome({
      requestedStatus: "partial",
      requestedOutcome: "pending",
      isDraft: false,
      hasExitFill: true,
      engineStatus: "partial",
      engineOutcome: "partial_win",
      netPnlCents: 6000,
      economicsTrusted: true,
      provenanceLevel: "calculated_verified",
      provenanceLabel: "Verified Execution Calculation",
    });
    expect(partialRes.ok).toBe(true);
    expect(partialRes.persistedStatus).toBe("partial_win");
    expect(partialRes.selectedOutcome).toBe("pending");
    const partialFromEngineDisplay = getTradeDisplayLifecycleAndOutcome({
      status: partialRes.persistedStatus,
      netPnlCents: 6000,
    });
    expect(partialFromEngineDisplay.lifecycleKey).toBe("partial");
    expect(partialFromEngineDisplay.lifecycleLabel).toBe("Partially Closed");
    expect(partialFromEngineDisplay.outcomeKey).toBe("pending");
    expect(partialFromEngineDisplay.outcomeLabel).toBe("Pending");

    // Finalizing Partial directly as Win while open quantity remains must be blocked
    const partialBlockedWin = resolveTradeStatusAndOutcome({
      requestedStatus: "partial",
      requestedOutcome: "win",
      isDraft: false,
      hasExitFill: true,
      engineStatus: "partial",
      engineOutcome: "partial_win",
      netPnlCents: 6000,
      economicsTrusted: true,
    });
    expect(partialBlockedWin.ok).toBe(false);

    // Unverified closed economics keeps persisted status as "closed" while preserving qualitative selection
    const unverifiedClosed = resolveTradeStatusAndOutcome({
      requestedStatus: "closed",
      requestedOutcome: "win",
      isDraft: false,
      hasExitFill: false,
      isQualitativeOnly: true,
      engineStatus: "closed",
      engineOutcome: "win",
      netPnlCents: 0,
      economicsTrusted: false,
      provenanceLevel: "qualitative_only",
      provenanceLabel: "Qualitative Outcome Only",
    });
    expect(unverifiedClosed.ok).toBe(true);
    expect(unverifiedClosed.persistedStatus).toBe("closed");
    expect(unverifiedClosed.selectedOutcome).toBe("win");
    expect(unverifiedClosed.isQualitativeOnly).toBe(true);

    // Historical trade stored with status="win" still maps to lifecycle="closed", outcome="win"
    const histDisplay = getTradeDisplayLifecycleAndOutcome({
      status: "win",
      netPnlCents: 12000,
      isDraft: false,
    });
    expect(histDisplay.lifecycleKey).toBe("closed");
    expect(histDisplay.outcomeKey).toBe("win");
    expect(histDisplay.outcomeLabel).toBe("Win");

    // Partial preserves Partially Closed lifecycle and Pending outcome
    const partialDisplay = getTradeDisplayLifecycleAndOutcome({
      status: "partial",
      netPnlCents: 0,
      setupJson: JSON.stringify({
        _outcomeSelection: { selectedOutcome: "pending", source: "user" },
      }),
    });
    expect(partialDisplay.lifecycleKey).toBe("partial");
    expect(partialDisplay.outcomeKey).toBe("pending");
    expect(partialDisplay.outcomeLabel).toBe("Pending");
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
    requestedOutcome: "pending" | "win" | "loss" | "breakeven";
    feesCents?: number;
    commissionCents?: number;
    swapCents?: number;
    slippageCents?: number;
    explicitRate?: number | null;
    explicitDirection?: "IDENTITY" | "MULTIPLY" | "DIVIDE" | null;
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
      currencyCode: params.accountCurrency,
      provenanceLevel: economicsTrusted
        ? (isEstimated ? "estimated" : "calculated_verified")
        : "estimated",
      provenanceLabel: economicsTrusted
        ? (isEstimated ? "Estimated Benchmark FX" : "Verified Execution Calculation")
        : "Unverified Custom Symbol",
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

  it("10. Genuine trusted realized P&L conflict returns structured discrepancy without bypass", () => {
    const blocked = runFullFlow({
      symbol: "EURUSD",
      accountCurrency: "USD",
      direction: "long",
      entry: "1.1000",
      stop: "1.0950",
      exit: "1.1100", // +$1,000.00 authoritative Win
      requestedStatus: "closed",
      requestedOutcome: "loss",
    });
    expect(blocked.netPnlCents).toBe(100000);
    expect(blocked.resolution.ok).toBe(false);
    expect(blocked.resolution.hasDiscrepancy).toBe(true);
    expect(blocked.resolution.calculatedOutcome).toBe("win");
    expect(blocked.resolution.error).toContain("+$1000.00");
    expect(blocked.resolution.discrepancy?.selectedOutcome).toBe("loss");
    expect(blocked.resolution.discrepancy?.calculatedOutcome).toBe("win");
    expect(blocked.resolution.discrepancy?.verifiedNetPnlCents).toBe(100000);
    expect(blocked.resolution.discrepancy?.provenanceLabel).toBe("Verified Execution Calculation");
  });

  it("11. Open trade remains Pending and blocks premature Win/Loss", () => {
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

  it("12. Partial exit trade preserves Partially Closed lifecycle and Pending outcome properly", () => {
    const partialRes = runFullFlow({
      symbol: "EURUSD",
      accountCurrency: "USD",
      direction: "long",
      entry: "1.1000",
      stop: "1.0950",
      exit: "1.0975", // 0.5 lot exit at a loss -> partial_loss
      qty: "1",
      requestedStatus: "partial",
      requestedOutcome: "pending",
    });
    expect(partialRes.netPnlCents).toBe(-12500);
    expect(partialRes.resolution.ok).toBe(true);
    expect(partialRes.resolution.persistedStatus).toBe("partial_loss");
    expect(partialRes.resolution.selectedOutcome).toBe("pending");
    const display = getTradeDisplayLifecycleAndOutcome({
      status: partialRes.resolution.persistedStatus,
      netPnlCents: partialRes.netPnlCents,
    });
    expect(display.lifecycleKey).toBe("partial");
    expect(display.lifecycleLabel).toBe("Partially Closed");
    expect(display.outcomeKey).toBe("pending");
    expect(display.outcomeLabel).toBe("Pending");
  });
});

describe("Scenarios A-J: Unified Domain Lifecycle, Qualitative Recording, Partial Exits & Financial Provenance", () => {
  it("Scenario A: Planned setup computes planned risk/RR without creating executions or Win/Loss outcome", () => {
    const def = resolveInstrument("EURUSD");
    const economics = toInstrumentEconomics(def, "USD");
    const metrics = calculateTradeMetrics({
      direction: "long",
      instrument: economics,
      accountCurrency: "USD",
      plannedEntryPrice: "1.1000",
      plannedStopPrice: "1.0950",
      plannedTargetPrice: "1.1150",
      plannedQuantity: "2",
      fills: [],
    });
    expect(metrics.status).toBe("draft");
    expect(Number(metrics.plannedRR)).toBeCloseTo(3, 4);
    expect(metrics.plannedRiskAmountCents).toBe(100000); // 50 pips * $10/pip * 2 lots = $1,000
    expect(metrics.netPnlNativeCents).toBe(0);
    expect(metrics.actualR).toBeNull();

    const resolution = resolveTradeStatusAndOutcome({
      requestedStatus: "planned",
      requestedOutcome: "pending",
      hasExitFill: false,
      engineStatus: "open",
      engineOutcome: "open",
      netPnlCents: 0,
      economicsTrusted: true,
    });
    expect(resolution.ok).toBe(true);
    expect(resolution.persistedStatus).toBe("planned");
    expect(resolution.selectedOutcome).toBe("pending");

    const finDisplay = getTradeFinancialDisplay({ status: "planned", netPnlCents: 0 });
    expect(finDisplay.pnlAvailable).toBe(false);
    expect(finDisplay.actualRAvailable).toBe(false);
  });

  it("Scenario B: Historical completed Loss with planned TP & no exit fills saves as Closed + Loss with P&L Unavailable", () => {
    const resolution = resolveTradeStatusAndOutcome({
      requestedStatus: "closed",
      requestedOutcome: "loss",
      hasExitFill: false,
      isQualitativeOnly: true,
      engineStatus: "open",
      engineOutcome: "open",
      netPnlCents: 0,
      economicsTrusted: false,
      provenanceLevel: "qualitative_only",
      provenanceLabel: "Qualitative Outcome Only",
    });
    expect(resolution.ok).toBe(true);
    expect(resolution.persistedStatus).toBe("closed");
    expect(resolution.selectedOutcome).toBe("loss");
    expect(resolution.isQualitativeOnly).toBe(true);

    const prov = buildTradeProvenanceRecord({
      economicsStatus: "catalog_verified",
      instrumentSource: "catalog",
      quoteCurrency: "USD",
      pointValueCents: 100000,
      fxResolution: resolveQuoteToAccountConversion("USD", "USD"),
      isQualitativeOnly: true,
    });
    expect(prov.financialProvenanceLevel).toBe("qualitative_only");

    const setupJson = JSON.stringify({
      _economicsProvenance: prov,
      _outcomeSelection: { selectedOutcome: "loss", source: "user", isQualitativeOnly: true },
    });
    const display = getTradeDisplayLifecycleAndOutcome({
      status: "closed",
      netPnlCents: 0,
      setupJson,
    });
    expect(display.lifecycleKey).toBe("closed");
    expect(display.outcomeKey).toBe("loss");
    expect(display.isQualitativeOnly).toBe(true);

    const finDisplay = getTradeFinancialDisplay({
      status: "closed",
      netPnlCents: 0,
      actualR: null,
      setupJson,
    });
    expect(finDisplay.pnlAvailable).toBe(false);
    expect(finDisplay.actualRAvailable).toBe(false);
    expect(finDisplay.isQualitativeOnly).toBe(true);
    expect(finDisplay.unavailableReason).toContain("Qualitative");
  });

  it("Scenario H & J: Partial exit (0.40 profit -> Pending) followed by remaining close (0.60 large loss -> Closed Loss)", () => {
    const def = resolveInstrument("EURUSD");
    const economics = toInstrumentEconomics(def, "USD");

    const partialFills = [
      { kind: "entry" as const, price: "1.1000", quantity: "1.00" },
      { kind: "exit" as const, price: "1.1050", quantity: "0.40" }, // +$200.00 partial gain
    ];
    const partialExp = computePositionExposure(partialFills);
    expect(partialExp.isPartiallyClosed).toBe(true);
    expect(parseFloat(partialExp.remainingQuantity)).toBeCloseTo(0.6, 8);

    const partialCalc = calculateTradeMetrics({
      direction: "long",
      instrument: economics,
      accountCurrency: "USD",
      plannedEntryPrice: "1.1000",
      plannedStopPrice: "1.0950",
      actualStopPrice: "1.0950",
      plannedQuantity: "1.00",
      fills: partialFills,
    });
    expect(partialCalc.status).toBe("partial");
    expect(partialCalc.convertedNetPnlCents).toBe(20000);

    const partialRes = resolveTradeStatusAndOutcome({
      requestedStatus: "partial",
      requestedOutcome: "pending",
      hasExitFill: true,
      engineStatus: partialCalc.status,
      engineOutcome: partialCalc.outcome,
      netPnlCents: partialCalc.convertedNetPnlCents ?? 0,
      economicsTrusted: true,
    });
    expect(partialRes.ok).toBe(true);
    expect(partialRes.selectedOutcome).toBe("pending");

    // Second exit closes remaining 0.60 at SL (1.0950 -> -$300.00): net aggregate = -$100.00 -> Loss!
    const fullFills = [
      ...partialFills,
      { kind: "exit" as const, price: "1.0950", quantity: "0.60" },
    ];
    const fullExp = computePositionExposure(fullFills);
    expect(fullExp.isFullyClosed).toBe(true);
    expect(parseFloat(fullExp.remainingQuantity)).toBe(0);

    const fullCalc = calculateTradeMetrics({
      direction: "long",
      instrument: economics,
      accountCurrency: "USD",
      plannedEntryPrice: "1.1000",
      plannedStopPrice: "1.0950",
      actualStopPrice: "1.0950",
      plannedQuantity: "1.00",
      fills: fullFills,
    });
    expect(fullCalc.status).toBe("closed");
    expect(fullCalc.convertedNetPnlCents).toBe(-10000); // +200 - 300 = -$100.00
    expect(Number(fullCalc.actualR)).toBeCloseTo(-0.2, 4); // -$100 / $500 initial risk = -0.2R

    const closeRes = resolveTradeStatusAndOutcome({
      requestedStatus: "closed",
      requestedOutcome: "loss",
      hasExitFill: true,
      engineStatus: fullCalc.status,
      engineOutcome: fullCalc.outcome,
      netPnlCents: fullCalc.convertedNetPnlCents ?? 0,
      economicsTrusted: true,
    });
    expect(closeRes.ok).toBe(true);
    expect(closeRes.persistedStatus).toBe("loss");

    // Over-closing protection
    const overExp = computePositionExposure([
      { kind: "entry", price: "1.1000", quantity: "1.00" },
      { kind: "exit", price: "1.1050", quantity: "0.60" },
      { kind: "exit", price: "1.1020", quantity: "0.50" },
    ]);
    expect(overExp.isOverClosed).toBe(true);
  });
});

describe("Initial Risk Provenance, Snapshot Immutability & Missing Initial Stop Safety", () => {
  it("keeps Planned Risk separate from Actual Initial Risk when entry, stop, and quantity differ", () => {
    const def = resolveInstrument("EURUSD");
    const economics = toInstrumentEconomics(def, "USD");
    const calc = calculateTradeMetrics({
      direction: "long",
      instrument: economics,
      accountCurrency: "USD",
      plannedEntryPrice: "1.1000",
      plannedStopPrice: "1.0950", // Planned distance 0.0050 * 1.0 lot = $500 (50000 cents)
      plannedTargetPrice: "1.1200",
      plannedQuantity: "1.00",
      actualStopPrice: "1.0940", // Actual entry 1.1020 - initial stop 1.0940 = 0.0080 * 2.0 lots = $1,600 (160000 cents)
      requireActualStopForR: true,
      fills: [
        { kind: "entry", price: "1.1020", quantity: "2.00" },
        { kind: "exit", price: "1.1040", quantity: "2.00" }, // +20 pips * 2 lots = +$400 (40000 cents)
      ],
    });
    expect(calc.plannedRiskAmountCents).toBe(50000);
    expect(calc.actualInitialRiskNativeCents).toBe(160000);
    expect(calc.convertedActualInitialRiskCents).toBe(160000);
    expect(calc.convertedNetPnlCents).toBe(40000);
    expect(calc.actualRBasis).toBe("actual_initial_risk");
    expect(Number(calc.actualR)).toBeCloseTo(0.25, 4); // +$400 / $1,600 = 0.25R (never +$400 / $500 = 0.8R)
  });

  it("never substitutes plannedStopPrice as Actual Initial Risk when actualStopPrice is missing", () => {
    const def = resolveInstrument("EURUSD");
    const economics = toInstrumentEconomics(def, "USD");

    const strictMissingStop = calculateTradeMetrics({
      direction: "long",
      instrument: economics,
      accountCurrency: "USD",
      plannedEntryPrice: "1.1000",
      plannedStopPrice: "1.0950",
      plannedTargetPrice: "1.1150",
      plannedQuantity: "1.00",
      actualStopPrice: null,
      requireActualStopForR: true,
      fills: [
        { kind: "entry", price: "1.1000", quantity: "1.00" },
        { kind: "exit", price: "1.1100", quantity: "1.00" },
      ],
    });
    expect(strictMissingStop.plannedRiskAmountCents).toBe(50000);
    expect(strictMissingStop.actualInitialRiskNativeCents).toBeNull();
    expect(strictMissingStop.convertedActualInitialRiskCents).toBeNull();
    expect(strictMissingStop.actualRBasis).toBe("unavailable");
    expect(strictMissingStop.actualR).toBeNull();

    // Canonical oracle fallback preserves actualInitialRisk = null AND explicitly qualifies actualRBasis
    const oracleQualified = calculateTradeMetrics({
      direction: "long",
      instrument: economics,
      accountCurrency: "USD",
      plannedEntryPrice: "1.1000",
      plannedStopPrice: "1.0950",
      plannedTargetPrice: "1.1150",
      plannedQuantity: "1.00",
      actualStopPrice: null,
      fills: [
        { kind: "entry", price: "1.1000", quantity: "1.00" },
        { kind: "exit", price: "1.1100", quantity: "1.00" },
      ],
    });
    expect(oracleQualified.actualInitialRiskNativeCents).toBeNull();
    expect(oracleQualified.convertedActualInitialRiskCents).toBeNull();
    expect(oracleQualified.actualRBasis).toBe("planned_risk_qualified");
    expect(oracleQualified.actualR).toBe("2");

    // Strict CloseTradeModal preview also marks Est. R unavailable when initial risk snapshot is missing
    const strictPreview = estimateCloseExitPreview({
      direction: "long",
      entryPrice: "1.1000",
      exitPrice: "1.1100",
      quantity: "1.00",
      instrumentSymbol: "EURUSD",
      accountCurrency: "USD",
      actualInitialRiskCents: null,
      plannedRiskAmountCents: 50000,
      requireStrictInitialRisk: true,
    });
    expect(strictPreview.estimatedPnlCents).toBe(100000);
    expect(strictPreview.estimatedRAvailable).toBe(false);
    expect(strictPreview.estimatedRBasis).toBe("unavailable");
  });

  it("handles multiple entry fills (VWAP), builds immutable snapshot, and preserves initial risk when stop moves later", () => {
    const def = resolveInstrument("EURUSD");
    const economics = toInstrumentEconomics(def, "USD");
    const fx = resolveQuoteToAccountConversion("USD", "USD");

    const openCalc = calculateTradeMetrics({
      direction: "long",
      instrument: economics,
      accountCurrency: "USD",
      plannedEntryPrice: "1.1000",
      plannedStopPrice: "1.0950",
      plannedTargetPrice: "1.1200",
      plannedQuantity: "1.00",
      actualStopPrice: "1.0960",
      requireActualStopForR: true,
      fills: [
        { kind: "entry", price: "1.1010", quantity: "0.60" },
        { kind: "entry", price: "1.1030", quantity: "0.40" }, // VWAP = 1.1018, total qty = 1.0
      ],
    });
    expect(openCalc.entryPriceAvg).toBe("1.1018");
    expect(openCalc.entryQuantity).toBe("1");
    expect(openCalc.plannedRiskAmountCents).toBe(50000);
    expect(openCalc.convertedActualInitialRiskCents).toBe(58000); // |1.1018 - 1.0960| * 1.0 = $580
    expect(openCalc.actualR).toBeNull(); // no exit yet

    const snap = buildInitialRiskSnapshot({
      initialStopPrice: "1.0960",
      actualEntryPrice: openCalc.entryPriceAvg,
      actualQuantity: openCalc.entryQuantity,
      initialRiskNativeCents: openCalc.actualInitialRiskNativeCents,
      initialRiskAccountCents: openCalc.convertedActualInitialRiskCents,
      accountCurrency: "USD",
      fxResolution: fx,
    });
    expect(snap).not.toBeNull();
    expect(snap!.initialRiskAccountCents).toBe(58000);

    // Simulate trade metadata persistence & later stop modification to breakeven (1.1018)
    const storedSetupJson = JSON.stringify({
      _initialRiskSnapshot: snap,
      activeStopPrice: "1.1018",
    });
    const parsedSnap = parseInitialRiskSnapshot(storedSetupJson);
    expect(parsedSnap?.initialStopPrice).toBe("1.0960");
    expect(parsedSnap?.initialRiskAccountCents).toBe(58000);

    // Partial exit then final exit compute realized R strictly against the locked snapshot (58000), ignoring moved SL 1.1018
    const closePreview = estimateCloseExitPreview({
      direction: "long",
      entryPrice: "1.1018",
      exitPrice: "1.1076", // +58 pips = +$580.00 = +1.0R
      quantity: "1.00",
      instrumentSymbol: "EURUSD",
      accountCurrency: "USD",
      actualInitialRiskCents: parsedSnap?.initialRiskAccountCents ?? null,
      plannedRiskAmountCents: 50000,
      requireStrictInitialRisk: true,
    });
    expect(closePreview.estimatedRAvailable).toBe(true);
    expect(closePreview.estimatedRBasis).toBe("actual_initial_risk");
    expect(closePreview.estimatedR).toBeCloseTo(1.0, 5);
  });

  it("keeps qualitative-only historical trades unaffected (Planned Risk preserved, Actual Initial Risk & Actual R unavailable)", () => {
    const finDisplay = getTradeFinancialDisplay({
      status: "closed",
      netPnlCents: 0,
      actualR: null,
      plannedRiskAmountCents: 50000,
      setupJson: JSON.stringify({
        _economicsProvenance: buildTradeProvenanceRecord({
          economicsStatus: "verified_catalog",
          instrumentSource: "catalog",
          quoteCurrency: "USD",
          pointValueCents: 100000,
          fxResolution: resolveQuoteToAccountConversion("USD", "USD"),
          isQualitativeOnly: true,
        }),
        _outcomeSelection: { selectedOutcome: "loss", source: "user", isQualitativeOnly: true },
      }),
    });
    expect(finDisplay.pnlAvailable).toBe(false);
    expect(finDisplay.actualRAvailable).toBe(false);
    expect(finDisplay.actualInitialRiskCents).toBeNull();
    expect(finDisplay.plannedRiskCents).toBe(50000);
    expect(finDisplay.actualRBasis).toBe("unavailable");
    expect(finDisplay.actualRUnavailableReason).toBeTruthy();
  });

  it("computes and exposes Actual R clearly alongside explicit unavailable reasons across all trade states", () => {
    const winWithSnapshot = getTradeFinancialDisplay({
      status: "closed",
      netPnlCents: 125000,
      actualR: "2.5",
      plannedRiskAmountCents: 50000,
      setupJson: JSON.stringify({
        _initialRiskSnapshot: {
          initialStopPrice: "1.0950",
          actualEntryPrice: "1.1000",
          actualQuantity: "1.00",
          initialRiskNativeCents: 50000,
          initialRiskAccountCents: 50000,
          accountCurrency: "USD",
          conversionRate: 1,
          conversionDirection: "IDENTITY",
          rateSource: "identity",
          capturedAt: "2026-10-02T14:00:00.000Z",
        },
        _economicsProvenance: buildTradeProvenanceRecord({
          economicsStatus: "verified_catalog",
          instrumentSource: "catalog",
          quoteCurrency: "USD",
          pointValueCents: 100000,
          fxResolution: resolveQuoteToAccountConversion("USD", "USD"),
        }),
      }),
    });
    expect(winWithSnapshot.actualRAvailable).toBe(true);
    expect(winWithSnapshot.actualInitialRiskCents).toBe(50000);
    expect(winWithSnapshot.actualRBasis).toBe("actual_initial_risk");
    expect(winWithSnapshot.actualRUnavailableReason).toBeNull();

    const lossWithSnapshot = getTradeFinancialDisplay({
      status: "closed",
      netPnlCents: -50000,
      actualR: "-1.0",
      plannedRiskAmountCents: 50000,
      setupJson: JSON.stringify({
        _initialRiskSnapshot: {
          initialStopPrice: "1.0950",
          actualEntryPrice: "1.1000",
          actualQuantity: "1.00",
          initialRiskNativeCents: 50000,
          initialRiskAccountCents: 50000,
          accountCurrency: "USD",
          conversionRate: 1,
          conversionDirection: "IDENTITY",
          rateSource: "identity",
          capturedAt: "2026-10-02T14:00:00.000Z",
        },
        _economicsProvenance: buildTradeProvenanceRecord({
          economicsStatus: "verified_catalog",
          instrumentSource: "catalog",
          quoteCurrency: "USD",
          pointValueCents: 100000,
          fxResolution: resolveQuoteToAccountConversion("USD", "USD"),
        }),
      }),
    });
    expect(lossWithSnapshot.actualRAvailable).toBe(true);
    expect(lossWithSnapshot.actualInitialRiskCents).toBe(50000);
    expect(lossWithSnapshot.actualRBasis).toBe("actual_initial_risk");
    expect(lossWithSnapshot.actualRUnavailableReason).toBeNull();

    const closedMissingInitialStop = getTradeFinancialDisplay({
      status: "closed",
      netPnlCents: 60000,
      actualR: null,
      plannedRiskAmountCents: 50000,
      setupJson: JSON.stringify({
        _economicsProvenance: buildTradeProvenanceRecord({
          economicsStatus: "verified_catalog",
          instrumentSource: "catalog",
          quoteCurrency: "USD",
          pointValueCents: 100000,
          fxResolution: resolveQuoteToAccountConversion("USD", "USD"),
        }),
      }),
    });
    expect(closedMissingInitialStop.actualRAvailable).toBe(false);
    expect(closedMissingInitialStop.actualInitialRiskCents).toBeNull();
    expect(closedMissingInitialStop.actualRUnavailableReason).toContain("Initial protective stop");

    const openTrade = getTradeFinancialDisplay({
      status: "open",
      netPnlCents: 0,
      actualR: null,
      plannedRiskAmountCents: 50000,
    });
    expect(openTrade.actualRAvailable).toBe(false);
    expect(openTrade.actualRUnavailableReason).toContain("still open");
  });
});
