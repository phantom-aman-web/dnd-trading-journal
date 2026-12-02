/**
 * AlphaPips — Editable Prop Rulebook Templates & Tier/Add-on Resolver
 *
 * Includes editable starter templates for:
 *  - Template A: Maven 2-Step OMO ($5,000 example, scalable with add-ons & M2 Account Saver)
 *  - Template B: Neo Nova 1-Step Challenge ($10K–$50K 4% vs $100K–$150K 3%, no invented tiers)
 * Plus guided rulebook text extraction and custom template helpers.
 */

import type {
  AccountSizeTierSpec,
  PropPayoutConfigSpec,
  PropRulebookAddonSpec,
  PropRulebookRuleSpec,
  PropRulebookTemplateData,
  RulebookPhaseSpec,
  UnresolvedRuleItem,
} from "./types";

export const MAVEN_TEMPLATE_SLUG = "maven-2-step-omo";
export const NEO_NOVA_TEMPLATE_SLUG = "neo-nova-1-step";

export function buildMavenTwoStepOmoTemplate(): PropRulebookTemplateData {
  const addons: PropRulebookAddonSpec[] = [
    {
      key: "dd_10pct",
      name: "10% Static Max Drawdown Add-on",
      description: "Increases overall static maximum drawdown from 8% ($400 on $5k) to 10% ($500 on $5k).",
      category: "drawdown",
      enabledByDefault: false,
      effects: { overrideMaxDrawdownPct: 10 },
    },
    {
      key: "split_90pct",
      name: "90% Profit Split Add-on",
      description: "Increases funded profit split from 80% to 90% (unless reduced to 50% by M2 Account Saver trigger).",
      category: "payout",
      enabledByDefault: false,
      effects: { overridePayoutSplitPct: 90 },
    },
  ];

  const payoutConfig: PropPayoutConfigSpec = {
    standardSplitPct: 80,
    addonSplitPct: 90,
    penaltySplitPct: 50,
    payoutCycleLength: 10,
    payoutCycleUnit: "business",
    minWithdrawalCents: 2000, // $20 gross
    minQualifyingDays: 4,
    minDailyProfitPct: 0.5,
    minDailyProfitCents: null,
    firstPayoutCapPct: 6,
    secondPayoutCapPct: 8,
    subsequentPayoutCapPct: null,
    rolling30DayCapCents: 1000000, // $10,000
    lifetimeCapCents: null,
  };

  const phases: RulebookPhaseSpec[] = [
    {
      id: "phase1",
      sequence: 1,
      name: "Phase 1 Evaluation",
      phaseType: "evaluation",
      profitTargetPct: 6,
      profitTargetCents: 30000,
      dailyLossLimitPct: 4,
      dailyLossLimitCents: 20000,
      maxDrawdownPct: 8,
      maxDrawdownCents: 40000,
      drawdownType: "static",
      drawdownEvalBasis: "higher_of_balance_or_equity",
      minProfitableDays: 4,
      minDailyProfitPct: 0.5,
      minDailyProfitCents: 2500,
      timeLimitDays: 180,
      timeLimitUnit: "calendar",
      combinedDeadlineGroup: "maven_eval_180d",
    },
    {
      id: "phase2",
      sequence: 2,
      name: "Phase 2 Verification",
      phaseType: "evaluation",
      profitTargetPct: 8,
      profitTargetCents: 40000,
      dailyLossLimitPct: 4,
      dailyLossLimitCents: 20000,
      maxDrawdownPct: 8,
      maxDrawdownCents: 40000,
      drawdownType: "static",
      drawdownEvalBasis: "higher_of_balance_or_equity",
      minProfitableDays: 4,
      minDailyProfitPct: 0.5,
      minDailyProfitCents: 2500,
      timeLimitDays: 180,
      timeLimitUnit: "calendar",
      combinedDeadlineGroup: "maven_eval_180d",
    },
    {
      id: "funded",
      sequence: 3,
      name: "Funded Stage",
      phaseType: "funded",
      profitTargetPct: null,
      profitTargetCents: null,
      dailyLossLimitPct: 4,
      dailyLossLimitCents: 20000,
      maxDrawdownPct: 8,
      maxDrawdownCents: 40000,
      drawdownType: "static",
      drawdownEvalBasis: "higher_of_balance_or_equity",
      minProfitableDays: 4,
      minDailyProfitPct: 0.5,
      minDailyProfitCents: 2500,
      timeLimitDays: null,
      timeLimitUnit: "calendar",
      combinedDeadlineGroup: null,
    },
  ];

  const rules: PropRulebookRuleSpec[] = [
    {
      id: "maven_target_p1",
      ruleKey: "profit_target",
      name: "Phase 1 Profit Target (6%)",
      description: "Achieve +6% net eligible profit ($300 on $5,000) to satisfy Phase 1 target.",
      category: "financial_target",
      enforcementType: "eligibility_requirement",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["phase1"] },
      requiredDataSources: ["verified_realized_pnl", "trade_executions"],
      formulaSummary: "Eligible Realized Profit >= 6% × Initial Account Size",
      config: {
        targetPct: 6,
        targetReference: "initial_balance",
        excludeDisqualifiedProfit: true,
        requiresFirmApprovalAfterPass: true,
      },
    },
    {
      id: "maven_target_p2",
      ruleKey: "profit_target",
      name: "Phase 2 Profit Target (8%)",
      description: "Achieve +8% net eligible profit ($400 on $5,000) to satisfy Phase 2 target.",
      category: "financial_target",
      enforcementType: "eligibility_requirement",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["phase2"] },
      requiredDataSources: ["verified_realized_pnl", "trade_executions"],
      formulaSummary: "Eligible Realized Profit >= 8% × Phase Starting Balance",
      config: {
        targetPct: 8,
        targetReference: "phase_starting_balance",
        excludeDisqualifiedProfit: true,
        requiresFirmApprovalAfterPass: true,
      },
    },
    {
      id: "maven_daily_loss",
      ruleKey: "daily_loss",
      name: "Daily Loss Limit (4%, Higher of Balance or Equity)",
      description: "Resets daily at 00:00 UTC. Daily floor uses higher of start-of-day balance or equity; breached if equity/balance drops below floor.",
      category: "daily_loss",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["verified_realized_pnl", "balance_snapshots", "equity_snapshots", "open_positions"],
      formulaSummary: "Daily Floor = max(Start-of-Day Balance, Start-of-Day Equity) - (4% × Initial Size)",
      config: {
        dailyLossLimitPct: 4,
        dailyLossReferenceBasis: "higher_of_balance_or_equity",
        dailyLossEvalBasis: "higher_of_balance_or_equity",
        includeFloatingPnl: true,
        includeCommissionsAndSwaps: true,
        resetTimezone: "UTC",
        resetHour: 0,
        resetMinute: 0,
      },
    },
    {
      id: "maven_max_dd",
      ruleKey: "max_drawdown",
      name: "Maximum Overall Static Drawdown (8%)",
      description: "Static floor stays fixed relative to initial balance ($4,600 on $5k default, $4,500 with 10% add-on).",
      category: "drawdown",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["verified_realized_pnl", "balance_snapshots", "equity_snapshots"],
      formulaSummary: "Static Floor = Initial Balance - (8% × Initial Balance) [10% with add-on]",
      config: {
        drawdownType: "static",
        maxDrawdownPct: 8,
        drawdownReference: "initial_balance",
        drawdownEvalBasis: "higher_of_balance_or_equity",
      },
    },
    {
      id: "maven_profitable_days",
      ruleKey: "profitable_days",
      name: "Minimum Profitable Days (4 × ≥0.5%)",
      description: "At least 4 separate UTC days where closed eligible realized profit reaches ≥ 0.5% ($25 on $5,000).",
      category: "trading_days",
      enforcementType: "eligibility_requirement",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["phase1", "phase2", "funded", "payout_cycle"] },
      requiredDataSources: ["verified_realized_pnl", "trade_executions"],
      formulaSummary: "Count(Day with Eligible Realized Profit >= 0.5% Initial Size) >= 4",
      config: {
        minProfitableDays: 4,
        minDailyProfitPct: 0.5,
        profitableDayBasis: "closed_realized_pnl",
        excludeDisqualifiedDays: true,
        resetTimezone: "UTC",
      },
    },
    {
      id: "maven_time_limit",
      ruleKey: "eval_time_limit",
      name: "Combined Evaluation Time Limit (180 Calendar Days)",
      description: "Phase 1 and Phase 2 share one combined 180-calendar-day limit; does not reset upon advancing to Phase 2.",
      category: "time_restriction",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["phase1", "phase2"] },
      requiredDataSources: ["trade_records"],
      formulaSummary: "Elapsed Calendar Days since Evaluation Activation <= 180",
      config: {
        timeLimitDays: 180,
        timeLimitUnit: "calendar",
        combinedEvaluationDeadline: true,
        startEvent: "challenge_activation",
      },
    },
    {
      id: "maven_m2_saver",
      ruleKey: "m2_account_saver",
      name: "M2 Account Saver (2% First Penalty / Second Breach)",
      description: "First 2% trigger closes positions under firm policy & reduces funded split permanently to 50%. Second trigger permanently breaches account.",
      category: "conditional_penalty",
      enforcementType: "conditional_penalty",
      evaluationMode: "hybrid",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["equity_snapshots", "balance_snapshots", "broker_sync", "manual_confirmation"],
      formulaSummary: "Drawdown reaches 2% under configured reference -> Trigger #1: 50% split + policy close; Trigger #2: Permanent breach",
      isMaterialCalculation: true,
      unresolvedReason: "Exact 2% trigger reference (initial balance vs equity vs HWM) and reset/recovery condition require user confirmation.",
      config: {
        saverTriggerPct: 2,
        saverReferenceBasis: "unset",
        saverRecoveryCondition: "unset",
        saverFirstTriggerSplitPct: 50,
        saverRequiresBrokerAutoClose: true,
        saverMaxTriggersBeforeBreach: 2,
      },
    },
    {
      id: "maven_min_hold",
      ruleKey: "min_holding_time",
      name: "Minimum Holding Duration (150 Seconds — Void Trade)",
      description: "Trades closed faster than 150 seconds are voided under Maven's supplied policy.",
      category: "execution",
      enforcementType: "profit_adjustment",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["trade_executions", "trade_records"],
      formulaSummary: "Duration = Final Exit Timestamp - First Entry Timestamp < 150s -> Void trade P&L",
      config: {
        minHoldingSeconds: 150,
        fastCloseConsequence: "void_trade",
        fastCloseProfitableOnly: false,
        partialExitDurationPolicy: "first_entry_to_final_close",
      },
    },
    {
      id: "maven_news_eval",
      ruleKey: "news_trading_eval",
      name: "Evaluation News Trading Allowed",
      description: "News trading is permitted without restrictions during Phase 1 and Phase 2.",
      category: "news",
      enforcementType: "informational",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["phase1", "phase2"] },
      requiredDataSources: ["economic_calendar"],
      formulaSummary: "Unrestricted in evaluation phases",
      config: { newsMode: "allowed" },
    },
    {
      id: "maven_news_funded_cap",
      ruleKey: "news_profit_cap",
      name: "Funded High-Impact News Profit Cap (0.50%)",
      description: "Profit attributable to any single high-impact news event during Funded stage is capped at 0.50% ($25 on $5,000); excess is deducted.",
      category: "news",
      enforcementType: "profit_adjustment",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["funded"] },
      requiredDataSources: ["economic_calendar", "trade_executions", "verified_realized_pnl"],
      formulaSummary: "Per-event attributed high-impact news profit > 0.50% Initial Size -> Deduct excess",
      config: {
        newsMode: "profit_cap",
        newsImpactFilter: "high",
        newsMinutesBefore: 5,
        newsMinutesAfter: 5,
        newsProfitCapPct: 0.5,
        newsExcessConsequence: "deduct_excess",
      },
    },
    {
      id: "maven_gold_leverage",
      ruleKey: "instrument_leverage",
      name: "Gold Maximum Leverage (100:1)",
      description: "Maximum leverage for Metals (Gold / XAUUSD / GC) is 100:1 when verified exposure & equity data exist.",
      category: "instrument_leverage",
      enforcementType: "warning",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"], instruments: ["XAUUSD", "GC"] },
      requiredDataSources: ["instrument_specs", "equity_snapshots", "trade_executions"],
      formulaSummary: "Notional Gold Position Value / Account Equity <= 100",
      config: {
        maxLeverageByAssetClass: { metals: 100 },
      },
    },
    {
      id: "maven_overnight_weekend",
      ruleKey: "overnight_weekend_holding",
      name: "Overnight & Weekend Holding Allowed",
      description: "Holding positions overnight and across weekends is permitted.",
      category: "time_restriction",
      enforcementType: "informational",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["trade_records"],
      formulaSummary: "Overnight & weekend holding allowed",
      config: { overnightAllowed: true, weekendAllowed: true },
    },
    {
      id: "maven_inactivity",
      ruleKey: "inactivity_limit",
      name: "Inactivity Requirement (1 Trade / 30 Days)",
      description: "At least one qualifying trade every 30 calendar days to maintain account activity.",
      category: "time_restriction",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["trade_records"],
      formulaSummary: "Days since last qualifying trade (or start) <= 30",
      config: { maxInactivityDays: 30, minTradesPerInactivityPeriod: 1 },
    },
    {
      id: "maven_payout_schedule",
      ruleKey: "payout_rules",
      name: "Funded Payout Cycle, Split & Caps",
      description: "Every 10 business days, $20 min withdrawal, 4 × ≥0.5% days; Payout #1 cap 6%, #2 cap 8%, #3+ uncapped phase cap subject to $10,000 rolling 30-day limit.",
      category: "payout",
      enforcementType: "eligibility_requirement",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["funded", "payout_cycle"] },
      requiredDataSources: ["payout_ledger", "verified_realized_pnl"],
      formulaSummary: "Cycle >= 10 business days AND 4 qualifying days AND gross >= $20 -> Trader share = min(Eligible, PayoutCap, Rolling30Cap) × Split%",
      config: {
        standardSplitPct: 80,
        addonSplitPct: 90,
        penaltySplitPct: 50,
        payoutCycleLength: 10,
        payoutCycleUnit: "business",
        minWithdrawalCents: 2000,
        payoutMinQualifyingDays: 4,
        minDailyProfitPct: 0.5,
        firstPayoutCapPct: 6,
        secondPayoutCapPct: 8,
        subsequentPayoutCapPct: null,
        rolling30DayCapCents: 1000000,
      },
    },
    {
      id: "maven_prohibited_gambling",
      ruleKey: "prohibited_gambling",
      name: "No Gambling / All-In Risking Beyond Drawdown",
      description: "Prohibits sizing single ideas beyond drawdown capacity or gambling-style all-in execution.",
      category: "prohibited_practice",
      enforcementType: "manual_compliance",
      evaluationMode: "hybrid",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["trade_records", "manual_confirmation"],
      formulaSummary: "Evaluates verifiable initial risk vs drawdown + requires user attestation",
      config: { prohibitedPracticeKey: "gambling_all_in", requiresManualAttestation: true },
    },
    {
      id: "maven_prohibited_sl",
      ruleKey: "stop_loss_policy",
      name: "Stop-Loss Governance",
      description: "Flags trades lacking an initial protective stop-loss snapshot; requires user confirmation when SL telemetry is unavailable.",
      category: "position_sizing",
      enforcementType: "manual_compliance",
      evaluationMode: "hybrid",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["trade_records", "manual_confirmation"],
      formulaSummary: "Checks trade Initial Protective Stop presence + manual attestation",
      config: { stopLossRequired: true, requiresManualAttestation: true },
    },
    {
      id: "maven_prohibited_ea_hedge_pass_ip",
      ruleKey: "prohibited_external_conduct",
      name: "Prohibited Bots, Cross-Account Hedging, Passing & IP Compliance",
      description: "Restrictions requiring external/provider verification (automated bots where prohibited, cross-account hedging, account passing, travel IP updates).",
      category: "prohibited_practice",
      enforcementType: "manual_compliance",
      evaluationMode: "manual",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["manual_confirmation"],
      formulaSummary: "Cannot be proven from AlphaPips journal alone; tracked via manual compliance log",
      config: { prohibitedPracticeKey: "cross_account_hedging", requiresManualAttestation: true },
    },
  ];

  const unresolvedItems: UnresolvedRuleItem[] = [
    {
      id: "maven_m2_unresolved",
      ruleId: "maven_m2_saver",
      ruleKey: "m2_account_saver",
      title: "M2 Account Saver Trigger Reference & Recovery Policy",
      description:
        "The supplied Maven policy does not define whether the 2% trigger is measured from initial balance, current balance, start-of-day equity, or HWM, nor whether trigger recovery resets after recovery/payout.",
      severity: "material",
      requiredFields: ["saverReferenceBasis", "saverRecoveryCondition"],
      resolved: false,
    },
  ];

  return {
    slug: MAVEN_TEMPLATE_SLUG,
    name: "Maven 2-Step OMO ($5,000 Example)",
    propFirm: "Maven",
    accountModel: "two_step",
    description:
      "Editable 2-step evaluation + funded template supporting 6%/8% targets, 4% higher-of-balance-or-equity daily loss (00:00 UTC), 8%/10% static drawdown, 180-day combined deadline, 150s void rule, 0.5% funded news profit cap, 10-business-day payouts, and M2 Account Saver.",
    sourceLabel: "User-Supplied Example Template (Editable)",
    isBuiltIn: true,
    defaultCurrency: "USD",
    supportedTiers: [], // Percentages scale proportionally across custom account sizes
    addons,
    phases,
    rules,
    payoutConfig,
    unresolvedItems,
  };
}

