/**
 * AlphaPips — Prop Firm Rulebook & Compliance Engine Types
 *
 * Pure typed definitions for versioned prop firm rulebooks, phase-aware rule configs,
 * add-on modifiers, account-size tiers, evaluation states, data provenance,
 * payout calculators, conditional account-saver mechanisms, and rule-event audits.
 */

export type PropRuleCategory =
  | "financial_target"
  | "drawdown"
  | "daily_loss"
  | "trading_days"
  | "execution"
  | "position_sizing"
  | "instrument_leverage"
  | "news"
  | "time_restriction"
  | "payout"
  | "conditional_penalty"
  | "prohibited_practice"
  | "administrative"
  | "custom";

export type PropRuleEnforcementType =
  | "hard_breach"
  | "profit_adjustment"
  | "warning"
  | "eligibility_requirement"
  | "conditional_penalty"
  | "manual_compliance"
  | "informational";

export type RuleEvaluationState =
  | "satisfied"
  | "at_risk"
  | "breached"
  | "not_yet_satisfied"
  | "pending_verification"
  | "unverifiable"
  | "not_applicable";

export const RULE_STATE_LABELS: Record<RuleEvaluationState, string> = {
  satisfied: "Satisfied",
  at_risk: "At risk",
  breached: "Breached",
  not_yet_satisfied: "Not yet satisfied",
  pending_verification: "Pending verification",
  unverifiable: "Unverifiable",
  not_applicable: "Not applicable",
};

export type RuleDataSource =
  | "trade_records"
  | "trade_executions"
  | "verified_realized_pnl"
  | "balance_snapshots"
  | "equity_snapshots"
  | "open_positions"
  | "instrument_specs"
  | "economic_calendar"
  | "payout_ledger"
  | "manual_confirmation"
  | "broker_sync";

export interface RuleApplicabilityScope {
  phases: string[]; // "all" | "phase1" | "phase2" | "evaluation" | "funded" | "payout_cycle"
  accountSizeTierIds?: string[];
  markets?: string[];
  instruments?: string[];
  addonKey?: string | null;
}

export type PropDailyLossRefBasis =
  | "initial_balance"
  | "start_of_day_balance"
  | "start_of_day_equity"
  | "higher_of_balance_or_equity"
  | "lower_of_balance_or_equity";

export type PropEvalBasis =
  | "balance"
  | "equity"
  | "higher_of_balance_or_equity";

export type FastCloseConsequence =
  | "void_trade"
  | "exclude_profitable_only"
  | "cap_profit"
  | "warning_only";

export type AccountSaverTriggerReference =
  | "unset"
  | "initial_balance"
  | "current_balance"
  | "daily_start_equity"
  | "high_water_mark";

export type AccountSaverRecoveryCondition =
  | "unset"
  | "per_trigger_event_reset_to_new_baseline"
  | "lifetime_cumulative_triggers"
  | "reset_on_next_payout";

export interface TypedRuleConfig {
  // Financial Targets
  targetPct?: number | null;
  targetCents?: number | null;
  targetReference?: "initial_balance" | "phase_starting_balance";
  excludeDisqualifiedProfit?: boolean;
  requiresFirmApprovalAfterPass?: boolean;

  // Daily Loss
  dailyLossLimitPct?: number | null;
  dailyLossLimitCents?: number | null;
  dailyLossReferenceBasis?: PropDailyLossRefBasis;
  dailyLossEvalBasis?: PropEvalBasis;
  includeFloatingPnl?: boolean;
  includeCommissionsAndSwaps?: boolean;
  resetTimezone?: string;
  resetHour?: number;
  resetMinute?: number;

  // Overall Drawdown
  drawdownType?: "static" | "trailing";
  maxDrawdownPct?: number | null;
  maxDrawdownCents?: number | null;
  drawdownReference?: "initial_balance" | "high_water_mark";
  drawdownEvalBasis?: PropEvalBasis;
  lockAtInitialBalance?: boolean;
  lockTriggerProfitPct?: number | null;
  lockTriggerProfitCents?: number | null;

  // Profitable Trading Days
  minProfitableDays?: number | null;
  minDailyProfitPct?: number | null;
  minDailyProfitCents?: number | null;
  profitableDayBasis?: "closed_realized_pnl" | "exit_date_pnl" | "any_trade";
  excludeDisqualifiedDays?: boolean;

