import { describe, expect, it } from "bun:test";
import { resolveInstrument } from "./instrument-catalog";
import {
  buildInitialRiskSnapshot,
  buildManualInitialRiskSnapshot,
  parseInitialRiskSnapshot,
  resolveQuoteToAccountConversion,
} from "./instrument-bridge";
import {
  assessTradeHistoricalRisk,
  computeActualRFromCents,
  previewHistoricalStopRisk,
} from "./initial-risk-repair";
import { getTradeFinancialDisplay } from "./trade-outcome";

const EURUSD_RESOLVED = {
  def: resolveInstrument("EURUSD"),
  instrumentId: null,
  source: "catalog" as const,
  economicsStatus: "verified_catalog" as const,
};

const HK50_CUSTOM_RESOLVED = {
  def: resolveInstrument("HK50QA_CUSTOM"),
  instrumentId: null,
  source: "custom" as const,
  economicsStatus: "estimated_default" as const,
};

describe("Actual R-Multiple & Historical Initial Risk Correction Acceptance Suite", () => {
  it("1-3. Computes and displays Actual R cleanly for closed Win, Loss, and Breakeven trades with locked snapshots", () => {
    const baseSnap = buildInitialRiskSnapshot({
      initialStopPrice: "1.0950",
      actualEntryPrice: "1.1000",
      actualQuantity: "1.00",
      initialRiskNativeCents: 50000,
      initialRiskAccountCents: 50000,
      accountCurrency: "USD",
      fxResolution: resolveQuoteToAccountConversion("USD", "USD"),
    });
    const setupJson = JSON.stringify({
      _initialRiskSnapshot: baseSnap,
      _economicsProvenance: { economicsStatus: "verified_catalog", isEstimatedOrUnresolved: false },
    });

    expect(computeActualRFromCents(112500, 50000)).toBe("2.25");
    expect(computeActualRFromCents(-50000, 50000)).toBe("-1");
    expect(computeActualRFromCents(0, 50000)).toBe("0");

    const winDisplay = getTradeFinancialDisplay({ status: "win", netPnlCents: 112500, actualR: "2.25", setupJson });
    const lossDisplay = getTradeFinancialDisplay({ status: "loss", netPnlCents: -50000, actualR: "-1", setupJson });
    const beDisplay = getTradeFinancialDisplay({ status: "breakeven", netPnlCents: 0, actualR: "0", setupJson });

    expect(winDisplay.actualRAvailable).toBe(true);
    expect(winDisplay.actualRBasis).toBe("actual_initial_risk");
    expect(lossDisplay.actualRAvailable).toBe(true);
    expect(beDisplay.actualRAvailable).toBe(true);
  });

  it("4-5. Case A: Detects auto-repairable historical Win/Loss trades when explicit actual initial stop exists without snapshot", async () => {
    const winMissingSnap = {
      id: "t-case-a-win",
      instrumentSymbol: "EURUSD",
      direction: "long",
      status: "win",
      entryPriceAvg: "1.1000",
      positionSize: "1.00",
      netPnlCents: 125000,
      actualR: null,
      plannedEntryPrice: "1.1000",
      plannedStopPrice: "1.0950",
      setupJson: JSON.stringify({
        initialStopPrice: "1.0950",
        _economicsProvenance: { economicsStatus: "verified_catalog", isEstimatedOrUnresolved: false },
      }),
      executions: [
        { kind: "entry", price: "1.1000", quantity: "1.00" },
        { kind: "exit", price: "1.1125", quantity: "1.00" },
      ],
    };

    const diagWin = await assessTradeHistoricalRisk("user-1", winMissingSnap, EURUSD_RESOLVED);
    expect(diagWin.state).toBe("auto_repairable");
    expect(diagWin.explicitActualStopFound).toBe("1.0950");
    expect(diagWin.plannedStopPreview?.initialRiskAccountCents).toBe(50000);
    expect(diagWin.plannedStopPreview?.previewActualR).toBe("2.5");

    const lossMissingSnap = {
      ...winMissingSnap,
      id: "t-case-a-loss",
      status: "loss",
      netPnlCents: -55000,
      setupJson: JSON.stringify({
        actualStopPrice: "1.0950",
        _economicsProvenance: { economicsStatus: "verified_catalog", isEstimatedOrUnresolved: false },
      }),
    };
    const diagLoss = await assessTradeHistoricalRisk("user-1", lossMissingSnap, EURUSD_RESOLVED);
    expect(diagLoss.state).toBe("auto_repairable");
    expect(diagLoss.plannedStopPreview?.previewActualR).toBe("-1.1");
  });

  it("6 & 9. Case B: Never silently promotes planned SL into Actual Initial Risk, and uses actual qty rather than planned qty", async () => {
    const plannedOnlyDiffQty = {
      id: "t-case-b-diff-qty",
      instrumentSymbol: "EURUSD",
      direction: "long",
      status: "win",
      entryPriceAvg: "1.1020",
      positionSize: "2.00",
      netPnlCents: 100000, // +$1,000
      actualR: null,
      plannedEntryPrice: "1.1000",
      plannedStopPrice: "1.0970", // 50 pips from 1.1020 * 2 lots = $1,000 initial risk -> Actual R = +1.0R
      plannedRiskAmountCents: 30000, // planned 1 lot * 30 pips = $300
      setupJson: JSON.stringify({
        plannedQuantity: "1.00",
        _economicsProvenance: { economicsStatus: "verified_catalog", isEstimatedOrUnresolved: false },
      }),
      executions: [
        { kind: "entry", price: "1.1020", quantity: "2.00" },
        { kind: "exit", price: "1.1070", quantity: "2.00" },
      ],
    };

    const diag = await assessTradeHistoricalRisk("user-1", plannedOnlyDiffQty, EURUSD_RESOLVED);
    expect(diag.state).toBe("needs_user_confirmation");
    expect(diag.explicitActualStopFound).toBeNull();
    expect(diag.canConfirmPlannedStop).toBe(true);
    expect(diag.plannedStopPreview?.initialRiskAccountCents).toBe(100000); // $1,000 using actual entry & qty!
    expect(diag.plannedStopPreview?.previewActualR).toBe("1");
    expect(diag.plannedStopPreview?.differsFromPlannedEntryOrQty).toBe(true);
  });

  it("7. Case C: Supports User-Entered Manual Initial Risk with explicit provenance when stop/entry price unavailable", () => {
    const manualSnap = buildManualInitialRiskSnapshot({
      manualInitialRiskAccountCents: 40000,
      accountCurrency: "USD",
    });
    expect(manualSnap).not.toBeNull();
    expect(manualSnap?.source).toBe("user_entered");
    expect(manualSnap?.initialRiskAccountCents).toBe(40000);

    const setupJson = JSON.stringify({
      _initialRiskSnapshot: manualSnap,
      _economicsProvenance: { economicsStatus: "user_entered", isEstimatedOrUnresolved: false },
    });
    const parsed = parseInitialRiskSnapshot(setupJson);
    expect(parsed?.source).toBe("user_entered");
    expect(parsed?.initialRiskAccountCents).toBe(40000);

    const finDisplay = getTradeFinancialDisplay({
      status: "win",
      netPnlCents: 100000,
      actualR: computeActualRFromCents(100000, 40000),
      setupJson,
    });
    expect(finDisplay.actualRAvailable).toBe(true);
    expect(finDisplay.isUserEnteredInitialRisk).toBe(true);
    expect(finDisplay.initialRiskSource).toBe("user_entered");
    expect(finDisplay.actualRBasis).toBe("actual_initial_risk");
  });

  it("8. Rejects historical stop risk fabrication on unverified custom instruments", async () => {
    const unverifiedTrade = {
      id: "t-unverified-hk50",
      instrumentSymbol: "HK50QA_CUSTOM",
      direction: "long",
      status: "closed",
      entryPriceAvg: "20000",
      positionSize: "1",
      netPnlCents: 0,
      actualR: null,
      plannedStopPrice: "19950",
      setupJson: JSON.stringify({
        _economicsProvenance: { economicsStatus: "estimated_default", isEstimatedOrUnresolved: true },
      }),
      executions: [
        { kind: "entry", price: "20000", quantity: "1" },
        { kind: "exit", price: "20100", quantity: "1" },
      ],
    };

    const diag = await assessTradeHistoricalRisk("user-1", unverifiedTrade, HK50_CUSTOM_RESOLVED);
    expect(diag.state).toBe("unverified_locked");
    expect(diag.canConfirmPlannedStop).toBe(false);
    expect(diag.canEnterInitialStop).toBe(false);

    const stopPrev = await previewHistoricalStopRisk({
      userId: "user-1",
      direction: "long",
      instrumentSymbol: "HK50QA_CUSTOM",
      accountCurrency: "USD",
      actualEntryPrice: "20000",
      actualQuantity: "1",
      initialStopPrice: "19950",
      netPnlCents: 10000,
      resolvedInstrumentOverride: HK50_CUSTOM_RESOLVED,
    });
    expect(stopPrev.ok).toBe(false);
  });

  it("10-12. Keeps existing snapshot immutable when stop moves to breakeven and after partial exits", async () => {
    const lockedSnap = buildInitialRiskSnapshot({
      initialStopPrice: "1.0950",
      actualEntryPrice: "1.1000",
      actualQuantity: "2.00",
      initialRiskNativeCents: 100000,
      initialRiskAccountCents: 100000,
      accountCurrency: "USD",
      fxResolution: resolveQuoteToAccountConversion("USD", "USD"),
    });
    const closedAfterBeAndPartials = {
      id: "t-partial-and-be",
      instrumentSymbol: "EURUSD",
      direction: "long",
      status: "win",
      entryPriceAvg: "1.1000",
      positionSize: "2.00",
      netPnlCents: 175000,
      actualR: "1.75",
      setupJson: JSON.stringify({
        _initialRiskSnapshot: lockedSnap,
        activeStopPrice: "1.1000",
        _economicsProvenance: { economicsStatus: "verified_catalog", isEstimatedOrUnresolved: false },
      }),
      executions: [
        { kind: "entry", price: "1.1000", quantity: "2.00" },
        { kind: "exit", price: "1.1050", quantity: "1.00" },
        { kind: "exit", price: "1.1125", quantity: "1.00" },
      ],
    };

    const diag = await assessTradeHistoricalRisk("user-1", closedAfterBeAndPartials, EURUSD_RESOLVED);
    expect(diag.state).toBe("has_snapshot");
    expect(diag.hasSnapshot).toBe(true);
    expect(diag.snapshot?.initialStopPrice).toBe("1.0950");
    expect(diag.snapshot?.initialRiskAccountCents).toBe(100000);

    const invalidSameSideStop = await previewHistoricalStopRisk({
      userId: "user-1",
      direction: "long",
      instrumentSymbol: "EURUSD",
      accountCurrency: "USD",
      actualEntryPrice: "1.1000",
      actualQuantity: "1.00",
      initialStopPrice: "1.1020",
      netPnlCents: 50000,
      resolvedInstrumentOverride: EURUSD_RESOLVED,
    });
    expect(invalidSameSideStop.ok).toBe(false);
  });
});