export function buildNeoNovaOneStepTemplate(): PropRulebookTemplateData {
  const supportedTiers: AccountSizeTierSpec[] = [
    {
      id: "tier_10k_50k",
      label: "$10K – $50K Tier (4% Static Daily / 4% Trailing DD)",
      minBalanceCents: 1000000, // $10,000
      maxBalanceCents: 5000000, // $50,000
      dailyLossLimitPct: 4,
      maxDrawdownPct: 4,
      drawdownType: "trailing",
      profitTargetPct: 6,
    },
    {
      id: "tier_100k_150k",
      label: "$100K – $150K Tier (3% Static Daily / 3% Trailing DD)",
      minBalanceCents: 10000000, // $100,000
      maxBalanceCents: 15000000, // $150,000
      dailyLossLimitPct: 3,
      maxDrawdownPct: 3,
      drawdownType: "trailing",
      profitTargetPct: 6,
    },
  ];

  const payoutConfig: PropPayoutConfigSpec = {
    standardSplitPct: 80,
    addonSplitPct: null,
    penaltySplitPct: null,
    payoutCycleLength: 14,
    payoutCycleUnit: "calendar",
    minWithdrawalCents: 5000,
    minQualifyingDays: 0,
    minDailyProfitPct: null,
    minDailyProfitCents: null,
    firstPayoutCapPct: null,
    secondPayoutCapPct: null,
    subsequentPayoutCapPct: null,
    rolling30DayCapCents: null,
    lifetimeCapCents: null,
  };

  const phases: RulebookPhaseSpec[] = [
    {
      id: "phase1",
      sequence: 1,
      name: "1-Step Evaluation",
      phaseType: "evaluation",
      profitTargetPct: 6,
      profitTargetCents: 60000,
      dailyLossLimitPct: 4,
      dailyLossLimitCents: 40000,
      maxDrawdownPct: 4,
      maxDrawdownCents: 40000,
      drawdownType: "trailing",
      drawdownEvalBasis: "equity",
      minProfitableDays: 3,
      minDailyProfitPct: 0.5,
      minDailyProfitCents: 5000,
      timeLimitDays: null,
      timeLimitUnit: "calendar",
      combinedDeadlineGroup: null,
    },
    {
      id: "funded",
      sequence: 2,
      name: "Funded Stage",
      phaseType: "funded",
      profitTargetPct: null,
      profitTargetCents: null,
      dailyLossLimitPct: 4,
      dailyLossLimitCents: 40000,
      maxDrawdownPct: 4,
      maxDrawdownCents: 40000,
      drawdownType: "trailing",
      drawdownEvalBasis: "equity",
      minProfitableDays: 0,
      minDailyProfitPct: 0.5,
      minDailyProfitCents: null,
      timeLimitDays: null,
      timeLimitUnit: "calendar",
      combinedDeadlineGroup: null,
    },
  ];

  const rules: PropRulebookRuleSpec[] = [
    {
      id: "neonova_target",
      ruleKey: "profit_target",
      name: "1-Step Profit Target (6%)",
      description: "Reach 6% net eligible profit during evaluation; unlimited evaluation time.",
      category: "financial_target",
      enforcementType: "eligibility_requirement",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["phase1"] },
      requiredDataSources: ["verified_realized_pnl", "trade_executions"],
      formulaSummary: "Eligible Realized Profit >= 6% × Initial Balance",
      config: {
        targetPct: 6,
        targetReference: "initial_balance",
        excludeDisqualifiedProfit: true,
        requiresFirmApprovalAfterPass: true,
      },
    },
    {
      id: "neonova_daily_loss",
      ruleKey: "daily_loss",
      name: "Static Daily Loss Limit (4% / 3% Tiered, 00:00 UTC)",
      description: "Static daily loss based on initial balance (4% for $10K–$50K, 3% for $100K–$150K), resets at 00:00 UTC.",
      category: "daily_loss",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["verified_realized_pnl", "balance_snapshots", "equity_snapshots", "open_positions"],
      formulaSummary: "Daily Loss relative to Initial Balance Tier Limit <= 4% ($10k-$50k) or 3% ($100k-$150k)",
      config: {
        dailyLossLimitPct: 4,
        dailyLossReferenceBasis: "initial_balance",
        dailyLossEvalBasis: "higher_of_balance_or_equity",
        includeFloatingPnl: true,
        includeCommissionsAndSwaps: true,
        resetTimezone: "UTC",
        resetHour: 0,
        resetMinute: 0,
      },
    },
    {
      id: "neonova_trailing_dd",
      ruleKey: "max_drawdown",
      name: "Equity Trailing Drawdown with Initial-Balance Lock",
      description: "Trails highest recorded equity (4% or 3% allowance) until total gains reach the drawdown allowance, then permanently locks the floor at Initial Balance.",
      category: "drawdown",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["equity_snapshots", "verified_realized_pnl", "open_positions"],
      formulaSummary: "Un-locked Floor = HighWaterEquity - Allowance; once PeakEquity >= Initial + Allowance -> Floor locks permanently at Initial Balance",
      config: {
        drawdownType: "trailing",
        maxDrawdownPct: 4,
        drawdownReference: "high_water_mark",
        drawdownEvalBasis: "equity",
        lockAtInitialBalance: true,
        lockTriggerProfitPct: 4,
      },
    },
    {
      id: "neonova_profitable_days",
      ruleKey: "profitable_days",
      name: "Minimum Profitable Days (3 × ≥0.5%)",
      description: "At least 3 qualifying days each achieving ≥ 0.5% eligible profit in Evaluation.",
      category: "trading_days",
      enforcementType: "eligibility_requirement",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["phase1"] },
      requiredDataSources: ["verified_realized_pnl", "trade_executions"],
      formulaSummary: "Count(UTC Day with Eligible Profit >= 0.5% Initial Balance) >= 3",
      config: {
        minProfitableDays: 3,
        minDailyProfitPct: 0.5,
        profitableDayBasis: "closed_realized_pnl",
        excludeDisqualifiedDays: true,
        resetTimezone: "UTC",
      },
    },
    {
      id: "neonova_risk_per_idea",
      ruleKey: "max_risk_per_idea",
      name: "Maximum Risk Per Trade Idea (3%)",
      description: "Aggregates initial risk across trades sharing the same Trade Idea ID and enforces ≤ 3% of initial balance.",
      category: "position_sizing",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["trade_records", "instrument_specs"],
      formulaSummary: "Sum(Actual Initial Risk for trades in same tradeIdeaId) <= 3% × Initial Balance",
      config: { maxRiskPerIdeaPct: 3 },
    },
    {
      id: "neonova_sl_deadline",
      ruleKey: "stop_loss_deadline",
      name: "Stop-Loss Placement Within 2 Minutes (120s)",
      description: "A valid stop-loss must be placed within 120 seconds of opening each trade. Marks unverifiable when timestamped SL history is missing.",
      category: "position_sizing",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["trade_records", "broker_sync"],
      formulaSummary: "stopPlacedAt - entryTime <= 120s (requires verified stopPlacedAt timestamp)",
      config: { stopLossRequired: true, stopLossDeadlineSeconds: 120 },
    },
    {
      id: "neonova_max_open_volume",
      ruleKey: "max_open_volume",
      name: "Maximum Aggregate Open Volume (40 Lots)",
      description: "Total simultaneous open position volume across all instruments must not exceed 40 lots.",
      category: "position_sizing",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["open_positions", "equity_snapshots", "broker_sync"],
      formulaSummary: "Simultaneous Open Lots across all instruments <= 40",
      config: { maxAggregateLots: 40 },
    },
    {
      id: "neonova_leverage_tiers",
      ruleKey: "instrument_leverage",
      name: "Asset-Class Leverage Caps (1:50 / 1:20 / 1:15 / 1:10 / 1:1)",
      description: "Forex majors/minors/crosses 1:50; Exotic forex 1:20; Indices 1:15; Metals 1:10; Crypto & equities 1:1.",
      category: "instrument_leverage",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["instrument_specs", "equity_snapshots", "trade_executions"],
      formulaSummary: "Verified Notional Exposure / Equity <= Configured Asset-Class Leverage",
      config: {
        maxLeverageByAssetClass: {
          forex_major: 50,
          forex_minor: 50,
          forex_exotic: 20,
          indices: 15,
          metals: 10,
          crypto: 1,
          equities: 1,
        },
      },
    },
    {
      id: "neonova_min_hold",
      ruleKey: "min_holding_time",
      name: "Minimum Trade Duration (2 Minutes — Exclude Profitable Only)",
      description: "Profitable trades closed faster than 120 seconds are excluded from eligible profit; losing trades remain counted.",
      category: "execution",
      enforcementType: "profit_adjustment",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["trade_executions", "trade_records"],
      formulaSummary: "If Duration < 120s AND NetPnl > 0 -> Exclude positive P&L from eligible profit",
      config: {
        minHoldingSeconds: 120,
        fastCloseConsequence: "exclude_profitable_only",
        fastCloseProfitableOnly: true,
        partialExitDurationPolicy: "first_entry_to_final_close",
      },
    },
    {
      id: "neonova_news_funded",
      ruleKey: "news_restriction_window",
      name: "Funded High-Impact News Window (±5 Minutes Open & Close)",
      description: "Opening OR closing positions within 5 minutes before or after a high-impact news event for the instrument is prohibited in Funded stage.",
      category: "news",
      enforcementType: "hard_breach",
      evaluationMode: "automatic",
      enabled: true,
      scope: { phases: ["funded"] },
      requiredDataSources: ["economic_calendar", "trade_executions"],
      formulaSummary: "|EntryOrExit - HighImpactEventUtc| <= 5 min -> Prohibited",
      config: {
        newsMode: "prohibited",
        newsImpactFilter: "high",
        newsMinutesBefore: 5,
        newsMinutesAfter: 5,
        newsRestrictOpen: true,
        newsRestrictClose: true,
      },
    },
    {
      id: "neonova_ea_copy_policy",
      ruleKey: "ea_and_copy_policy",
      name: "Personal EAs & Self-Owned Copy Trading Only",
      description: "Personal-strategy EAs and self-owned copy trading allowed; third-party copy trading & external signal services prohibited.",
      category: "prohibited_practice",
      enforcementType: "manual_compliance",
      evaluationMode: "manual",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["manual_confirmation"],
      formulaSummary: "Requires user attestation / broker verification",
      config: { prohibitedPracticeKey: "third_party_copy_trading", requiresManualAttestation: true },
    },
    {
      id: "neonova_hedging_martingale_grid",
      ruleKey: "hedging_martingale_grid",
      name: "No Hedging, Martingale, or Grid Trading",
      description: "Same-account & cross-account hedging, martingale, and grid strategies are prohibited.",
      category: "prohibited_practice",
      enforcementType: "manual_compliance",
      evaluationMode: "hybrid",
      enabled: true,
      scope: { phases: ["all"] },
      requiredDataSources: ["trade_records", "open_positions", "manual_confirmation"],
      formulaSummary: "Checks overlapping opposite positions on same account + requires manual compliance attestation",
      config: { prohibitedPracticeKey: "martingale", requiresManualAttestation: true },
    },
  ];

  return {
    slug: NEO_NOVA_TEMPLATE_SLUG,
    name: "Neo Nova 1-Step Challenge",
    propFirm: "Neo Nova",
    accountModel: "one_step",
    description:
      "Editable 1-step challenge template supporting tiered risk limits ($10K–$50K 4% vs $100K–$150K 3%), equity trailing drawdown with initial-balance lock, 3% risk per idea, 2-min SL placement, 40-lot open volume, tiered asset-class leverage, 2-min profitable exclusion, and funded ±5m news restriction.",
    sourceLabel: "User-Supplied Example Template (Editable)",
    isBuiltIn: true,
    defaultCurrency: "USD",
    supportedTiers,
    addons: [],
    phases,
    rules,
    payoutConfig,
    unresolvedItems: [],
  };
}

