import { describe, expect, it } from "bun:test";
import { computePropChallengeReconciliation } from "./prop-reconciliation";

function makeChallenge(overrides: Record<string, any> = {}) {
  return {
    id: "ch-1",
    userId: "user-1",
    accountId: "acc-1",
    name: "FTMO 100K Historical Test",
    propFirm: "FTMO",
    stage: "phase1",
    status: "active",
    startingBalanceCents: 10000000, // $100,000
    profitTargetCents: 1000000, // $10,000 (10%)
    dailyLossLimitCents: 500000, // $5,000 (5%)
    dailyLossLimitPct: 5,
    maxDrawdownCents: 1000000, // $10,000 (10%)
    maxDrawdownPct: 10,
    drawdownType: "static",
    trailingHighWaterMarkCents: null,
    minTradingDays: 4,
    maxTradingDays: null,
    resetTimezone: "America/New_York",
    resetHour: 17,
    startDate: new Date("2026-10-01T04:00:00.000Z"), // Oct 1 00:00 EDT
    endDate: null,
    notes: null,
    account: {
      id: "acc-1",
      name: "FTMO Account",
      currency: "USD",
      consistencyRate: null,
    },
    ...overrides,
  };
}

function makeTrade(overrides: Record<string, any> = {}) {
  return {
    id: overrides.id || "t-1",
    symbol: overrides.symbol || "EURUSD",
    instrumentSymbol: overrides.instrumentSymbol || "EURUSD",
    direction: overrides.direction || "long",
    entryPriceAvg: overrides.entryPriceAvg || "1.1000",
    grossPnlCents: overrides.grossPnlCents ?? overrides.netPnlCents ?? 100000,
    netPnlCents: overrides.netPnlCents ?? 100000,
    feesCents: 0,
    commissionCents: 0,
    entryTime: overrides.entryTime ?? new Date("2026-10-02T14:00:00.000Z"),
    exitTime: overrides.exitTime ?? new Date("2026-10-02T16:00:00.000Z"),
    // Intentionally defaults to createdAt earlier than challenge creation, simulating pre-existing trade
    createdAt: overrides.createdAt ?? new Date("2026-10-02T16:01:00.000Z"),
    status: overrides.status || "closed",
    isDraft: overrides.isDraft ?? false,
    positionSize: "1.00",
    plannedRiskAmountCents: 50000,
    plannedRiskPct: "0.5",
    newsEvent: null,
    tagsJson: overrides.tagsJson ?? null,
    notes: overrides.notes ?? null,
    setupGrade: "A",
    setupJson: overrides.setupJson ?? null,
    executions: overrides.executions ?? [],
  };
}