  // Time Limits
  timeLimitDays?: number | null; // null = unlimited
  timeLimitUnit?: "calendar" | "business";
  combinedEvaluationDeadline?: boolean;
  startEvent?: "challenge_activation" | "first_trade" | "phase_start";

  // Position Risk & Sizing
  maxRiskPerTradePct?: number | null;
  maxRiskPerIdeaPct?: number | null;
  maxAggregateOpenRiskPct?: number | null;
  maxOpenPositions?: number | null;
  maxAggregateLots?: number | null;
  stopLossRequired?: boolean;
  stopLossDeadlineSeconds?: number | null;
  stopLossModificationPolicy?: "allowed" | "tighten_only" | "prohibited";

  // Leverage & Instruments
  maxLeverageByAssetClass?: Partial<Record<
    "forex_major" | "forex_minor" | "forex_exotic" | "metals" | "indices" | "crypto" | "equities" | "futures" | "custom",
    number
  >>;
  allowedInstruments?: string[];
  disallowedInstruments?: string[];
  instrumentMaxVolumeLots?: Record<string, number>;

  // Execution Rules
  minHoldingSeconds?: number | null;
  fastCloseConsequence?: FastCloseConsequence;
  fastCloseProfitableOnly?: boolean;
  fastCloseCapPct?: number | null;
  partialExitDurationPolicy?: "first_entry_to_final_close" | "per_exit_execution";

  // News Rules
  newsMode?: "allowed" | "prohibited" | "profit_cap" | "unrestricted";
  newsImpactFilter?: "high" | "medium_and_high" | "all";
  newsMinutesBefore?: number | null;
  newsMinutesAfter?: number | null;
  newsRestrictOpen?: boolean;
  newsRestrictClose?: boolean;
  newsProfitCapPct?: number | null;
  newsProfitCapCents?: number | null;
  newsExcessConsequence?: "deduct_excess" | "exclude_trade" | "warning_only";
  newsCurrencies?: string[];

  // Overnight, Weekend & Inactivity
  overnightAllowed?: boolean;
  weekendAllowed?: boolean;
  weekendCutoffDay?: number; // 0..6 (5=Fri)
  weekendCutoffTime?: string; // "17:00"
  weekendReopenDay?: number;
  weekendReopenTime?: string;
  maxInactivityDays?: number | null;
  minTradesPerInactivityPeriod?: number | null;

  // Payout Rules
  standardSplitPct?: number | null;
  addonSplitPct?: number | null;
  penaltySplitPct?: number | null;
  payoutCycleLength?: number | null;
  payoutCycleUnit?: "calendar" | "business";
  minWithdrawalCents?: number | null;
  payoutMinQualifyingDays?: number | null;
  firstPayoutCapPct?: number | null;
  secondPayoutCapPct?: number | null;
  subsequentPayoutCapPct?: number | null; // null = uncapped by phase cap
  rolling30DayCapCents?: number | null;
  lifetimeCapCents?: number | null;

  // Account Saver / Conditional Penalty
  saverTriggerPct?: number | null;
  saverTriggerCents?: number | null;
  saverReferenceBasis?: AccountSaverTriggerReference;
  saverRecoveryCondition?: AccountSaverRecoveryCondition;
  saverFirstTriggerSplitPct?: number | null;
  saverRequiresBrokerAutoClose?: boolean;
  saverMaxTriggersBeforeBreach?: number | null;

  // Consistency
  consistencyMaxSingleDayPct?: number | null;
  consistencyAction?: "dilution_required" | "warning" | "payout_restricted" | "hard_breach";

  // Prohibited Practices / Manual Compliance / Custom
  prohibitedPracticeKey?:
    | "martingale"
    | "grid"
    | "same_account_hedging"
    | "cross_account_hedging"
    | "third_party_copy_trading"
    | "external_signals"
    | "personal_ea_allowed"
    | "same_owner_copy_allowed"
    | "automated_bots_prohibited"
    | "account_passing"
    | "gambling_all_in"
    | "ip_location_change"
    | "custom";
  requiresManualAttestation?: boolean;
  notes?: string;
}

