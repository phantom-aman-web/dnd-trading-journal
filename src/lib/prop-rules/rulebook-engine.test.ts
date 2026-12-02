import { describe, expect, it } from "bun:test";
import {
  buildMavenTwoStepOmoTemplate,
  buildNeoNovaOneStepTemplate,
  extractCandidateRulesFromText,
  instantiateRulebookFromTemplate,
} from "./templates";
import {
  addBusinessDays,
  classifyInstrumentForLeverage,
  evaluatePropRulebook,
  type TradeForRuleEval,
} from "./evaluator";
import { evaluateAndSyncChallengeRulebook } from "./service";
import { findAccountTradesForReconcile } from "../prop-reconciliation";
import { buildInitialRiskSnapshot } from "../instrument-bridge";

function makeTrade(overrides: Partial<TradeForRuleEval> = {}): TradeForRuleEval {
  const entryMs = overrides.entryTime ? new Date(overrides.entryTime).getTime() : Date.parse("2026-11-02T10:00:00.000Z");
  const exitMs = overrides.exitTime !== undefined
    ? (overrides.exitTime ? new Date(overrides.exitTime).getTime() : null)
    : entryMs + 600_000; // 10 min default
  return {
    id: overrides.id || `t-${Math.random().toString(36).slice(2, 8)}`,
    instrumentSymbol: overrides.instrumentSymbol || "EURUSD",
    direction: overrides.direction || "long",
    entryPriceAvg: overrides.entryPriceAvg ?? "1.1000",
    exitPriceAvg: overrides.exitPriceAvg ?? "1.1010",
    netPnlCents: overrides.netPnlCents ?? 10000,
    grossPnlCents: overrides.grossPnlCents ?? overrides.netPnlCents ?? 10000,
    feesCents: 0,
    commissionCents: 0,
    swapCents: 0,
    entryTime: new Date(entryMs),
    exitTime: exitMs != null ? new Date(exitMs) : null,
    stopPlacedAt: overrides.stopPlacedAt ?? new Date(entryMs + 15_000),
    tradeIdeaId: overrides.tradeIdeaId ?? null,
    status: overrides.status || "closed",
    isDraft: false,
    positionSize: overrides.positionSize ?? "1.0",
    setupJson: overrides.setupJson ?? null,
    executions: overrides.executions ?? [
      { kind: "entry", price: overrides.entryPriceAvg ?? "1.1000", quantity: String(overrides.positionSize ?? "1.0"), timestamp: new Date(entryMs) },
      ...(exitMs != null
        ? [{ kind: "exit" as const, price: overrides.exitPriceAvg ?? "1.1010", quantity: String(overrides.positionSize ?? "1.0"), timestamp: new Date(exitMs) }]
        : []),
    ],
  };
}