export function getBuiltInPropTemplates(): PropRulebookTemplateData[] {
  return [buildMavenTwoStepOmoTemplate(), buildNeoNovaOneStepTemplate()];
}

export function matchAccountSizeTier(
  supportedTiers: AccountSizeTierSpec[],
  accountSizeCents: number,
): AccountSizeTierSpec | null {
  if (!supportedTiers || supportedTiers.length === 0) return null;
  for (const tier of supportedTiers) {
    if (tier.exactBalanceCents && tier.exactBalanceCents.length > 0) {
      if (tier.exactBalanceCents.includes(accountSizeCents)) {
        return tier;
      }
    } else if (accountSizeCents >= tier.minBalanceCents && accountSizeCents <= tier.maxBalanceCents) {
      return tier;
    }
  }
  return null;
}

/**
 * Instantiates concrete challenge rulebook phases, rules, payout config, and unresolved items
 * for a specific account size & add-on selection. Never invents unsupported tiers.
 */
export function instantiateRulebookFromTemplate(
  template: PropRulebookTemplateData,
  options: {
    accountSizeCents: number;
    currency?: string;
    selectedAddonKeys?: string[];
    customTierDailyLossPct?: number | null;
    customTierMaxDrawdownPct?: number | null;
    saverReferenceBasis?: PropRulebookRuleSpec["config"]["saverReferenceBasis"];
    saverRecoveryCondition?: PropRulebookRuleSpec["config"]["saverRecoveryCondition"];
  },
): {
  phases: RulebookPhaseSpec[];
  rules: PropRulebookRuleSpec[];
  payoutConfig: PropPayoutConfigSpec;
  unresolvedItems: UnresolvedRuleItem[];
  matchedTier: AccountSizeTierSpec | null;
  tierSupported: boolean;
} {
  const { accountSizeCents, selectedAddonKeys = [] } = options;
  const matchedTier =
    template.supportedTiers.length > 0
      ? matchAccountSizeTier(template.supportedTiers, accountSizeCents)
      : null;

  const hasConfiguredCustomTier =
    options.customTierDailyLossPct != null &&
    options.customTierDailyLossPct > 0 &&
    options.customTierMaxDrawdownPct != null &&
    options.customTierMaxDrawdownPct > 0;

  const tierSupported =
    template.supportedTiers.length === 0 ||
    matchedTier !== null ||
    hasConfiguredCustomTier;

  const activeAddons = template.addons.filter((a) => selectedAddonKeys.includes(a.key));
  const addonMaxDdPct = activeAddons.find((a) => a.effects.overrideMaxDrawdownPct != null)?.effects
    .overrideMaxDrawdownPct;
  const addonSplitPct = activeAddons.find((a) => a.effects.overridePayoutSplitPct != null)?.effects
    .overridePayoutSplitPct;

  const payoutConfig: PropPayoutConfigSpec = {
    ...template.payoutConfig,
    standardSplitPct: addonSplitPct ?? template.payoutConfig.standardSplitPct,
    minDailyProfitCents:
      template.payoutConfig.minDailyProfitPct != null
        ? Math.round(accountSizeCents * (template.payoutConfig.minDailyProfitPct / 100))
        : template.payoutConfig.minDailyProfitCents,
  };

  const phases: RulebookPhaseSpec[] = template.phases.map((p) => {
    const dailyPct =
      options.customTierDailyLossPct ??
      matchedTier?.dailyLossLimitPct ??
      p.dailyLossLimitPct;
    const ddPct =
      addonMaxDdPct ??
      options.customTierMaxDrawdownPct ??
      matchedTier?.maxDrawdownPct ??
      p.maxDrawdownPct;
    const ddType = matchedTier?.drawdownType ?? p.drawdownType;
    const targetPct =
      p.phaseType === "evaluation" && matchedTier?.profitTargetPct != null
        ? matchedTier.profitTargetPct
        : p.profitTargetPct;

    return {
      ...p,
      profitTargetPct: targetPct,
      profitTargetCents:
        targetPct != null ? Math.round(accountSizeCents * (targetPct / 100)) : p.profitTargetCents,
      dailyLossLimitPct: dailyPct,
      dailyLossLimitCents:
        dailyPct != null ? Math.round(accountSizeCents * (dailyPct / 100)) : p.dailyLossLimitCents,
      maxDrawdownPct: ddPct,
      maxDrawdownCents:
        ddPct != null ? Math.round(accountSizeCents * (ddPct / 100)) : p.maxDrawdownCents,
      drawdownType: ddType,
      minDailyProfitCents:
        p.minDailyProfitPct != null
          ? Math.round(accountSizeCents * (p.minDailyProfitPct / 100))
          : p.minDailyProfitCents,
    };
  });

  const unresolvedItems: UnresolvedRuleItem[] = template.unresolvedItems.map((u) => ({ ...u }));

  if (!tierSupported) {
    unresolvedItems.push({
      id: `unsupported_tier_${accountSizeCents}`,
      ruleId: "tier_limits",
      ruleKey: "daily_loss",
      title: `Unsupported Account Size ($${(accountSizeCents / 100).toLocaleString()})`,
      description: `Account size $${(accountSizeCents / 100).toLocaleString()} is outside ${template.name}'s supplied tiers (${template.supportedTiers.map((t) => t.label).join(", ")}). Enter explicit Daily Loss % and Max Drawdown % rather than guessing.`,
      severity: "material",
      requiredFields: ["customTierDailyLossPct", "customTierMaxDrawdownPct"],
      resolved: false,
    });
  }

  const rules: PropRulebookRuleSpec[] = template.rules.map((r) => {
    const nextConfig = { ...r.config };
    let nextUnresolvedReason = r.unresolvedReason ?? null;

    if (r.ruleKey === "daily_loss") {
      const tierDaily = options.customTierDailyLossPct ?? matchedTier?.dailyLossLimitPct;
      if (tierDaily != null) {
        nextConfig.dailyLossLimitPct = tierDaily;
        nextConfig.dailyLossLimitCents = Math.round(accountSizeCents * (tierDaily / 100));
      } else if (nextConfig.dailyLossLimitPct != null) {
        nextConfig.dailyLossLimitCents = Math.round(
          accountSizeCents * (nextConfig.dailyLossLimitPct / 100),
        );
      }
    }

    if (r.ruleKey === "max_drawdown") {
      const ddPct = addonMaxDdPct ?? options.customTierMaxDrawdownPct ?? matchedTier?.maxDrawdownPct ?? nextConfig.maxDrawdownPct;
      if (ddPct != null) {
        nextConfig.maxDrawdownPct = ddPct;
        nextConfig.maxDrawdownCents = Math.round(accountSizeCents * (ddPct / 100));
        if (nextConfig.lockAtInitialBalance) {
          nextConfig.lockTriggerProfitPct = ddPct;
          nextConfig.lockTriggerProfitCents = Math.round(accountSizeCents * (ddPct / 100));
        }
      }
    }

    if (r.ruleKey === "m2_account_saver") {
      if (options.saverReferenceBasis && options.saverReferenceBasis !== "unset") {
        nextConfig.saverReferenceBasis = options.saverReferenceBasis;
      }
      if (options.saverRecoveryCondition && options.saverRecoveryCondition !== "unset") {
        nextConfig.saverRecoveryCondition = options.saverRecoveryCondition;
      }
      const refDefined = nextConfig.saverReferenceBasis && nextConfig.saverReferenceBasis !== "unset";
      const recDefined = nextConfig.saverRecoveryCondition && nextConfig.saverRecoveryCondition !== "unset";
      if (refDefined && recDefined) {
        nextUnresolvedReason = null;
        for (const u of unresolvedItems) {
          if (u.ruleKey === "m2_account_saver") u.resolved = true;
        }
      }
    }

    return {
      ...r,
      unresolvedReason: nextUnresolvedReason,
      config: nextConfig,
    };
  });

  return {
    phases,
    rules,
    payoutConfig,
    unresolvedItems,
    matchedTier,
    tierSupported,
  };
}