export interface PropRulebookRuleSpec {
  id: string;
  ruleKey: string;
  name: string;
  description: string;
  category: PropRuleCategory;
  enforcementType: PropRuleEnforcementType;
  evaluationMode: "automatic" | "manual" | "informational" | "hybrid";
  enabled: boolean;
  scope: RuleApplicabilityScope;
  requiredDataSources: RuleDataSource[];
  formulaSummary: string;
  isMaterialCalculation?: boolean;
  unresolvedReason?: string | null;
  sourceRef?: string;
  config: TypedRuleConfig;
}

export interface AccountSizeTierSpec {
  id: string;
  label: string;
  minBalanceCents: number;
  maxBalanceCents: number;
  exactBalanceCents?: number[]; // When supplied as discrete steps e.g. [1000000, 2500000, 5000000]
  dailyLossLimitPct: number;
  maxDrawdownPct: number;
  drawdownType: "static" | "trailing";
  profitTargetPct?: number | null;
}

export interface PropRulebookAddonSpec {
  key: string;
  name: string;
  description: string;
  category: "drawdown" | "payout" | "execution" | "other";
  enabledByDefault: boolean;
  effects: {
    overrideMaxDrawdownPct?: number | null;
    overridePayoutSplitPct?: number | null;
    overrideNewsAllowed?: boolean;
    overrideWeekendAllowed?: boolean;
  };
}

export interface RulebookPhaseSpec {
  id: string;
  sequence: number;
  name: string;
  phaseType: "evaluation" | "funded";
  profitTargetPct: number | null;
  profitTargetCents: number | null;
  dailyLossLimitPct: number | null;
  dailyLossLimitCents: number | null;
  maxDrawdownPct: number | null;
  maxDrawdownCents: number | null;
  drawdownType: "static" | "trailing";
  drawdownEvalBasis: PropEvalBasis;
  minProfitableDays: number | null;
  minDailyProfitPct: number | null;
  minDailyProfitCents: number | null;
  timeLimitDays: number | null;
  timeLimitUnit: "calendar" | "business";
  combinedDeadlineGroup?: string | null;
}

export interface PropPayoutConfigSpec {
  standardSplitPct: number;
  addonSplitPct: number | null;
  penaltySplitPct: number | null;
  payoutCycleLength: number;
  payoutCycleUnit: "calendar" | "business";
  minWithdrawalCents: number;
  minQualifyingDays: number;
  minDailyProfitPct: number | null;
  minDailyProfitCents: number | null;
  firstPayoutCapPct: number | null;
  secondPayoutCapPct: number | null;
  subsequentPayoutCapPct: number | null;
  rolling30DayCapCents: number | null;
  lifetimeCapCents: number | null;
}

export interface UnresolvedRuleItem {
  id: string;
  ruleId: string;
  ruleKey: string;
  title: string;
  description: string;
  severity: "material" | "advisory";
  requiredFields: string[];
  resolved: boolean;
}

export interface PropRulebookTemplateData {
  id?: string;
  slug: string;
  name: string;
  propFirm: string;
  accountModel: "one_step" | "two_step" | "multi_step" | "instant_funded" | "direct_funded" | "custom";
  description: string;
  sourceLabel: string;
  sourceUrl?: string | null;
  effectiveDate?: string | null;
  lastReviewedAt?: string | null;
  isBuiltIn: boolean;
  defaultCurrency: string;
  supportedTiers: AccountSizeTierSpec[];
  addons: PropRulebookAddonSpec[];
  phases: RulebookPhaseSpec[];
  rules: PropRulebookRuleSpec[];
  payoutConfig: PropPayoutConfigSpec;
  unresolvedItems: UnresolvedRuleItem[];
  sourceText?: string | null;
}

export interface EvaluatedRuleResult {
  ruleId: string;
  ruleKey: string;
  name: string;
  category: PropRuleCategory;
  enforcementType: PropRuleEnforcementType;
  applicablePhase: string;
  state: RuleEvaluationState;
  stateLabel: string;
  configuredThreshold: string;
  measuredValue: string;
  remainingAllowance: string;
  consequence: string;
  explanation: string;
  formula: string;
  inputsSummary: string;
  dataSources: RuleDataSource[];
  verificationStatus: "verified" | "provisional" | "manual" | "unverifiable" | "not_applicable";
  missingDataHint: string | null;
  ruleVersionNumber: number;
  evaluatedAt: string;
  affectedTradeIds: string[];
  unresolved?: boolean;
}