describe("Prop Firm Rulebook Engine — Maven 2-Step OMO ($5,000 Example)", () => {
  const mavenTpl = buildMavenTwoStepOmoTemplate();

  it("1. Enforces static 8% DD ($4,600 floor), 10% add-on ($4,500 floor), Phase 1 $300 target + 4 x >=$25 days", () => {
    const baseInst = instantiateRulebookFromTemplate(mavenTpl, {
      accountSizeCents: 500000,
      saverReferenceBasis: "initial_balance",
      saverRecoveryCondition: "lifetime_cumulative_triggers",
    });
    expect(baseInst.unresolvedItems.every((u) => u.resolved)).toBe(true);
    expect(baseInst.phases[0].maxDrawdownCents).toBe(40000); // $400 -> $4,600 floor
    expect(baseInst.phases[0].profitTargetCents).toBe(30000); // $300

    const addonInst = instantiateRulebookFromTemplate(mavenTpl, {
      accountSizeCents: 500000,
      selectedAddonKeys: ["dd_10pct", "split_90pct"],
      saverReferenceBasis: "initial_balance",
      saverRecoveryCondition: "lifetime_cumulative_triggers",
    });
    expect(addonInst.phases[0].maxDrawdownCents).toBe(50000); // $500 -> $4,500 floor
    expect(addonInst.payoutConfig.standardSplitPct).toBe(90);

    // 3 days with $100 each = $300 target reached, BUT only 3/4 qualifying days -> MUST NOT PASS yet
    const threeDaysTrades = [
      makeTrade({ id: "m1", netPnlCents: 10000, entryTime: "2026-11-02T08:00:00Z", exitTime: "2026-11-02T09:00:00Z" }),
      makeTrade({ id: "m2", netPnlCents: 10000, entryTime: "2026-11-03T08:00:00Z", exitTime: "2026-11-03T09:00:00Z" }),
      makeTrade({ id: "m3", netPnlCents: 10000, entryTime: "2026-11-04T08:00:00Z", exitTime: "2026-11-04T09:00:00Z" }),
    ];
    const eval3 = evaluatePropRulebook({
      challengeId: "ch-m1",
      startingBalanceCents: 500000,
      currency: "USD",
      rulebookVersionNumber: 1,
      rulebookStatus: "active",
      challengeStartDate: "2026-11-01T00:00:00Z",
      phase: baseInst.phases[0],
      allPhases: baseInst.phases,
      rules: baseInst.rules,
      payoutConfig: baseInst.payoutConfig,
      unresolvedItems: baseInst.unresolvedItems,
      tierSupported: true,
      tierLabel: null,
      trades: threeDaysTrades,
      resetTimezone: "UTC",
      resetHour: 0,
      now: new Date("2026-11-05T12:00:00Z"),
    });
    expect(eval3.eligibleForPhasePass).toBe(false);
    expect(eval3.overallStatus).toBe("in_progress");
    expect(eval3.drawdownMonitor.drawdownFloorCents).toBe(460000); // $4,600
    expect(eval3.profitableDaysMonitor.completedQualifyingDays).toBe(3);

    // 4th qualifying day with $25 (>= 0.5%) completes requirements
    const eval4 = evaluatePropRulebook({
      challengeId: "ch-m1",
      startingBalanceCents: 500000,
      currency: "USD",
      rulebookVersionNumber: 1,
      rulebookStatus: "active",
      challengeStartDate: "2026-11-01T00:00:00Z",
      phase: baseInst.phases[0],
      allPhases: baseInst.phases,
      rules: baseInst.rules,
      payoutConfig: baseInst.payoutConfig,
      unresolvedItems: baseInst.unresolvedItems,
      tierSupported: true,
      tierLabel: null,
      trades: [
        ...threeDaysTrades,
        makeTrade({ id: "m4", netPnlCents: 2500, entryTime: "2026-11-05T08:00:00Z", exitTime: "2026-11-05T09:00:00Z" }),
      ],
      resetTimezone: "UTC",
      resetHour: 0,
      now: new Date("2026-11-05T12:00:00Z"),
    });
    expect(eval4.eligibleForPhasePass).toBe(true);
    expect(eval4.overallStatus).toBe("passed");
    expect(eval4.profitableDaysMonitor.completedQualifyingDays).toBe(4);
  });

  it("2. Shares combined 180-calendar-day deadline in Phase 2 ($400 target) without resetting clock", () => {
    const inst = instantiateRulebookFromTemplate(mavenTpl, {
      accountSizeCents: 500000,
      saverReferenceBasis: "initial_balance",
      saverRecoveryCondition: "lifetime_cumulative_triggers",
    });
    const phase2Eval = evaluatePropRulebook({
      challengeId: "ch-m2",
      startingBalanceCents: 500000,
      currency: "USD",
      rulebookVersionNumber: 1,
      rulebookStatus: "active",
      challengeStartDate: "2026-01-01T00:00:00Z",
      phase: inst.phases[1], // Phase 2 ($400 target)
      allPhases: inst.phases,
      rules: inst.rules,
      payoutConfig: inst.payoutConfig,
      unresolvedItems: inst.unresolvedItems,
      tierSupported: true,
      tierLabel: null,
      trades: [],
      resetTimezone: "UTC",
      resetHour: 0,
      now: new Date("2026-07-02T12:00:00Z"), // 182 days from challengeStartDate -> EXPIRED!
    });
    expect(phase2Eval.targetMonitor.targetCents).toBe(40000);
    expect(phase2Eval.timeLimitMonitor.combinedGroup).toBe("maven_eval_180d");
    expect(phase2Eval.timeLimitMonitor.expired).toBe(true);
    expect(phase2Eval.overallStatus).toBe("expired");
  });

  it("3. Voids <150s trades under Maven AND deducts funded news excess over $25 once without double-counting", () => {
    const inst = instantiateRulebookFromTemplate(mavenTpl, {
      accountSizeCents: 500000,
      saverReferenceBasis: "initial_balance",
      saverRecoveryCondition: "lifetime_cumulative_triggers",
    });

    const fastVoidTrade = makeTrade({
      id: "t-fast-100s",
      netPnlCents: 8000, // +$80
      entryTime: "2026-11-10T10:00:00Z",
      exitTime: "2026-11-10T10:01:40Z", // 100s (< 150s) -> voided!
    });

    // News trade during overlapping NFP + Unemployment high-impact USD events -> +$75 profit -> cap $25 -> deduct $50 ONCE
    const newsTrade = makeTrade({
      id: "t-news-75",
      instrumentSymbol: "EURUSD",
      netPnlCents: 7500,
      entryTime: "2026-11-12T13:31:00Z",
      exitTime: "2026-11-12T13:45:00Z",
    });

    const evalFunded = evaluatePropRulebook({
      challengeId: "ch-m3",
      startingBalanceCents: 500000,
      currency: "USD",
      rulebookVersionNumber: 1,
      rulebookStatus: "active",
      challengeStartDate: "2026-11-01T00:00:00Z",
      phase: inst.phases[2], // Funded
      allPhases: inst.phases,
      rules: inst.rules,
      payoutConfig: inst.payoutConfig,
      unresolvedItems: inst.unresolvedItems,
      tierSupported: true,
      tierLabel: null,
      trades: [fastVoidTrade, newsTrade],
      newsEvents: [
        { id: "ev-nfp", title: "Non-Farm Payrolls", currency: "USD", impact: "high", scheduledAtUtc: "2026-11-12T13:30:00Z", isConfirmed: true },
        { id: "ev-unemp", title: "Unemployment Rate", currency: "USD", impact: "high", scheduledAtUtc: "2026-11-12T13:30:00Z", isConfirmed: true },
      ],
      resetTimezone: "UTC",
      resetHour: 0,
      now: new Date("2026-11-13T12:00:00Z"),
    });

    expect(evalFunded.executionMonitor.voidedTradesCount).toBe(1);
    expect(evalFunded.executionMonitor.newsProfitDeductedCents).toBe(5000); // Deducted once ($75 - $25 = $50), NOT $100
    expect(evalFunded.targetMonitor.rawNetProfitCents).toBe(15500);
    expect(evalFunded.targetMonitor.disqualifiedProfitCents).toBe(13000); // $80 void + $50 news excess
    expect(evalFunded.targetMonitor.eligibleProfitCents).toBe(2500); // Only $25 remains eligible
  });

  it("4. Tracks M2 Account Saver ambiguity -> 1st trigger 50% split -> 2nd trigger breach, and Payout Caps + Rolling 30-day $10k Cap", () => {
    const ambiguousInst = instantiateRulebookFromTemplate(mavenTpl, { accountSizeCents: 500000 });
    expect(ambiguousInst.unresolvedItems.some((u) => !u.resolved && u.severity === "material")).toBe(true);

    const configuredInst = instantiateRulebookFromTemplate(mavenTpl, {
      accountSizeCents: 500000,
      saverReferenceBasis: "initial_balance",
      saverRecoveryCondition: "per_trigger_event_reset_to_new_baseline",
    });

    // 4 qualifying profitable funded days (+$500 total across 10+ business days) + 1 M2 saver trigger ($100 drawdown first, then recovered)
    const saverTrigger1Trades = [
      makeTrade({ id: "s1", netPnlCents: -10500, entryTime: "2026-11-02T09:00:00Z", exitTime: "2026-11-02T10:00:00Z" }), // triggers -2% ($105 >= $100)
      makeTrade({ id: "w1", netPnlCents: 15000, entryTime: "2026-11-03T09:00:00Z", exitTime: "2026-11-03T10:00:00Z" }),
      makeTrade({ id: "w2", netPnlCents: 15000, entryTime: "2026-11-04T09:00:00Z", exitTime: "2026-11-04T10:00:00Z" }),
      makeTrade({ id: "w3", netPnlCents: 15000, entryTime: "2026-11-05T09:00:00Z", exitTime: "2026-11-05T10:00:00Z" }),
      makeTrade({ id: "w4", netPnlCents: 15500, entryTime: "2026-11-06T09:00:00Z", exitTime: "2026-11-06T10:00:00Z" }),
    ];

    const startFunded = new Date("2026-11-02T00:00:00Z");
    const after10BizDays = addBusinessDays(startFunded, 10, "UTC");

    const evalSaver1 = evaluatePropRulebook({
      challengeId: "ch-m4",
      startingBalanceCents: 500000,
      currency: "USD",
      rulebookVersionNumber: 1,
      rulebookStatus: "active",
      challengeStartDate: startFunded,
      phase: configuredInst.phases[2],
      allPhases: configuredInst.phases,
      rules: configuredInst.rules,
      payoutConfig: configuredInst.payoutConfig,
      unresolvedItems: configuredInst.unresolvedItems,
      tierSupported: true,
      tierLabel: null,
      trades: saverTrigger1Trades,
      equitySnapshots: [{ recordedAt: after10BizDays, balanceCents: 550000, equityCents: 550000 }],
      resetTimezone: "UTC",
      resetHour: 0,
      now: after10BizDays,
    });

    expect(evalSaver1.accountSaverMonitor.triggerCount).toBe(1);
    expect(evalSaver1.accountSaverMonitor.permanentPenaltyActive).toBe(true);
    expect(evalSaver1.overallStatus).toBe("funded"); // Active with 50% penalty!
    expect(evalSaver1.payoutDashboard.effectiveSplitPct).toBe(50);
    expect(evalSaver1.payoutDashboard.payoutNumber).toBe(1);
    expect(evalSaver1.payoutDashboard.applicablePayoutCapCents).toBe(30000); // 6% ($300) 1st payout cap!
    expect(evalSaver1.payoutDashboard.cappedMaxGrossRequestCents).toBe(30000);
    expect(evalSaver1.payoutDashboard.estimatedTraderShareCents).toBe(15000); // 50% of $300 cap

    // Test Second trigger permanent breach under high_water_mark reference + idempotent preservation
    const hwmInst = instantiateRulebookFromTemplate(mavenTpl, {
      accountSizeCents: 500000,
      saverReferenceBasis: "high_water_mark",
      saverRecoveryCondition: "per_trigger_event_reset_to_new_baseline",
    });
    const evalSaver2 = evaluatePropRulebook({
      challengeId: "ch-m4",
      startingBalanceCents: 500000,
      currency: "USD",
      rulebookVersionNumber: 1,
      rulebookStatus: "active",
      challengeStartDate: startFunded,
      phase: hwmInst.phases[2],
      allPhases: hwmInst.phases,
      rules: hwmInst.rules,
      payoutConfig: hwmInst.payoutConfig,
      unresolvedItems: hwmInst.unresolvedItems,
      tierSupported: true,
      tierLabel: null,
      trades: [
        ...saverTrigger1Trades,
        makeTrade({ id: "s2", netPnlCents: -11000, entryTime: "2026-11-09T09:00:00Z", exitTime: "2026-11-09T10:00:00Z" }),
      ],
      existingPermanentEvents: [
        { ruleKey: "m2_account_saver", dedupKey: "account_saver_trigger_1", eventType: "account_saver_trigger", isPermanent: true, occurredAt: "2026-11-02T10:00:00Z" },
      ],
      resetTimezone: "UTC",
      resetHour: 0,
      now: after10BizDays,
    });
    expect(evalSaver2.accountSaverMonitor.triggerCount).toBe(2);
    expect(evalSaver2.overallStatus).toBe("breached");
    expect(evalSaver2.payoutDashboard.eligible).toBe(false);

    // Test 3rd payout uncapped phase cap subject to Rolling 30-day $10,000 cap ($8,500 already paid in 30d -> $1,500 left)
    const bigInst = instantiateRulebookFromTemplate(mavenTpl, {
      accountSizeCents: 20000000, // $200,000
      saverReferenceBasis: "initial_balance",
      saverRecoveryCondition: "lifetime_cumulative_triggers",
    });
    const payout3Eval = evaluatePropRulebook({
      challengeId: "ch-m5",
      startingBalanceCents: 20000000,
      currency: "USD",
      rulebookVersionNumber: 1,
      rulebookStatus: "active",
      challengeStartDate: "2026-10-01T00:00:00Z",
      phase: bigInst.phases[2],
      allPhases: bigInst.phases,
      rules: bigInst.rules,
      payoutConfig: bigInst.payoutConfig,
      unresolvedItems: bigInst.unresolvedItems,
      tierSupported: true,
      tierLabel: null,
      trades: [
        makeTrade({ id: "b1", netPnlCents: 800000, entryTime: "2026-10-20T10:00:00Z", exitTime: "2026-10-20T11:00:00Z" }),
        makeTrade({ id: "b2", netPnlCents: 800000, entryTime: "2026-10-21T10:00:00Z", exitTime: "2026-10-21T11:00:00Z" }),
        makeTrade({ id: "b3", netPnlCents: 800000, entryTime: "2026-10-22T10:00:00Z", exitTime: "2026-10-22T11:00:00Z" }),
        makeTrade({ id: "b4", netPnlCents: 800000, entryTime: "2026-10-23T10:00:00Z", exitTime: "2026-10-23T11:00:00Z" }),
      ],
      payouts: [
        { id: "p1", status: "paid", grossEligibleProfitCents: 500000, requestedGrossCents: 500000, appliedSplitPct: 80, firmShareCents: 100000, traderShareCents: 400000, requestedAt: "2026-10-25T10:00:00Z", processedAt: "2026-10-26T10:00:00Z" },
        { id: "p2", status: "paid", grossEligibleProfitCents: 562500, requestedGrossCents: 562500, appliedSplitPct: 80, firmShareCents: 112500, traderShareCents: 450000, requestedAt: "2026-11-10T10:00:00Z", processedAt: "2026-11-11T10:00:00Z" },
      ],
      equitySnapshots: [{ recordedAt: "2026-11-12T10:00:00Z", balanceCents: 23200000, equityCents: 23200000 }],
      resetTimezone: "UTC",
      resetHour: 0,
      now: new Date("2026-11-24T12:00:00Z"),
    });
    expect(payout3Eval.payoutDashboard.payoutNumber).toBe(3);
    expect(payout3Eval.payoutDashboard.applicablePayoutCapCents).toBeNull(); // 3rd payout uncapped by phase cap
    expect(payout3Eval.payoutDashboard.remainingRolling30DayCapCents).toBe(150000); // $10,000 - ($4,000 + $4,500) = $1,500!
    expect(payout3Eval.payoutDashboard.estimatedTraderShareCents).toBe(150000);
  });
});

