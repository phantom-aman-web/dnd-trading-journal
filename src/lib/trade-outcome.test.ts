import { describe, expect, it } from "bun:test";
import {
  checkOutcomeConflict,
  getTradeDisplayLifecycleAndOutcome,
  inferOutcomeFromPnlCents,
  normalizeOutcomeSelection,
  resolveTradeStatusAndOutcome,
} from "./trade-outcome";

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