export interface DayProfitabilityEntry {
  cycleKey: string;
  grossRealizedCents: number;
  disqualifiedPnlCents: number;
  eligibleRealizedCents: number;
  qualifies: boolean;
  thresholdCents: number;
  tradeCount: number;
  disqualifiedCount: number;
  tradeIds: string[];
}

export interface EvaluatedPayoutDashboard {
  isFunded: boolean;
  baseSplitPct: number;
  addonSplitApplied: boolean;
  penaltySplitActive: boolean;
  effectiveSplitPct: number;
  payoutNumber: number; // 1 for first, 2 for second, etc.
  cycleNumber: number;
  cycleLength: number;
  cycleUnit: "calendar" | "business";
  cycleStartDate: string | null;
  nextEligiblePayoutDate: string | null;
  cycleWindowElapsed: boolean;
  grossEligibleProfitCents: number;
  minWithdrawalCents: number;
  minWithdrawalMet: boolean;
  qualifyingDaysCompleted: number;
  qualifyingDaysRequired: number;
  qualifyingDaysMet: boolean;
  applicablePayoutCapPct: number | null;
  applicablePayoutCapCents: number | null;
  rolling30DayPaidAndApprovedCents: number;
  rolling30DayCapCents: number | null;
  remainingRolling30DayCapCents: number | null;
  lifetimePaidCents: number;
  lifetimeCapCents: number | null;
  cappedMaxGrossRequestCents: number;
  estimatedGrossEligibleCents: number;
  estimatedTraderShareCents: number;
  estimatedFirmShareCents: number;
  eligible: boolean;
  eligibilityReason: string;
}

export interface RuleEventDraft {
  ruleId: string;
  ruleKey: string;
  ruleName: string;
  phaseId: string | null;
  eventType:
    | "informational"
    | "warning"
    | "critical_warning"
    | "breach"
    | "pending_verification"
    | "payout_eligible"
    | "account_saver_trigger"
    | "penalty"
    | "target_achieved";
  severity: "info" | "warning" | "critical" | "hard_breach" | "profit_adjustment" | "conditional_penalty" | "pending_verification";
  dedupKey: string;
  sourceTradeId?: string | null;
  sourceTradeIds: string[];
  recordedValue: string;
  thresholdValue: string;
  consequence: string;
  profitAdjustmentCents: number;
  isPermanent: boolean;
  isReversible: boolean;
  isAutoDetected: boolean;
  requiresConfirmation: boolean;
  occurredAt: string;
  details: Record<string, unknown>;
}

export interface RulebookEvaluationResult {
  rulebookVersionNumber: number;
  rulebookStatus: "draft" | "active" | "needs_confirmation" | "pending_review";
  phaseId: string;
  phaseName: string;
  phaseType: "evaluation" | "funded";
  accountSizeCents: number;
  currency: string;
  tierLabel: string | null;
  tierSupported: boolean;
  overallComplianceState: RuleEvaluationState;
  overallStatus:
    | "in_progress"
    | "passed"
    | "breached"
    | "expired"
    | "funded"
    | "pending_verification";
  statusReason: string;
  eligibleForPhasePass: boolean;
  dataCompletenessPct: number;
  missingDataRequirements: string[];
  unresolvedItems: UnresolvedRuleItem[];

  // Target Monitor
  targetMonitor: {
    hasTarget: boolean;
    targetCents: number | null;
    targetPct: number | null;
    rawNetProfitCents: number;
    eligibleProfitCents: number;
    disqualifiedProfitCents: number;
    progressPct: number | null;
    remainingCents: number | null;
    eligibleForReview: boolean;
    requiresFirmApproval: boolean;
  };