/**
 * Guided extraction of candidate structured rule parameters from pasted rulebook text.
 * Extracted candidates are explicitly returned for user review — never silently activated as fact.
 */
export function extractCandidateRulesFromText(rawText: string): {
  extracted: {
    profitTargetPct?: number | null;
    dailyLossPct?: number | null;
    maxDrawdownPct?: number | null;
    drawdownType?: "static" | "trailing" | null;
    minHoldingSeconds?: number | null;
    minProfitableDays?: number | null;
    minDailyProfitPct?: number | null;
    profitSplitPct?: number | null;
    maxOpenLots?: number | null;
    newsMinutesWindow?: number | null;
    inactivityDays?: number | null;
  };
  warnings: string[];
} {
  const warnings: string[] = [];
  const text = rawText || "";

  const pctMatch = (re: RegExp) => {
    const m = text.match(re);
    return m ? Number(m[1]) : null;
  };

  const profitTargetPct = pctMatch(/profit\s*target[^0-9]{0,20}(\d+(?:\.\d+)?)\s*%/i);
  const dailyLossPct = pctMatch(/daily\s*(?:loss|drawdown)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*%/i);
  const maxDrawdownPct = pctMatch(/(?:max(?:imum)?|overall|total)\s*(?:static|trailing)?\s*drawdown[^0-9]{0,20}(\d+(?:\.\d+)?)\s*%/i);
  const trailingMentioned = /trailing\s*drawdown/i.test(text);
  const staticMentioned = /static\s*(?:overall\s*)?drawdown/i.test(text);
  const drawdownType = trailingMentioned && !staticMentioned ? "trailing" : staticMentioned && !trailingMentioned ? "static" : null;

  if (trailingMentioned && staticMentioned) {
    warnings.push("Both trailing and static drawdown appear in the text; please confirm which phase or tier applies.");
  }

  const holdSecMatch = text.match(/(\d+)\s*seconds?/i);
  const holdMinMatch = text.match(/(?:minimum|at\s*least|faster\s*than)[^0-9]{0,15}(\d+)\s*min(?:ute)?s?/i);
  const minHoldingSeconds = holdSecMatch
    ? Number(holdSecMatch[1])
    : holdMinMatch
      ? Number(holdMinMatch[1]) * 60
      : null;

  const minDaysMatch = text.match(/(?:min(?:imum)?\s*)?(\d+)\s*(?:qualifying\s*)?profitable\s*days?/i);
  const minDailyProfitPct = pctMatch(/at\s*least\s*(\d+(?:\.\d+)?)\s*%[^.\n]{0,30}(?:day|profit)/i);
  const splitMatch = pctMatch(/(\d{2})\s*%\s*(?:profit\s*)?split/i);
  const lotsMatch = text.match(/(\d+(?:\.\d+)?)\s*lots?/i);
  const newsMinMatch = text.match(/within\s*(\d+)\s*min(?:ute)?s?[^.\n]{0,30}news/i);
  const inactivityMatch = text.match(/inactivity[^0-9]{0,25}(\d+)\s*days?/i);

  if (!dailyLossPct) warnings.push("Daily loss basis and reset timezone could not be determined automatically.");
  if (!maxDrawdownPct) warnings.push("Overall drawdown threshold requires explicit confirmation.");
  warnings.push("Review every extracted candidate threshold and enforcement consequence before creating a rulebook version.");

  return {
    extracted: {
      profitTargetPct,
      dailyLossPct,
      maxDrawdownPct,
      drawdownType,
      minHoldingSeconds,
      minProfitableDays: minDaysMatch ? Number(minDaysMatch[1]) : null,
      minDailyProfitPct,
      profitSplitPct: splitMatch,
      maxOpenLots: lotsMatch ? Number(lotsMatch[1]) : null,
      newsMinutesWindow: newsMinMatch ? Number(newsMinMatch[1]) : null,
      inactivityDays: inactivityMatch ? Number(inactivityMatch[1]) : null,
    },
    warnings,
  };
}