describe("Prop Firm Rulebook Engine — Neo Nova 1-Step Challenge", () => {
  const neoTpl = buildNeoNovaOneStepTemplate();

  it("5. Selects exact tiers ($10K/$50K -> 4%, $100K/$150K -> 3%) and refuses inventing unsupported tiers ($75K)", () => {
    const inst10 = instantiateRulebookFromTemplate(neoTpl, { accountSizeCents: 1000000 });
    const inst50 = instantiateRulebookFromTemplate(neoTpl, { accountSizeCents: 5000000 });
    const inst100 = instantiateRulebookFromTemplate(neoTpl, { accountSizeCents: 10000000 });
    const inst150 = instantiateRulebookFromTemplate(neoTpl, { accountSizeCents: 15000000 });
    const inst75 = instantiateRulebookFromTemplate(neoTpl, { accountSizeCents: 7500000 });

    expect(inst10.tierSupported).toBe(true);
    expect(inst10.phases[0].dailyLossLimitPct).toBe(4);
    expect(inst50.tierSupported).toBe(true);
    expect(inst50.phases[0].maxDrawdownPct).toBe(4);

    expect(inst100.tierSupported).toBe(true);
    expect(inst100.phases[0].dailyLossLimitPct).toBe(3);
    expect(inst150.tierSupported).toBe(true);
    expect(inst150.phases[0].maxDrawdownPct).toBe(3);

    expect(inst75.tierSupported).toBe(false);
    expect(inst75.matchedTier).toBeNull();
    expect(inst75.unresolvedItems.some((u) => !u.resolved && u.severity === "material")).toBe(true);
  });

  it("6. Locks trailing floor permanently at Initial Balance ($10,000) once equity gains reach +4% ($400), and marks unverifiable without equity snapshots", () => {
    const inst = instantiateRulebookFromTemplate(neoTpl, { accountSizeCents: 1000000 });

    // Without equitySnapshots -> trailing equity DD MUST report unverifiable (never fabricates floating equity)
    const noSnapEval = evaluatePropRulebook({
      challengeId: "ch-nn1",
      startingBalanceCents: 1000000,
      currency: "USD",
      rulebookVersionNumber: 1,
      rulebookStatus: "active",
      challengeStartDate: "2026-11-01T00:00:00Z",
      phase: inst.phases[0],
      allPhases: inst.phases,
      rules: inst.rules,
      payoutConfig: inst.payoutConfig,
      unresolvedItems: inst.unresolvedItems,
      tierSupported: true,
      tierLabel: inst.matchedTier?.label ?? null,
      trades: [makeTrade({ netPnlCents: 15000 })],
      equitySnapshots: [],
      resetTimezone: "UTC",
      resetHour: 0,
    });
    expect(noSnapEval.drawdownMonitor.state).toBe("unverifiable");

    // With verified equity reaching $10,450 (+4.5% >= 4%), floor locks at $10,000; rising to $10,800 keeps floor at $10,000; dipping to $10,050 is SAFE!
    const lockedSafeEval = evaluatePropRulebook({
      challengeId: "ch-nn2",
      startingBalanceCents: 1000000,
      currency: "USD",
      rulebookVersionNumber: 1,
      rulebookStatus: "active",
      challengeStartDate: "2026-11-01T00:00:00Z",
      phase: inst.phases[0],
      allPhases: inst.phases,
      rules: inst.rules,
      payoutConfig: inst.payoutConfig,
      unresolvedItems: inst.unresolvedItems,
      tierSupported: true,
      tierLabel: inst.matchedTier?.label ?? null,
      trades: [makeTrade({ netPnlCents: 5000, entryTime: "2026-11-02T10:00:00Z", exitTime: "2026-11-02T12:00:00Z" })],
      equitySnapshots: [
        { recordedAt: "2026-11-02T10:30:00Z", balanceCents: 1000000, equityCents: 1045000 }, // Peak $10,450 -> LOCKS floor at $10,000!
        { recordedAt: "2026-11-03T10:30:00Z", balanceCents: 1005000, equityCents: 1080000 }, // Peak $10,800 -> Floor MUST STAY $10,000 (not $10,400!)
        { recordedAt: "2026-11-04T10:30:00Z", balanceCents: 1005000, equityCents: 1005000 }, // Dips to $10,050 -> safe ($50 above $10,000 locked floor)
      ],
      resetTimezone: "UTC",
      resetHour: 0,
    });
    expect(lockedSafeEval.drawdownMonitor.floorLockedAtInitial).toBe(true);
    expect(lockedSafeEval.drawdownMonitor.floorState).toBe("locked_at_initial");
    expect(lockedSafeEval.drawdownMonitor.drawdownFloorCents).toBe(1000000);
    expect(lockedSafeEval.drawdownMonitor.breached).toBe(false);
    expect(lockedSafeEval.drawdownMonitor.remainingBufferCents).toBe(5000);

    // Dipping below locked $10,000 floor ($9,990) breaches!
    const lockedBreachEval = evaluatePropRulebook({
      challengeId: "ch-nn3",
      startingBalanceCents: 1000000,
      currency: "USD",
      rulebookVersionNumber: 1,
      rulebookStatus: "active",
      challengeStartDate: "2026-11-01T00:00:00Z",
      phase: inst.phases[0],
      allPhases: inst.phases,
      rules: inst.rules,
      payoutConfig: inst.payoutConfig,
      unresolvedItems: inst.unresolvedItems,
      tierSupported: true,
      tierLabel: inst.matchedTier?.label ?? null,
      trades: [],
      equitySnapshots: [
        { recordedAt: "2026-11-02T10:30:00Z", balanceCents: 1000000, equityCents: 1042000 },
        { recordedAt: "2026-11-02T11:30:00Z", balanceCents: 999000, equityCents: 999000 },
      ],
      resetTimezone: "UTC",
      resetHour: 0,
    });
    expect(lockedBreachEval.drawdownMonitor.floorLockedAtInitial).toBe(true);
    expect(lockedBreachEval.drawdownMonitor.breached).toBe(true);
  });

  it("7. Enforces 3% risk-per-idea grouping, 2-min SL deadline honesty, 40-lot open volume, tiered leverage, <2m profitable-only exclusion & funded news ±5m", () => {
    const inst = instantiateRulebookFromTemplate(neoTpl, { accountSizeCents: 1000000 });
    const snap180 = JSON.stringify({
      _initialRiskSnapshot: buildInitialRiskSnapshot({
        initialStopPrice: "1.0982",
        actualEntryPrice: "1.1000",
        actualQuantity: "1.0",
        initialRiskNativeCents: 18000,
        initialRiskAccountCents: 18000,
        accountCurrency: "USD",
        fxResolution: { conversionRate: 1, conversionDirection: "IDENTITY", rateSource: "identity" } as any,
      }),
    });
    const snap150 = JSON.stringify({
      _initialRiskSnapshot: buildInitialRiskSnapshot({
        initialStopPrice: "1.0985",
        actualEntryPrice: "1.1000",
        actualQuantity: "1.0",
        initialRiskNativeCents: 15000,
        initialRiskAccountCents: 15000,
        accountCurrency: "USD",
        fxResolution: { conversionRate: 1, conversionDirection: "IDENTITY", rateSource: "identity" } as any,
      }),
    });

    // Two trades sharing one tradeIdeaId totaling $330 > 3% ($300)
    const idea1 = makeTrade({ id: "id-1", tradeIdeaId: "idea-eur-1", setupJson: snap180, netPnlCents: 10000, positionSize: "1.0", stopPlacedAt: "2026-11-02T10:00:30Z" });
    const idea2 = makeTrade({ id: "id-2", tradeIdeaId: "idea-eur-1", setupJson: snap150, netPnlCents: -5000, positionSize: "1.0", stopPlacedAt: "2026-11-02T10:03:00Z" }); // SL placed 3m later (> 2m)!

    // Fast profitable (<120s) excluded ONLY, fast losing (<120s) preserved
    const fastWin = makeTrade({
      id: "fast-win",
      setupJson: snap150,
      netPnlCents: 9000,
      entryTime: "2026-11-03T10:00:00Z",
      exitTime: "2026-11-03T10:01:00Z", // 60s win -> EXCLUDED
      stopPlacedAt: "2026-11-03T10:00:10Z",
      positionSize: "1.0",
    });
    const fastLoss = makeTrade({
      id: "fast-loss",
      setupJson: snap150,
      netPnlCents: -4000,
      entryTime: "2026-11-03T11:00:00Z",
      exitTime: "2026-11-03T11:00:45Z", // 45s loss -> KEPT (never voided like Maven!)
      stopPlacedAt: "2026-11-03T11:00:10Z",
      positionSize: "1.0",
    });

    // Funded XAUUSD trade closing inside ±5m of USD CPI high-impact news + >10:1 metals leverage!
    const fundedNewsGold = makeTrade({
      id: "gold-news",
      instrumentSymbol: "XAUUSD",
      entryPriceAvg: "2500.00",
      positionSize: "0.5", // notional $125,000 / $10,000 = 12.5:1 > 10:1 Metals cap!
      setupJson: snap150,
      netPnlCents: 12000,
      entryTime: "2026-11-05T13:00:00Z",
      exitTime: "2026-11-05T13:33:00Z", // CPI at 13:30 UTC -> exit within ±5m!
      stopPlacedAt: "2026-11-05T13:00:15Z",
    });

    const evalFunded = evaluatePropRulebook({
      challengeId: "ch-nn4",
      startingBalanceCents: 1000000,
      currency: "USD",
      rulebookVersionNumber: 1,
      rulebookStatus: "active",
      challengeStartDate: "2026-11-01T00:00:00Z",
      phase: inst.phases[1], // Funded
      allPhases: inst.phases,
      rules: inst.rules,
      payoutConfig: inst.payoutConfig,
      unresolvedItems: inst.unresolvedItems,
      tierSupported: true,
      tierLabel: inst.matchedTier?.label ?? null,
      trades: [idea1, idea2, fastWin, fastLoss, fundedNewsGold],
      equitySnapshots: [{ recordedAt: "2026-11-05T14:00:00Z", balanceCents: 1022000, equityCents: 1022000, openVolumeLots: 42 }],
      newsEvents: [
        { id: "cpi", title: "Core CPI m/m", currency: "USD", impact: "high", scheduledAtUtc: "2026-11-05T13:30:00Z", isConfirmed: true },
      ],
      attestations: [
        { ruleId: "neonova_ea_copy_policy", ruleKey: "ea_and_copy_policy", status: "compliant_user_confirmed", notes: "Personal strategy only" },
      ],
      resetTimezone: "UTC",
      resetHour: 0,
    });

    expect(evalFunded.executionMonitor.riskPerIdeaViolations).toBe(1);
    expect(evalFunded.executionMonitor.slDeadlineComplianceState).toBe("breached");
    expect(evalFunded.executionMonitor.openVolumeLotsObserved).toBe(42);
    expect(evalFunded.executionMonitor.excludedProfitTradesCount).toBe(1); // Only fastWin excluded; fastLoss stays in P&L
    expect(evalFunded.executionMonitor.voidedTradesCount).toBe(0);
    expect(evalFunded.targetMonitor.disqualifiedProfitCents).toBe(9000); // Only fastWin ($90) deducted
    expect(evalFunded.executionMonitor.newsComplianceState).toBe("breached");
    expect(evalFunded.executionMonitor.leverageState).toBe("breached");
    expect(evalFunded.overallStatus).toBe("breached");

    expect(classifyInstrumentForLeverage("EURUSD").assetClass).toBe("forex_major");
    expect(classifyInstrumentForLeverage("USDTRY").assetClass).toBe("forex_exotic");
    expect(classifyInstrumentForLeverage("XAUUSD").assetClass).toBe("metals");
    expect(classifyInstrumentForLeverage("NAS100").assetClass).toBe("indices");
    expect(classifyInstrumentForLeverage("BTCUSD").assetClass).toBe("crypto");

    // Guided text extraction marks warnings & avoids blind certainty
    const parsed = extractCandidateRulesFromText("Profit target 8%, daily loss 4%, max static drawdown 8%, min 4 profitable days, 80% split.");
    expect(parsed.extracted.profitTargetPct).toBe(8);
    expect(parsed.extracted.dailyLossPct).toBe(4);
    expect(parsed.warnings.length).toBeGreaterThan(0);
  });

  it("8. evaluateAndSyncChallengeRulebook degrades gracefully to legacy fallback when optional Prisma delegates are missing (e.g. un-restarted hot-reload client)", async () => {
    const staleTxMock = {
      // Simulate pre-upgrade globalThis.prisma singleton missing new models
    };
    const legacyChallenge = {
      id: "legacy-ch-1",
      accountId: "acc-1",
      propFirm: "Apex",
      stage: "phase1",
      status: "active",
      startingBalanceCents: 500000,
      profitTargetCents: 40000,
      dailyLossLimitCents: 20000,
      dailyLossLimitPct: 4,
      maxDrawdownCents: 40000,
      maxDrawdownPct: 8,
      drawdownType: "static",
      minTradingDays: 4,
      maxTradingDays: null,
      resetTimezone: "America/New_York",
      resetHour: 17,
      startDate: new Date("2026-11-01T00:00:00Z"),
      endDate: null,
      notes: null,
      account: { consistencyRate: null, currency: "USD" },
    };

    const trade = makeTrade({ id: "leg-t1", netPnlCents: 15000 });
    const synced = await evaluateAndSyncChallengeRulebook(
      staleTxMock,
      "user-1",
      legacyChallenge,
      [trade],
      [trade],
      { persistEvents: true },
    );

    expect(synced.activeVersion).toBeNull();
    expect(synced.payoutHistory).toEqual([]);
    expect(synced.ruleEvents).toEqual([]);
    expect(synced.evaluation.targetMonitor.eligibleProfitCents).toBe(15000);
    expect(synced.evaluation.overallStatus).toBe("in_progress");
  });

  it("9. findAccountTradesForReconcile falls back cleanly to base trade select when extended fields are unavailable on stale PrismaClient", async () => {
    let calls = 0;
    const mockClient = {
      trade: {
        findMany: async ({ select }: { select: Record<string, unknown> }) => {
          calls++;
          if ("stopPlacedAt" in select) {
            throw new Error("Unknown field 'stopPlacedAt' for select statement on model 'Trade'.");
          }
          return [{ id: "trade-base-1", instrumentSymbol: "XAUUSD", netPnlCents: 400 }];
        },
      },
    };

    const rows = await findAccountTradesForReconcile(mockClient, "u1", "acc1");
    expect(calls).toBe(2);
    expect(rows.length).toBe(1);
    expect(rows[0].id).toBe("trade-base-1");
  });
});