  // Daily Loss Monitor
  dailyLossMonitor: {
    limitCents: number | null;
    limitPct: number | null;
    referenceBasis: PropDailyLossRefBasis;
    evalBasis: PropEvalBasis;
    todayReferenceCents: number;
    todayFloorCents: number | null;
    currentDailyLossCents: number;
    worstHistoricalDailyLossCents: number;
    worstHistoricalCycleKey: string;
    remainingBufferCents: number | null;
    resetTimezone: string;
    resetHour: number;
    resetLabel: string;
    breached: boolean;
    state: RuleEvaluationState;
    missingDataReason: string | null;
  };

  // Drawdown Monitor
  drawdownMonitor: {
    drawdownType: "static" | "trailing";
    evalBasis: PropEvalBasis;
    initialBalanceCents: number;
    currentBalanceCents: number;
    currentEquityCents: number | null;
    hasVerifiedEquityHistory: boolean;
    highWaterMarkCents: number;
    drawdownLimitCents: number | null;
    drawdownLimitPct: number | null;
    drawdownFloorCents: number | null;
    floorState: "static" | "trailing" | "locked_at_initial";
    lockThresholdProfitCents: number | null;
    floorLockedAtInitial: boolean;
    currentDrawdownCents: number;
    maxObservedDrawdownCents: number;
    remainingBufferCents: number | null;
    breached: boolean;
    state: RuleEvaluationState;
    missingDataReason: string | null;
  };

  // Profitable Days Monitor
  profitableDaysMonitor: {
    requiredDays: number;
    completedQualifyingDays: number;
    remainingDaysNeeded: number;
    minDailyProfitCents: number;
    minDailyProfitPct: number | null;
    timezone: string;
    satisfied: boolean;
    dayHistory: DayProfitabilityEntry[];
  };

  // Time Limit Monitor
  timeLimitMonitor: {
    hasLimit: boolean;
    limitDays: number | null;
    limitUnit: "calendar" | "business";
    combinedGroup: string | null;
    startDate: string;
    deadlineDate: string | null;
    elapsedDays: number;
    remainingDays: number | null;
    expired: boolean;
  };

  // Execution & Risk Compliance Summary
  executionMonitor: {
    riskPerIdeaViolations: number;
    openVolumeLotsObserved: number;
    maxOpenVolumeLots: number | null;
    openVolumeVerified: boolean;
    minHoldingViolationsCount: number;
    voidedTradesCount: number;
    excludedProfitTradesCount: number;
    slDeadlineComplianceState: RuleEvaluationState;
    newsComplianceState: RuleEvaluationState;
    newsProfitDeductedCents: number;
    leverageState: RuleEvaluationState;
    lastTradeAt: string | null;
    inactivityDaysElapsed: number | null;
    maxInactivityDays: number | null;
  };

  // Account Saver Monitor
  accountSaverMonitor: {
    configured: boolean;
    needsConfirmation: boolean;
    triggerCount: number;
    maxTriggers: number;
    permanentPenaltyActive: boolean;
    activeSplitPct: number | null;
    requiresBrokerConfirmationNote: string;
    eventsSummary: Array<{
      triggerNumber: number;
      occurredAt: string;
      recordedValue: string;
      consequence: string;
    }>;
  };

  payoutDashboard: EvaluatedPayoutDashboard;
  disqualifiedTradeIds: string[];
  disqualifiedProfitCents: number;
  tradeAdjustments: Array<{
    tradeId: string;
    ruleKey: string;
    ruleName: string;
    consequence: string;
    rawPnlCents: number;
    adjustedPnlCents: number;
    deductedCents: number;
    reason: string;
  }>;
  evaluatedRules: EvaluatedRuleResult[];
  ruleEventsToSync: RuleEventDraft[];
  evaluatedAt: string;
  mt5Telemetry?: {
    connected: boolean;
    connectionId: string;
    effectiveStatus: string;
    accountLogin: string;
    brokerCompany: string;
    completenessPct: number;
    openPositionsCount: number;
    pendingOrdersCount: number;
    lastSyncAt: string | null;
    lastHeartbeatAt?: string | null;
    lastTerminalPollAt?: string | null;
    lastAccountSyncAt?: string | null;
    lastPositionSyncAt?: string | null;
    lastDealSyncAt?: string | null;
    lastPropReconcileAt?: string | null;
    staleReasons?: string[];
    incompleteWindows: Array<{ fromUtc: string; toUtc: string; reason: string }>;
    missingCategories: string[];
  } | null;
}