describe("Prop Challenge Historical Trade Reconciliation", () => {
  it("1-3. Reconciles eligible pre-existing trades while strictly excluding before-start, drafts, open, synthetic, and unverified trades without overwriting startDate", () => {
    const challenge = makeChallenge({
      startDate: new Date("2026-10-05T04:00:00.000Z"), // Oct 5 00:00 EDT
    });

    const trades = [
      // Before challenge start (Oct 2) -> MUST be excluded and NEVER drag startDate backward
      makeTrade({
        id: "t-before",
        netPnlCents: 400000,
        entryTime: new Date("2026-10-02T14:00:00.000Z"),
        exitTime: new Date("2026-10-02T15:00:00.000Z"),
      }),
      // Eligible trade logged BEFORE tracker created (Oct 6)
      makeTrade({
        id: "t-elig-1",
        netPnlCents: 250000,
        entryTime: new Date("2026-10-06T14:00:00.000Z"),
        exitTime: new Date("2026-10-06T16:00:00.000Z"),
      }),
      // Eligible trade #2 (Oct 7)
      makeTrade({
        id: "t-elig-2",
        netPnlCents: -50000,
        entryTime: new Date("2026-10-07T14:00:00.000Z"),
        exitTime: new Date("2026-10-07T15:00:00.000Z"),
      }),
      // Open position -> excluded from realized balance
      makeTrade({
        id: "t-open",
        status: "open",
        netPnlCents: 0,
        exitTime: null,
      }),
      // Draft / Planned -> excluded
      makeTrade({ id: "t-draft", isDraft: true, status: "draft", netPnlCents: 999999 }),
      makeTrade({ id: "t-planned", status: "planned", netPnlCents: 999999, exitTime: null }),
      // Synthetic sample -> excluded
      makeTrade({ id: "t-synth", tagsJson: JSON.stringify(["synthetic_sample"]), netPnlCents: 888888 }),
      // Unverified economics (inside Oct 5+ window, flagged via provenance) -> excluded
      makeTrade({
        id: "t-unverified",
        entryTime: new Date("2026-10-07T10:00:00.000Z"),
        exitTime: new Date("2026-10-07T12:00:00.000Z"),
        setupJson: JSON.stringify({
          _economicsProvenance: {
            economicsStatus: "unavailable",
            isEstimatedOrUnresolved: true,
          },
        }),
        netPnlCents: 777777,
      }),
    ];

    const recon = computePropChallengeReconciliation(challenge as any, trades as any, [], new Date("2026-10-10T12:00:00.000Z"));

    expect(recon.windowStart).toBe("2026-10-05T04:00:00.000Z"); // NEVER dragged back to Oct 2
    expect(recon.counts.eligibleCount).toBe(2);
    expect(recon.counts.excludedBeforeStartCount).toBe(1);
    expect(recon.counts.excludedOpenCount).toBe(1);
    expect(recon.counts.excludedDraftPlannedCancelledCount).toBe(2);
    expect(recon.counts.excludedSyntheticCount).toBe(1);
    expect(recon.counts.excludedUnverifiedCount).toBe(1);
    expect(recon.netPnlCents).toBe(200000); // +$2,500 - $500 = +$2,000
    expect(recon.reconciledBalanceCents).toBe(10200000);
    expect(recon.tradingDaysCount).toBe(2);
    expect(recon.nextStatus).toBe("active");
  });

  it("4. Attributes multi-leg partial exits chronologically across daily reset cycles without collapsing onto entry day", () => {
    const challenge = makeChallenge({
      startDate: new Date("2026-10-01T04:00:00.000Z"),
      minTradingDays: 2,
    });

    // Multi-leg trade: Entry Oct 1 15:00 EDT; Exit 1 (+50 pips, 50% size) Oct 1 16:00 EDT (before 17:00 reset);
    // Exit 2 (+50 pips, 50% size) Oct 2 10:00 EDT (second trading cycle)
    const multiLeg = makeTrade({
      id: "t-multileg",
      direction: "long",
      entryPriceAvg: "1.1000",
      grossPnlCents: 100000,
      netPnlCents: 100000,
      entryTime: new Date("2026-10-01T19:00:00.000Z"),
      exitTime: new Date("2026-10-02T14:00:00.000Z"),
      executions: [
        { id: "e1", kind: "entry", price: "1.1000", quantity: "1.00", timestamp: new Date("2026-10-01T19:00:00.000Z") },
        { id: "x1", kind: "exit", price: "1.1050", quantity: "0.50", timestamp: new Date("2026-10-01T20:00:00.000Z") },
        { id: "x2", kind: "exit", price: "1.1050", quantity: "0.50", timestamp: new Date("2026-10-02T14:00:00.000Z") },
      ],
    });

    const recon = computePropChallengeReconciliation(challenge as any, [multiLeg] as any, [], new Date("2026-10-05T12:00:00.000Z"));
    expect(recon.counts.eligibleCount).toBe(1);
    expect(recon.eligibleTrades[0].exitEventCount).toBe(2);
    expect(recon.eligibleTrades[0].attributedPnlCents).toBe(100000);
    expect(recon.tradingDaysCount).toBe(2); // Counted across TWO separate NY 17:00 cycles!
  });

  it("5-6. Reconstructs trailing high-water-mark and detects historical trailing drawdown breach even after recovery", () => {
    const trailingChallenge = makeChallenge({
      drawdownType: "trailing",
      maxDrawdownCents: 300000, // $3,000 trailing DD
    });

    const trades = [
      // +$5,000 -> HWM rises to $105,000
      makeTrade({
        id: "t-win-peak",
        netPnlCents: 500000,
        exitTime: new Date("2026-10-02T15:00:00.000Z"),
      }),
      // -$3,500 -> balance drops to $101,500 -> DD from $105k HWM = $3,500 >= $3,000 LIMIT!
      makeTrade({
        id: "t-pullback-breach",
        netPnlCents: -350000,
        exitTime: new Date("2026-10-03T15:00:00.000Z"),
      }),
      // Recovery +$2,000 -> current balance $103,500, but breach already happened chronologically!
      makeTrade({
        id: "t-recovery",
        netPnlCents: 200000,
        exitTime: new Date("2026-10-04T15:00:00.000Z"),
      }),
    ];

    const recon = computePropChallengeReconciliation(trailingChallenge as any, trades as any, [], new Date("2026-10-10T12:00:00.000Z"));
    expect(recon.highWaterMarkCents).toBe(10500000);
    expect(recon.metrics.drawdownBreached).toBe(true);
    expect(recon.nextStatus).toBe("breached");
  });

  it("7. Detects historical daily loss limit breach on a prior calendar cycle", () => {
    const challenge = makeChallenge({
      dailyLossLimitCents: 500000, // $5,000 limit
    });

    const trades = [
      // Day 1 (Oct 2): two losses totaling -$5,200 -> breached $5,000 daily loss!
      makeTrade({ id: "t-d1-a", netPnlCents: -300000, exitTime: new Date("2026-10-02T14:00:00.000Z") }),
      makeTrade({ id: "t-d1-b", netPnlCents: -220000, exitTime: new Date("2026-10-02T16:00:00.000Z") }),
      // Day 2 (Oct 3): +$2,000
      makeTrade({ id: "t-d2", netPnlCents: 200000, exitTime: new Date("2026-10-03T16:00:00.000Z") }),
    ];

    const recon = computePropChallengeReconciliation(challenge as any, trades as any, [], new Date("2026-10-10T12:00:00.000Z"));
    expect(recon.metrics.dailyLossBreached).toBe(true);
    expect(recon.lifecycle.dailyLossBreached).toBe(true);
    expect(recon.nextStatus).toBe("breached");
  });

  it("8-9. Respects minimum trading days and consistency rule blocking premature pass until diluted", () => {
    const challenge = makeChallenge({
      profitTargetCents: 1000000, // $10,000 target
      minTradingDays: 4,
    });

    // $10,500 made in just 2 days (with 1 day making $9,000 -> 85.7% vs 50% consistency limit)
    const twoDayTrades = [
      makeTrade({ id: "t1", netPnlCents: 900000, exitTime: new Date("2026-10-02T15:00:00.000Z") }),
      makeTrade({ id: "t2", netPnlCents: 150000, exitTime: new Date("2026-10-03T15:00:00.000Z") }),
    ];
    const notEnoughDays = computePropChallengeReconciliation(challenge as any, twoDayTrades as any, [], new Date("2026-10-10T12:00:00.000Z"));
    expect(notEnoughDays.metrics.profitTargetReached).toBe(true);
    expect(notEnoughDays.metrics.minDaysMet).toBe(false);
    expect(notEnoughDays.nextStatus).toBe("active");

    // Disable consistency rule check here or dilute across 4 days so best day <= 50% -> passes cleanly
    const dilutedTrades = [
      makeTrade({ id: "t1", netPnlCents: 400000, exitTime: new Date("2026-10-02T15:00:00.000Z") }),
      makeTrade({ id: "t2", netPnlCents: 250000, exitTime: new Date("2026-10-03T15:00:00.000Z") }),
      makeTrade({ id: "t3", netPnlCents: 250000, exitTime: new Date("2026-10-04T15:00:00.000Z") }),
      makeTrade({ id: "t4", netPnlCents: 200000, exitTime: new Date("2026-10-05T15:00:00.000Z") }), // $11,000 total, best day = 36% <= 50%
    ];
    const passed = computePropChallengeReconciliation(challenge as any, dilutedTrades as any, [], new Date("2026-10-10T12:00:00.000Z"));
    expect(passed.metrics.profitTargetReached).toBe(true);
    expect(passed.metrics.minDaysMet).toBe(true);
    expect(passed.metrics.consistencyBreached).toBe(false);
    expect(passed.nextStatus).toBe("passed");
  });

  it("10-12. Is completely idempotent across repeated reconciliations and updates cleanly when a trade changes or is deleted", () => {
    const challenge = makeChallenge({ minTradingDays: 1, profitTargetCents: 500000 });
    const trades = [
      makeTrade({ id: "t1", netPnlCents: 300000, exitTime: new Date("2026-10-02T15:00:00.000Z") }),
      makeTrade({ id: "t2", netPnlCents: 250000, exitTime: new Date("2026-10-03T15:00:00.000Z") }),
    ];

    const first = computePropChallengeReconciliation(challenge as any, trades as any, [], new Date("2026-10-10T12:00:00.000Z"));
    const secondChallengeState = {
      ...challenge,
      status: first.nextStatus,
      trailingHighWaterMarkCents: first.highWaterMarkCents,
      notes: JSON.stringify(first.meta),
    };
    const second = computePropChallengeReconciliation(secondChallengeState as any, trades as any, [], new Date("2026-10-10T12:05:00.000Z"));

    // Zero duplicate counting or duplicate timeline events
    expect(second.reconciledBalanceCents).toBe(first.reconciledBalanceCents);
    expect(second.highWaterMarkCents).toBe(first.highWaterMarkCents);
    expect(second.meta.events.length).toBe(first.meta.events.length);
    expect(second.nextStatus).toBe("passed");

    // Simulate trade edit/removal reducing profit below target -> cleanly transitions passed -> active!
    const editedTrades = [
      makeTrade({ id: "t1", netPnlCents: 300000, exitTime: new Date("2026-10-02T15:00:00.000Z") }),
    ];
    const afterEdit = computePropChallengeReconciliation(secondChallengeState as any, editedTrades as any, [], new Date("2026-10-10T12:10:00.000Z"));
    expect(afterEdit.reconciledBalanceCents).toBe(10300000);
    expect(afterEdit.nextStatus).toBe("active");
  });

  it("13-14. Flags overlapping concurrent challenges on the same account without double-counting, while keeping sequential non-overlapping challenges cleanly isolated", () => {
    const currentChallenge = makeChallenge({
      id: "ch-current",
      startDate: new Date("2026-10-05T04:00:00.000Z"),
      endDate: null,
    });

    const overlappingSibling = {
      id: "ch-overlap",
      name: "Duplicate Active Tracker",
      propFirm: "Apex",
      status: "active",
      startDate: new Date("2026-10-01T04:00:00.000Z"),
      endDate: null, // overlaps Oct 5 onward!
    };

    const completedPriorSibling = {
      id: "ch-prior-ended",
      name: "Prior September Attempt",
      propFirm: "FTMO",
      status: "failed",
      startDate: new Date("2026-09-01T04:00:00.000Z"),
      endDate: new Date("2026-09-30T23:59:59.000Z"), // Does NOT overlap Oct 5+
    };

    const octTrade = makeTrade({
      id: "t-oct",
      netPnlCents: 200000,
      exitTime: new Date("2026-10-07T15:00:00.000Z"),
    });

    // With overlapping concurrent sibling -> flagged as ambiguous and excluded
    const ambiguous = computePropChallengeReconciliation(
      currentChallenge as any,
      [octTrade] as any,
      [overlappingSibling] as any,
    );
    expect(ambiguous.overlappingChallenges.length).toBe(1);
    expect(ambiguous.counts.excludedAmbiguousOverlapCount).toBe(1);
    expect(ambiguous.counts.eligibleCount).toBe(0);
    expect(ambiguous.excludedTrades[0].reasonCode).toBe("overlapping_challenge");

    // With prior non-overlapping ended challenge -> zero ambiguity, reconciles cleanly
    const clean = computePropChallengeReconciliation(
      currentChallenge as any,
      [octTrade] as any,
      [completedPriorSibling] as any,
    );
    expect(clean.overlappingChallenges.length).toBe(0);
    expect(clean.counts.eligibleCount).toBe(1);
    expect(clean.reconciledBalanceCents).toBe(10200000);
  });

  it("15-17. Includes eligible trades executed after challenge start even when logged later (Trade.createdAt > exitTime), handles breakeven & qualitative-only outcomes safely", () => {
    const challenge = makeChallenge({
      startDate: new Date("2026-10-05T04:00:00.000Z"),
    });

    const lateRecordedWin = makeTrade({
      id: "t-late-recorded",
      netPnlCents: 150000,
      entryTime: new Date("2026-10-06T14:00:00.000Z"),
      exitTime: new Date("2026-10-06T16:00:00.000Z"),
      // Logged into AlphaPips weeks later after tracker creation
      createdAt: new Date("2026-11-30T10:00:00.000Z"),
    });

    const breakevenTrade = makeTrade({
      id: "t-be",
      status: "breakeven",
      netPnlCents: 0,
      entryTime: new Date("2026-10-07T14:00:00.000Z"),
      exitTime: new Date("2026-10-07T15:00:00.000Z"),
    });

    const qualitativeHistorical = makeTrade({
      id: "t-qual-hist",
      status: "closed",
      netPnlCents: 0,
      entryTime: new Date("2026-10-08T14:00:00.000Z"),
      exitTime: null,
      executions: [],
      setupJson: JSON.stringify({
        _economicsProvenance: {
          economicsStatus: "qualitative_only",
          isEstimatedOrUnresolved: false,
        },
        _outcomeSelection: {
          selectedOutcome: "win",
          source: "user",
          resultMode: "qualitative_only",
          isQualitativeOnly: true,
        },
      }),
    });

    const recon = computePropChallengeReconciliation(
      challenge as any,
      [lateRecordedWin, breakevenTrade, qualitativeHistorical] as any,
      [],
      new Date("2026-12-01T12:00:00.000Z"),
    );

    expect(recon.counts.eligibleCount).toBe(2); // Late-recorded win + breakeven reconciled; qualitative-only kept separate without fabricating P&L
    expect(recon.counts.excludedUnverifiedCount).toBe(1);
    expect(recon.reconciledBalanceCents).toBe(10150000);
    expect(recon.netPnlCents).toBe(150000);
    expect(recon.metrics.breakevenCount).toBe(1);
    expect(recon.metrics.winCount).toBe(1);
    expect(recon.tradingDaysCount).toBe(2);
  });

  it("9. Normalizes legacy mid-day createdAt-default startDate on Phase 1 so earlier same-day trades reconcile", () => {
    const midDayNow = new Date("2026-12-02T14:50:17.000Z"); // 09:50:17 AM EST
    const challenge = makeChallenge({
      id: "ch-same-day",
      name: "NEOM NOVA 1-step 10k",
      startingBalanceCents: 1000000, // $10,000
      profitTargetCents: 80000, // $800
      maxDrawdownCents: 60000,
      dailyLossLimitCents: 40000,
      startDate: midDayNow,
      createdAt: midDayNow,
      resetTimezone: "America/New_York",
    });

    const earlierSameDayLoss = makeTrade({
      id: "t-same-day-earlier",
      symbol: "XAUUSD",
      instrumentSymbol: "XAUUSD",
      direction: "short",
      status: "loss",
      netPnlCents: -800, // -$8.00
      entryTime: new Date("2026-12-02T02:30:00.000Z"),
      exitTime: new Date("2026-12-02T03:00:00.000Z"),
      createdAt: new Date("2026-12-02T03:05:00.000Z"),
    });

    const recon = computePropChallengeReconciliation(
      challenge as any,
      [earlierSameDayLoss] as any,
      [],
      midDayNow,
    );

    expect(recon.counts.eligibleCount).toBe(1);
    expect(recon.counts.excludedBeforeStartCount).toBe(0);
    expect(recon.reconciledBalanceCents).toBe(999200); // $9,992.00
    expect(recon.netPnlCents).toBe(-800);
    expect(recon.tradeCount).toBe(1);
  });
});
